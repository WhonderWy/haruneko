import { verifyArchive } from './exporters/VerifiedOutput';
import { Store, SanitizeFileName, type StorageController } from './StorageController';
import type { SettingsManager, Directory, Check, Choice } from './SettingsManager';
import { Key } from './SettingsGlobal';
import type { DownloadScheduler } from './DownloadScheduler';
import { downloadKey } from './DownloadManager';
import { chapterNumber, Day, seriesKey, type DownloadPolicy } from './DownloadPolicy';
import { validateImage } from './DownloadPages';
import type { Chapter } from './providers/MangaPlugin';
import type { MediaContainer, MediaItem } from './providers/MediaPlugin';

type RecordEntry = {
    path: string; handle: FileSystemFileHandle | FileSystemDirectoryHandle;
    count: number; size?: number; modified?: number; retained?: boolean;
};
type Result = 'missing' | 'incomplete' | 'stored' | 'moved' | 'removed';
const image = /\.(?:png|jpe?g|gif|webp|avif|bmp|bin)$/i;

export class DownloadDirectoryScanner {
    private paths = new Map<string, FileSystemFileHandle | FileSystemDirectoryHandle>();
    private keys?: Set<string>;
    private fingerprints = new Map<string, string>();
    private scanned = false;
    public readonly findings: string[] = [];
    public readonly repairs: Chapter[] = [];
    public readonly expired: Chapter[] = [];
    constructor(private storage: StorageController, private settings: SettingsManager, private scheduler: DownloadScheduler,
        private policy: DownloadPolicy) {}

    get Directory() {
        return this.settings.OpenScope().Get<Directory>(Key.MediaDirectory);
    }

    Path(chapter: MediaContainer<MediaItem>) {
        const scope = this.settings.OpenScope();
        const ext = { 'application/x-cbz': '.cbz', 'application/pdf': '.pdf', 'application/epub+zip': '.epub' }[scope.Get<Choice>(Key.MangaExportFormat).Value] ?? '';
        const parts = [chapter.Title + ext];
        if (chapter.Parent) {
            // Source links affect admission only. A folder override belongs
            // to the selected series and never changes the scraper's title.
            const alias = this.policy.series[seriesKey(chapter.Parent)]?.alias?.trim();
            parts.unshift(alias || chapter.Parent.Title);
        }
        if (scope.Get<Check>(Key.UseWebsiteSubDirectory).Value && chapter.Parent?.Parent) parts.unshift(chapter.Parent.Parent.Title);
        return parts.map(SanitizeFileName);
    }

    async Scan() {
        await this.Directory.EnsureAccess();
        this.scanned = false;
        this.paths.clear();
        this.fingerprints.clear();
        this.findings.length = this.repairs.length = this.expired.length = 0;
        // Index actual output names. Never infer website identifiers by splitting a filename.
        const depth = this.settings.OpenScope().Get<Check>(Key.UseWebsiteSubDirectory).Value ? 3 : 2;
        const walk = async (directory: FileSystemDirectoryHandle, segments: string[]) => {
            for await (const entry of directory.values()) {
                const path = [...segments, entry.name];
                if (path.length === depth) this.paths.set(path.join('/'), entry);
                else if (entry.kind === 'directory') await walk(entry, path);
            }
        };
        await walk(this.Directory.Value, []);
        // A new library can have thousands of missing chapters. Avoid opening IndexedDB
        // for each absent record, and keep the index current as active jobs finish.
        if (this.storage.ListPersistentKeys) this.keys = new Set(await this.storage.ListPersistentKeys(Store.Downloads));
        this.scanned = true;
    }

    get IsScanned() { return this.scanned; }
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Legacy scanner API.
    get isScanned() { return this.IsScanned; }
    public readonly scan = this.Scan;

    async BeginExport(chapter: Chapter) {
        const key = 'writing:' + downloadKey(chapter);
        await this.storage.SavePersistent(chapter.Entries.Value.length, Store.Downloads, key);
        this.keys?.add(key);
    }

    async Record(chapter: Chapter, directory: FileSystemDirectoryHandle, parts: string[], format: string) {
        const name = parts.at(-1);
        const handle = format.startsWith('image/')
            ? await directory.getDirectoryHandle(name) : await directory.getFileHandle(name);
        const path = parts.join('/');
        const file = handle.kind === 'file' ? await handle.getFile() : undefined;
        const record: RecordEntry = { handle, path, count: chapter.Entries.Value.length, size: file?.size, modified: file?.lastModified };
        this.paths.set(path, handle);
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

    private async Valid(handle: RecordEntry['handle'], count: number, deep: boolean) {
        if (handle.kind === 'file') {
            const file = await handle.getFile();
            if (!file.size) return false;
            if (deep && /\.pdf$/i.test(handle.name)) {
                return await file.slice(0, 5).text() === '%PDF-' && (await file.slice(-1024).text()).includes('%%EOF');
            }
            if (deep) await verifyArchive(file, count, true);
            return true;
        }
        let total = 0;
        for await (const entry of handle.values()) {
            if (entry.kind !== 'file' || !image.test(entry.name)) continue;
            const file = await entry.getFile();
            if (!file.size) return false;
            if (deep) await validateImage(file);
            total++;
        }
        return total > 0 && (!count || total === count);
    }

    async Inspect(chapter: Chapter, deep: boolean, allowFetch = true): Promise<Result> {
        const key = downloadKey(chapter);
        const [record, interrupted, damaged] = await Promise.all([
            this.Load<RecordEntry>('output:' + key),
            this.Load<number>('writing:' + key),
            this.Load<string>('damaged:' + key)
        ]);
        const expected = this.Path(chapter).join('/');
        let path = expected;
        let handle = this.paths.get(path);
        if (!handle && record?.retained) return 'removed';
        if (!handle && record?.handle) {
            const moved = await this.Directory.Value.resolve(record.handle).catch(error => {
                if (error?.name !== 'NotFoundError') throw error;
                return null;
            });
            if (moved) {
                path = moved.join('/');
                handle = record.handle;
            }
        }
        const previouslyStored = this.scheduler.isDownloaded(key) || !!record;
        if (handle) {
            let expectedCount = record?.count;
            if (deep && allowFetch && !expectedCount && !interrupted && handle.kind === 'directory') {
                try {
                    await chapter.Update();
                    expectedCount = chapter.Entries.Value.length;
                } catch {
                    this.findings.push(`Could not confirm original page count: ${path}`);
                }
            }
            let valid = false;
            try {
                valid = !interrupted && await this.Valid(handle, expectedCount, deep || damaged === path);
            } catch (error) {
                if (error?.name === 'NotAllowedError') throw error;
                this.findings.push(`${path}: ${error}`);
            }
            if (valid) {
                if (damaged) {
                    await this.storage.RemovePersistent(Store.Downloads, 'damaged:' + key);
                    this.keys?.delete('damaged:' + key);
                }
                if (deep && handle.kind === 'file') {
                    const bytes = await (await handle.getFile()).arrayBuffer();
                    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
                    const first = this.fingerprints.get(fingerprint);
                    if (first && first !== path) this.findings.push(`Identical archives: ${first} and ${path}`);
                    else this.fingerprints.set(fingerprint, path);
                }
                if (!this.scheduler.isDownloaded(key)) this.scheduler.markDownloaded(key, path);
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
            this.findings.push(`${handle ? 'Incomplete' : 'Missing'}: ${path}`);
            this.repairs.push(chapter);
            if (this.scheduler.IsDownloaded(key)) this.scheduler.ClearDownloaded(key);
            if (this.scheduler.GetSchedule(key)?.status === 'downloaded') this.scheduler.ClearSchedule(key);
            return 'incomplete';
        }
        return 'missing';
    }

    async RemoveRead(chapter: Chapter) {
        // Only remove the exact, unchanged file this installation created. Never recursively delete folders.
        const key = 'output:' + downloadKey(chapter);
        const record = await this.storage.LoadPersistent<RecordEntry>(Store.Downloads, key);
        if (record?.handle.kind !== 'file' || record.retained || !this.policy.settings.retentionDays) return false;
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
