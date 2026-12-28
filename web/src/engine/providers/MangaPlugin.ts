import { Key, Scope } from '../SettingsGlobal';
import type { Choice, Directory, ISettings, SettingsManager } from '../SettingsManager';
import { type StorageController, Store } from '../StorageController';
import { type Priority, TaskPool } from '../taskpool/TaskPool';
import { MediaContainer, StoreableMediaContainer, MediaItem, MediaScraper } from './MediaPlugin';
import icon from '../../img/manga.webp';
import { NotImplementedError } from '../Error';
import { CreateChapterExportRegistry } from '../exporters/MangaExporterRegistry';
import { retryOutput, withDestination } from '../exporters/VerifiedOutput';
import { OutputTrace } from '../exporters/FilesystemLog';
import { Observable } from '../Observable';
import { chapterNumber, seriesKey } from '../DownloadPolicy';
import { destinationKey } from '../DownloadScheduler';
import { apiRow, type ChapterRow, readChapterRow, rowFromText } from '../ChapterIndicators';
import { Tags, type Tag } from '../Tags';

const settingsKeyPrefix = 'plugin.';

/**
 * The abstract base class that any custom manga scraper must implement.
 * This should be used for any custom manga scraper implementation that is not going to utilize the decorator pattern.
 * Custom manga scrapers that are going to utilize decorators must extend the {@link DecoratableMangaScraper} instead.
 */
export abstract class MangaScraper extends MediaScraper<MangaPlugin> {
    // Older bookmarks and queued jobs can contain a page title instead of
    // the series name returned by the current scraper.
    public NormalizeSeriesTitle?(title: string): string;

    protected readonly imageTaskPool = new TaskPool();

    public CreatePlugin(storageController: StorageController, settingsManager: SettingsManager): MangaPlugin {
        return new MangaPlugin(storageController, settingsManager, this);
    }

    public abstract ValidateMangaURL(url: string): boolean;

    public abstract FetchManga(provider: MangaPlugin, url: string): Promise<Manga>;

    /**
     * Get the manga list for the given website {@link provider}.
     * Mangas can be in arbitrary order (usually as provided by the website), the frontend may be responsible for sorting.
     */
    public abstract FetchMangas(provider: MangaPlugin): Promise<Manga[]>;

    /**
     * Get the chapters for the given {@link manga}.
     * Chapters are guaranteed to be in descending order (starting with the newest chapter), the frontend may provide additional sorting.
     */
    public abstract FetchChapters(manga: Manga): Promise<Chapter[]>;

    /**
     * Get the pages for the given {@link chapter}.
     * Pages are guaranteed to be in the correct reading order.
     */
    public abstract FetchPages(chapter: Chapter): Promise<Page[]>;

    /**
     * Get the image for the given {@link page}.
     * The image is provided in the best possible quality as available on the website wihout any post processing (except for scrambled images).
     */
    public abstract FetchImage(page: Page, priority: Priority, signal: AbortSignal): Promise<Blob>;
}

/**
 * An empty implementation of the `MangaScraper` class.
 * Since decorators do not (yet) work well with the abstract classes, this base class can be used when applying the decorator pattern to customize manga scrapers.
 */
export class DecoratableMangaScraper extends MangaScraper {

    public ValidateMangaURL(_url: string): boolean {
        return false;
    }

    public FetchManga(_provider: MangaPlugin, _url: string): Promise<Manga> {
        throw new NotImplementedError();
    }

    public FetchMangas(_provider: MangaPlugin): Promise<Manga[]> {
        throw new NotImplementedError();
    }

    public FetchChapters(_manga: Manga): Promise<Chapter[]> {
        throw new NotImplementedError();
    }

    public FetchPages(_chapter: Chapter): Promise<Page[]> {
        throw new NotImplementedError();
    }

    public FetchImage(_page: Page, _priority: Priority, _signal: AbortSignal): Promise<Blob> {
        throw new NotImplementedError();
    }
}

export class MangaPlugin extends MediaContainer<Manga> {

    public ParserRevision?: string;
    private readonly _settings: ISettings;

    public constructor(private readonly storageController: StorageController, private readonly settingsManager: SettingsManager, private readonly scraper: MangaScraper) {
        super(scraper.Identifier, scraper.Title);
        this._settings = this.settingsManager.OpenScope(settingsKeyPrefix + this.Identifier);
        this.tags.Value = this.scraper.Tags;
        this.Prepare();
    }

    private async Prepare() {
        await this._settings.Initialize(...this.scraper.Settings);
        const mangas = await this.storageController.LoadPersistent<{ id: string, title: string }[]>(Store.MediaLists, this.Identifier) || [];
        this.entries.Value = mangas.map(manga => this.CreateEntry(manga.id, manga.title));
    }

    public override get Settings(): ISettings {
        return this._settings;
    }

    public override get Icon(): string {
        return this.scraper.Icon;
    }

    public get URI(): URL {
        return this.scraper.URI;
    }

    // Inherited implementations identify shared scraper templates without
    // relying on class names surviving minification.
    public get BackendKeys(): unknown[] {
        return [this.scraper?.URI?.hostname, this.scraper?.FetchChapters].filter(Boolean);
    }

    public async Initialize(): Promise<void> {
        await this.scraper.Initialize();
        return super.Initialize();
    }

    public override CreateEntry(identifier: string, title: string): Manga {
        return new Manga(this.scraper, this, identifier, this.NormalizeSeriesTitle(title));
    }

    public NormalizeSeriesTitle(title: string) {
        return this.scraper?.NormalizeSeriesTitle?.(title) ?? title;
    }

    public override async TryGetEntry(url: string): Promise<Manga> {
        if(this.scraper.ValidateMangaURL(url)) {
            await this.Initialize();
            const manga = await this.scraper.FetchManga(this, url);
            return this.Entries.Value.find((entry) => entry.IsSameAs(manga)) ?? manga;
        }
    }

    protected async PerformUpdate(): Promise<Manga[]> {
        const entries = await this.scraper.FetchMangas(this);
        const mangas = entries.map(entry => {
            return { id: entry.Identifier, title: entry.Title };
        });
        await this.storageController.SavePersistent(mangas, Store.MediaLists, this.Identifier);
        return entries;
    }
}

export class Manga extends MediaContainer<Chapter> {
    declare readonly Parent: MangaPlugin;
    // Explicit parser evidence is independent of configurable row filters.
    public readonly ChapterAccess = new Map<string, ChapterAccess>();
    private refresh?: Promise<Chapter[]>;
    private pendingAccess?: Map<string, ChapterAccess>;

    public get Refreshing() { return !!this.refresh; }

    public SetChapterAccess(id: string, access: ChapterAccess) {
        (this.pendingAccess ?? this.ChapterAccess).set(id, access);
    }

    constructor(private readonly scraper: MangaScraper, parent: MangaPlugin, identifier: string, title: string, ...tags: Tag[]) {
        super(identifier, title, parent);
        this.tags.Value = tags;
    }

    public override get Icon() {
        return icon;
    }

    public override CreateEntry(identifier: string, title: string): Chapter {
        return new Chapter(this.scraper, this, identifier, title);
    }

    protected PerformUpdate(): Promise<Chapter[]> {
        // A manual refresh can overlap a scheduled check. Only publish a
        // complete set of evidence, even if a later page fails to load.
        return this.refresh ??= this.FetchList().finally(() => this.refresh = undefined);
    }

    private async FetchList() {
        this.pendingAccess = new Map();
        try {
            const chapters = await this.scraper.FetchChapters(this);
            this.ChapterAccess.clear();
            for (const [id, access] of this.pendingAccess) this.ChapterAccess.set(id, access);
            return chapters;
        } finally { this.pendingAccess = undefined; }
    }
}

export type ChapterAccess = 'viewable' | 'unknown' | 'paid' | 'login required' | 'region restricted' | 'unreleased' | 'removed' | 'restricted';

export class Chapter extends StoreableMediaContainer<Page> {
    declare readonly Parent: Manga;
    public Row?: ChapterRow;

    public WithRow(element: Element) {
        this.Row = readChapterRow(element);
        return this;
    }

    public WithMetadata(data: object, access?: ChapterAccess) {
        this.Row = apiRow(this.Title, data);
        if (access) this.Parent.SetChapterAccess(this.Identifier, access);
        return this;
    }

    public WithTextRow(text: string, labels: readonly string[] = []) {
        const row = rowFromText(this.Title, text, labels);
        this.Row = {
            text: row.text || this.Row?.text || this.Title,
            labels: [...new Set([...this.Row?.labels ?? [], ...row.labels])],
        };
        return this;
    }

    private readonly isStored = new Observable<boolean, Chapter>(false);
    // Undefined until checked, null when missing, otherwise relative to the media directory.
    public readonly DetectedPath = new Observable<string[] | null | undefined>(undefined);
    public ApprovedOutput?: FileSystemHandle;
    public OutputPath?: string;
    public OutputRoot?: FileSystemDirectoryHandle;

    constructor(private readonly scraper: MangaScraper, parent: Manga, identifier: string, title: string, ...tags: Tag[]) {
        super(identifier, title, parent);
        this.tags.Value = tags;
    }

    public get Access(): ChapterAccess {
        const evidence = this.Parent.ChapterAccess.get(this.Identifier);
        if (evidence) return evidence;
        // A public parser's downloadable list is its positive evidence. For
        // publishers and geo-restricted services require a specific access flag.
        if (!this.Identifier || this.scraper?.Tags?.some(tag => tag === Tags.Source.Official || tag === Tags.Accessibility.RegionLocked)) return 'unknown';
        return 'viewable';
    }

    protected PerformUpdate(): Promise<Page[]> {
        return this.scraper.FetchPages(this);
    }

    public get IsStored() {
        return this.isStored;
    }

    public async Store(resources: Map<number, string>): Promise<void> {
        // TODO: Inject settings manager and global scope identifier?
        const settings = HakuNeko.SettingsManager.OpenScope(Scope);
        const directory = settings.Get<Directory>(Key.MediaDirectory);
        const log = HakuNeko.DownloadManager.Filesystem;
        const media = HakuNeko.MediaFolder;
        const traceRoot = () => new OutputTrace(log, media && media.Directory.Value === directory.Value ? media.Path.Value : '');
        try { await retryOutput('access media directory', () => directory.EnsureAccess(), traceRoot()); }
        catch (error) {
            throw Object.assign(new Error(`Media directory unavailable: ${error}`, { cause: error }), { name: 'DownloadStorageError' });
        }
        const root = this.OutputRoot = directory.Value;
        const scanner = HakuNeko.DownloadDirectoryScanner;
        const parts = scanner.Path(this);
        const format = settings.Get<Choice>(Key.MangaExportFormat).Value;
        const policy = HakuNeko.DownloadManager?.Policy;
        const title = this.Parent.Title;
        const alias = policy?.series[seriesKey(this.Parent)]?.alias?.trim();
        const folders = parts.slice(0, -1);
        const path = parts.join('/');
        const base = traceRoot();
        const trace = parts.reduce((parent, name) => parent.Child(name), base);
        await withDestination(destinationKey(path), async () => {
            try {
                const open = async () => {
                    let output = root;
                    let location = base;
                    for (const folder of folders) {
                        location = location.Child(folder);
                        const parent = output;
                        output = await retryOutput('getDirectoryHandle', attempt => {
                            location.Record('OPEN', 'getDirectoryHandle', attempt);
                            return parent.getDirectoryHandle(folder, { create: true });
                        }, location);
                    }
                    return output;
                };
                const output = await open();
                const registry = CreateChapterExportRegistry(this.Parent.Parent['storageController'], trace);
                await retryOutput('begin export', () => {
                    if (root !== directory.Value) throw new Error('Media directory changed before export');
                    return scanner.BeginExport(this, parts, output, format.startsWith('image/'));
                }, trace);
                await registry[format].Export(resources, output, this.Title, title, {
                    Number: chapterNumber(this.Title)?.toString(),
                    Volume: /\bvol(?:ume)?\.?\s*(\d+)/i.exec(this.Title)?.[1],
                    Web: this.Parent?.Parent?.URI?.href,
                    LanguageISO: policy?.series[seriesKey(this.Parent)]?.language
                });
                this.OutputPath = await retryOutput('record completed export', async attempt =>
                    scanner.Record(this, attempt === 1 ? output : await open(), parts, format), trace);
                this.Destination = { path: trace.path, root: trace.root, parts, alias };
                this.DetectedPath.Value = parts;
            } catch (error) {
                // Check the mount separately before treating a chapter error as global.
                try { await retryOutput('check media directory', () => root.values().next(), base); }
                catch (cause) {
                    throw Object.assign(new Error(`Media directory unavailable: ${cause} (${path}: ${error})`, { cause }), { name: 'DownloadStorageError' });
                }
                throw new Error(`${path}: ${error}`, { cause: error });
            }
        });
        this.isStored.Value = true;
    }
}

type Parameters = {
    readonly Referer?: string;
}

export class Page<T extends JSONObject = JSONObject> extends MediaItem {

    public constructor(
        private readonly scraper: MangaScraper,
        parent: Chapter,
        public readonly Link: URL,
        public readonly Parameters?: T & Parameters) {
        super(parent);
    }

    public async Fetch(priority: Priority, signal: AbortSignal): Promise<Blob> {
        return this.scraper.FetchImage(this, priority, signal);
    }
}
