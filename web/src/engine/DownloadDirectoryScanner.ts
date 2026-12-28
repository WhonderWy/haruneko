import { retryOutput, verifyArchive, withDestination } from './exporters/VerifiedOutput';
import { Store, SanitizeFileName, type StorageController } from './StorageController';
import type { SettingsManager, Directory, Check, Choice } from './SettingsManager';
import { Key } from './SettingsGlobal';
import { destinationKey, type DownloadScheduler } from './DownloadScheduler';
import { downloadKey } from './DownloadManager';
import { chapterNumber, Day, seriesKey, type DownloadPolicy, type Series } from './DownloadPolicy';
import { validateImage } from './DownloadPages';
import type { Chapter } from './providers/MangaPlugin';
import type { MediaContainer, MediaItem } from './providers/MediaPlugin';

type RecordEntry = {
    path: string; handle: FileSystemFileHandle | FileSystemDirectoryHandle;
    count: number; size?: number; modified?: number; retained?: boolean;
};
type Result = 'missing' | 'incomplete' | 'stored' | 'moved' | 'removed' | 'unverified' | 'conflict';
type Owner = { key: string; root?: FileSystemDirectoryHandle };
type Lookup = { root: FileSystemDirectoryHandle; extension: string; handle?: RecordEntry['handle']; path?: string };
const image = /\.(?:png|jpe?g|gif|webp|avif|bmp|bin)$/i;

export class DownloadDirectoryScanner {
    private paths = new Map<string, FileSystemFileHandle | FileSystemDirectoryHandle>();
    private keys?: Set<string>;
    private fingerprints = new Map<string, string>();
    private scanned = false;
    private ambiguous = new WeakMap<readonly Chapter[], Set<string>>();
    private readonly unsafe = new Set<string>();
    private indexing?: Map<string, RecordEntry['handle']>;
    private indexedRoot?: FileSystemDirectoryHandle;
    public readonly findings: string[] = [];
    public readonly repairs: Chapter[] = [];
    public readonly expired: Chapter[] = [];
    constructor(private storage: StorageController, private settings: SettingsManager, private scheduler: DownloadScheduler,
        private policy: DownloadPolicy) {}

    get Directory() {
        return this.settings.OpenScope().Get<Directory>(Key.MediaDirectory);
    }

    private get Extension(): string {
        const format = this.settings.OpenScope().Get<Choice>(Key.MangaExportFormat).Value;
        return { 'application/x-cbz': '.cbz', 'application/pdf': '.pdf', 'application/epub+zip': '.epub' }[format] ?? '';
    }

    private SeriesPath(series: Series) {
        const alias = this.policy.series[seriesKey(series)]?.alias?.trim();
        const parts = [alias || series.Title];
        if (this.settings.OpenScope().Get<Check>(Key.UseWebsiteSubDirectory).Value && series.Parent) parts.unshift(series.Parent.Title);
        return parts.map(SanitizeFileName);
    }

    Path(chapter: MediaContainer<MediaItem>) {
        const folders = chapter.Parent ? this.SeriesPath(chapter.Parent) : [];
        return [...folders, SanitizeFileName(chapter.Title + this.Extension)];
    }

    async ExistingSeriesFolders(series: readonly Series[]) {
        const root = this.Directory.Value;
        const groups = new Map<string, Set<string>>();
        for (const item of series) {
            const parts = this.SeriesPath(item);
            const name = parts.pop();
            const site = parts[0];
            if (!groups.has(site)) groups.set(site, new Set());
            groups.get(site).add(name);
        }
        // Enumerate each parent once, even for a website with thousands of titles.
        const folders: string[][] = [];
        for (const [site, names] of groups) {
            try {
                const parent = site ? await root.getDirectoryHandle(site) : root;
                for await (const entry of parent.values()) {
                    if (entry.kind === 'directory' && names.has(entry.name)) folders.push(site ? [site, entry.name] : [entry.name]);
                }
            } catch (error) {
                if (error?.name !== 'NotFoundError') throw error;
            }
        }
        if (root !== this.Directory.Value) throw new Error('Media directory changed during lookup');
        return folders;
    }

    async Scan() {
        this.scanned = false;
        this.unsafe.clear();
        this.ambiguous = new WeakMap();
        this.fingerprints.clear();
        this.findings.length = this.repairs.length = this.expired.length = 0;
        await retryOutput('access media directory', () => this.Directory.EnsureAccess());
        // Index actual output names. Never infer website identifiers by splitting a filename.
        const depth = this.settings.OpenScope().Get<Check>(Key.UseWebsiteSubDirectory).Value ? 3 : 2;
        const root = this.Directory.Value;
        this.indexing = new Map();
        try {
            const paths = await retryOutput('enumerate media directory', async () => {
                const index = new Map<string, RecordEntry['handle']>();
                const walk = async (directory: FileSystemDirectoryHandle, segments: string[]) => {
                    for await (const entry of directory.values()) {
                        const path = [...segments, entry.name];
                        if (path.length === depth) index.set(path.join('/'), entry);
                        else if (entry.kind === 'directory') await walk(entry, path);
                    }
                };
                await walk(root, []);
                return index;
            });
            if (this.storage.ListPersistentKeys) this.keys = new Set(await this.storage.ListPersistentKeys(Store.Downloads));
            if (root !== this.Directory.Value) throw new Error('Media directory changed during scan');
            for (const [path, handle] of this.indexing) paths.set(path, handle);
            this.paths = paths;
            this.indexedRoot = root;
            this.scanned = true;
        } finally {
            this.indexing = undefined;
        }
    }

    get IsScanned() { return this.scanned; }
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Legacy scanner API.
    get isScanned() { return this.IsScanned; }
    public readonly scan = this.Scan;

    private async Owner(path: string) {
        const owner = await this.Load<Owner>('owner:' + destinationKey(path));
        if (owner) {
            if (!owner.root || owner.root === this.Directory.Value || await owner.root.isSameEntry(this.Directory.Value)) return { key: owner.key, claimed: true };
            return undefined;
        }
        const previous = this.scheduler.Owners(path);
        if (previous?.size) return { key: previous.size === 1 ? previous.values().next().value : null, claimed: false };
        return undefined;
    }

    private Ambiguous(chapter: Chapter, path: string) {
        const entries = chapter.Parent.Entries.Value;
        let duplicates = this.ambiguous.get(entries);
        if (!duplicates) {
            duplicates = new Set();
            const seen = new Map<string, string>();
            for (const item of entries) {
                const id = destinationKey(this.Path(item).join('/'));
                if (seen.has(id) && seen.get(id) !== item.Identifier) duplicates.add(id);
                seen.set(id, item.Identifier);
            }
            this.ambiguous.set(entries, duplicates);
        }
        return duplicates.has(destinationKey(path));
    }

    // Called under withDestination. Persist ownership before creating files,
    // so an interrupted export cannot be resumed by a different chapter.
    async BeginExport(chapter: Chapter, parts = this.Path(chapter), parent?: FileSystemDirectoryHandle, images = true) {
        const path = parts.join('/');
        const id = downloadKey(chapter);
        const owner = await this.Owner(path);
        if (owner && owner.key !== id) throw new Error(`Destination conflict: ${path}`);
        // Recognition alone never permits overwriting files. A manual approval
        // applies only to the handle inspected for this download.
        if (parent && !owner?.claimed) {
            const name = parts.at(-1);
            const existing = await (images ? parent.getDirectoryHandle(name) : parent.getFileHandle(name)).catch(error => {
                if (error?.name !== 'NotFoundError') throw error;
                return undefined;
            });
            if (existing) {
                const record = await this.Load<RecordEntry>('output:' + id);
                const approved = chapter.ApprovedOutput;
                if (!(approved && await existing.isSameEntry(approved)) && !(record?.handle && await existing.isSameEntry(record.handle))
                    && !(existing.kind === 'directory' && await this.Empty(existing))) {
                    throw new Error(`Unverified destination already exists: ${path}`);
                }
            }
        }
        const claim = 'owner:' + destinationKey(path);
        const root = this.Directory.Value;
        await this.storage.SavePersistent({ key: id, root: typeof root.isSameEntry === 'function' ? root : undefined }, Store.Downloads, claim);
        this.keys?.add(claim);
        const key = 'writing:' + id;
        await this.storage.SavePersistent(chapter.Entries.Value.length, Store.Downloads, key);
        this.keys?.add(key);
    }

    private async Empty(directory: FileSystemDirectoryHandle) {
        for await (const entry of directory.values()) if (entry) return false;
        return true;
    }

    async Record(chapter: Chapter, directory: FileSystemDirectoryHandle, parts: string[], format: string) {
        const name = parts.at(-1);
        const handle = format.startsWith('image/')
            ? await directory.getDirectoryHandle(name) : await directory.getFileHandle(name);
        const path = parts.join('/');
        const file = handle.kind === 'file' ? await handle.getFile() : undefined;
        const record: RecordEntry = { handle, path, count: chapter.Entries.Value.length, size: file?.size, modified: file?.lastModified };
        if (!chapter.OutputRoot || chapter.OutputRoot === this.Directory.Value) {
            this.paths.set(path, handle);
            this.indexing?.set(path, handle);
        }
        const key = downloadKey(chapter);
        await this.storage.SavePersistent(record, Store.Downloads, 'output:' + key);
        this.keys?.add('output:' + key);
        await this.storage.RemovePersistent(Store.Downloads, 'writing:' + key, 'damaged:' + key);
        this.keys?.delete('writing:' + key);
        this.keys?.delete('damaged:' + key);
        return path;
    }

    private Load<T>(key: string) {
        if (this.keys && !this.keys.has(key)) return undefined;
        return this.storage.LoadPersistent<T>(Store.Downloads, key);
    }

    private async ReadFile(file: File) {
        const bytes = await file.arrayBuffer();
        if (bytes.byteLength !== file.size) throw new DOMException('Short filesystem read', 'NotReadableError');
        return bytes;
    }

    private async Valid(handle: RecordEntry['handle'], count: number, deep: boolean, fingerprintPath?: string) {
        if (handle.kind === 'file') {
            const file = await handle.getFile();
            if (!file.size) return false;
            if (deep) {
                // Read the remote bytes first. Only a validation failure on
                // the resulting local copy is evidence of corruption.
                const bytes = await this.ReadFile(file);
                const blob = new Blob([bytes]);
                if (/\.pdf$/i.test(handle.name)) {
                    if (await blob.slice(0, 5).text() !== '%PDF-' || !(await blob.slice(-1024).text()).includes('%%EOF')) return false;
                } else {
                    try { await verifyArchive(blob, count, true); }
                    catch { return false; }
                }
                if (fingerprintPath) {
                    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
                    const first = this.fingerprints.get(fingerprint);
                    if (first && first !== fingerprintPath) this.findings.push(`Identical archives: ${first} and ${fingerprintPath}`);
                    else this.fingerprints.set(fingerprint, fingerprintPath);
                }
            }
            return true;
        }
        let total = 0;
        for await (const entry of handle.values()) {
            if (entry.kind !== 'file' || !image.test(entry.name)) continue;
            const file = await entry.getFile();
            if (!file.size) return false;
            if (deep) {
                const bytes = await this.ReadFile(file);
                try { await validateImage(new Blob([bytes], { type: file.type })); }
                catch { return false; }
            }
            total++;
        }
        return total > 0 && (!count || total === count);
    }

    async Inspect(chapter: Chapter, deep: boolean, allowFetch = true): Promise<Result> {
        const path = this.Path(chapter).join('/');
        try {
            if (!this.scanned || this.indexedRoot !== this.Directory.Value) throw new Error('Media directory needs a new scan');
            return await withDestination(destinationKey(path), () => this.InspectOutput(chapter, deep, allowFetch));
        } catch (error) {
            this.unsafe.add(downloadKey(chapter));
            this.findings.push(`Unverified: ${path} · ${error}`);
            return 'unverified';
        }
    }

    // A targeted lookup must not require (or reuse) a possibly stale library scan.
    async Check(chapter: Chapter) {
        await Promise.all([this.scheduler.Ready, this.policy.Ready]);
        const lookup: Lookup = { root: this.Directory.Value, extension: this.Extension };
        const path = this.Path(chapter).join('/');
        try {
            const state = await withDestination(destinationKey(path), () => this.InspectOutput(chapter, false, false, lookup));
            chapter.DetectedPath.Value = lookup.path?.split('/') ?? null;
            return { state, handle: lookup.handle };
        } catch (error) {
            console.warn(`Could not verify ${path}`, error);
            return { state: 'unverified' as const, handle: undefined };
        }
    }

    private async LookupOutput(lookup: Lookup, path: string) {
        const parts = path.split('/');
        const name = parts.pop();
        let parent = lookup.root;
        try {
            for (const folder of parts) parent = await parent.getDirectoryHandle(folder);
            return lookup.extension ? await parent.getFileHandle(name) : await parent.getDirectoryHandle(name);
        } catch (error) {
            if (error?.name !== 'NotFoundError') throw error;
            return undefined;
        }
    }

    private async InspectOutput(chapter: Chapter, deep: boolean, allowFetch: boolean, lookup?: Lookup): Promise<Result> {
        const key = downloadKey(chapter);
        const [record, interrupted, damaged] = await Promise.all([
            this.Load<RecordEntry>('output:' + key),
            this.Load<number>('writing:' + key),
            this.Load<string>('damaged:' + key)
        ]);
        const expected = this.Path(chapter).join('/');
        const owner = await retryOutput('check destination ownership', () => this.Owner(expected));
        if (owner && owner.key !== key || !owner?.claimed && this.Ambiguous(chapter, expected)) {
            if (!lookup) {
                this.unsafe.add(key);
                this.findings.push(`Destination conflict: ${expected} · ${key}`);
            }
            return 'conflict';
        }
        let path = expected;
        const extension = this.Extension;
        const matches = (entry: RecordEntry['handle']) => extension
            ? entry.kind === 'file' && entry.name.toLowerCase().endsWith(extension) : entry.kind === 'directory';
        let handle = lookup ? await retryOutput(`check ${path}`, () => this.LookupOutput(lookup, path)) : this.paths.get(path);
        if (handle && !matches(handle)) return 'conflict';
        if (!handle && record?.retained && matches(record.handle)) return 'removed';
        if (!handle && record?.handle && matches(record.handle)) {
            const moved = await retryOutput('resolve existing download', () => this.Directory.Value.resolve(record.handle).catch(error => {
                if (error?.name !== 'NotFoundError') throw error;
                return null;
            }));
            if (moved) {
                path = moved.join('/');
                handle = record.handle;
            }
        }
        const checkSettings = () => {
            if (lookup && (lookup.root !== this.Directory.Value || expected !== this.Path(chapter).join('/') || extension !== lookup.extension)) {
                throw new Error('Download settings changed during lookup');
            }
        };
        checkSettings();
        const previouslyStored = this.scheduler.isDownloaded(key) || !!record;
        if (handle) {
            let expectedCount = record?.handle && matches(record.handle) ? record.count : undefined;
            if (deep && allowFetch && !expectedCount && !interrupted && handle.kind === 'directory') {
                try {
                    await chapter.Update();
                    expectedCount = chapter.Entries.Value.length;
                } catch {
                    this.findings.push(`Could not confirm original page count: ${path}`);
                }
            }
            const valid = !interrupted && await retryOutput(`inspect ${path}`, async attempt => {
                if (attempt > 1) {
                    const parts = path.split('/');
                    const name = parts.pop();
                    let parent = this.Directory.Value;
                    for (const folder of parts) parent = await parent.getDirectoryHandle(folder);
                    handle = handle.kind === 'file' ? await parent.getFileHandle(name) : await parent.getDirectoryHandle(name);
                }
                return this.Valid(handle, expectedCount, deep || damaged === path, deep ? path : undefined);
            });
            checkSettings();
            if (valid) {
                if (lookup) {
                    lookup.handle = handle;
                    lookup.path = path;
                }
                if (damaged) {
                    await this.storage.RemovePersistent(Store.Downloads, 'damaged:' + key);
                    this.keys?.delete('damaged:' + key);
                }
                if (!this.scheduler.isDownloaded(key)) await this.scheduler.markDownloaded(key, path);
                if (lookup) return path === expected ? 'stored' : 'moved';
                if (path !== expected) this.findings.push(`Moved: ${expected} → ${path}`);
                const days = this.policy.settings.retentionDays;
                if (days && !record?.retained && record?.modified < Date.now() - days * Day && handle.kind === 'file') this.expired.push(chapter);
                return path === expected ? 'stored' : 'moved';
            }
            if (deep && !interrupted) {
                await this.storage.SavePersistent(path, Store.Downloads, 'damaged:' + key);
                this.keys?.add('damaged:' + key);
            }
        }
        if (previouslyStored || handle || interrupted || damaged || this.scheduler.GetSchedule(key)?.status === 'downloaded') {
            if (!lookup) {
                this.findings.push(`${handle ? 'Incomplete' : 'Missing'}: ${path}`);
                this.repairs.push(chapter);
            }
            if (this.scheduler.IsDownloaded(key)) this.scheduler.ClearDownloaded(key);
            if (this.scheduler.GetSchedule(key)?.status === 'downloaded') this.scheduler.ClearSchedule(key);
            return 'incomplete';
        }
        return 'missing';
    }

    async RemoveRead(chapter: Chapter) {
        if (!this.scanned || this.indexedRoot !== this.Directory.Value || this.unsafe.has(downloadKey(chapter)) || !this.expired.includes(chapter)) return false;
        const path = this.Path(chapter).join('/');
        return withDestination(destinationKey(path), async () => {
            if ((await this.Owner(path))?.key !== downloadKey(chapter)) return false;
            return this.RemoveVerified(chapter, path);
        });
    }

    private async RemoveVerified(chapter: Chapter, path: string) {
        // Only remove the exact, unchanged file this installation created. Never recursively delete folders.
        const key = 'output:' + downloadKey(chapter);
        const record = await this.storage.LoadPersistent<RecordEntry>(Store.Downloads, key);
        if (record?.handle.kind !== 'file' || record.path !== path || record.retained || !this.policy.settings.retentionDays) return false;
        const file = await record.handle.getFile();
        const parts = await this.Directory.Value.resolve(record.handle);
        if (parts?.join('/') !== record.path || file.lastModified !== record.modified || file.size !== record.size
            || file.lastModified >= Date.now() - this.policy.settings.retentionDays * Day) return false;
        let parent = this.Directory.Value;
        const name = parts.pop();
        for (const part of parts) parent = await parent.getDirectoryHandle(part);
        if (!await (await parent.getFileHandle(name)).isSameEntry(record.handle)) return false;
        await parent.removeEntry(name);
        await this.storage.SavePersistent({ ...record, retained: true }, Store.Downloads, key);
        return true;
    }

    Gaps(chapters: Chapter[]) {
        if (!chapters.length) return;
        const prefs = this.policy.series[seriesKey(chapters[0].Parent)];
        const ignored = new Set(prefs?.ignored?.split(',').map(Number));
        const numbers = new Set<number>();
        for (const chapter of chapters) {
            const n = chapterNumber(chapter.Title);
            if (!Number.isInteger(n)) continue;
            if (numbers.has(n)) this.findings.push(`Possible duplicate: ${chapter.Parent.Title} #${n}`);
            numbers.add(n);
        }
        const sorted = [...numbers].sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++) {
            const start = sorted[i - 1] + 1;
            if (sorted[i] - start > 100) {
                this.findings.push(`${chapters[0].Parent.Title}: gap ${start}–${sorted[i] - 1}`);
                continue;
            }
            for (let n = start; n < sorted[i]; n++) {
                if (!ignored.has(n)) this.findings.push(`${chapters[0].Parent.Title}: missing #${n}`);
            }
        }
    }
}
