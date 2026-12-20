import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { AutoDownloadScheduler, due } from './AutoDownloadScheduler';
import { DownloadManager, downloadKey } from './DownloadManager';
import { DownloadPages, validateImage } from './DownloadPages';
import { classify, Day, defaults, DownloadPolicy, inWindow, retryTime } from './DownloadPolicy';
import { DownloadScheduler } from './DownloadScheduler';
import { Status } from './DownloadTask';
import { verifyArchive } from './exporters/VerifiedOutput';
import { MangaPlugin, Manga, Chapter } from './providers/MangaPlugin';
import { Store, type StorageController } from './StorageController';
import type { PluginController } from './PluginController';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import type { ItemflagManager } from './ItemflagManager';
import type { SettingsManager } from './SettingsManager';
import { LibraryBackup } from './LibraryBackup';
import { InteractiveFileContentProvider } from './InteractiveFileContentProvider';
import { Key } from './SettingsGlobal';

function storage() {
    const buckets = new Map<Store, Record<string, unknown>>();
    const temporary = new Map<string, unknown>();
    const bucket = (store: Store) => {
        if (!buckets.has(store)) buckets.set(store, {});
        return buckets.get(store);
    };
    const controller: StorageController = {
        async LoadPersistent<T>(store: Store, key?: string) {
            return structuredClone(key ? bucket(store)[key] : bucket(store)) as T;
        },
        async ListPersistentKeys(store) { return Object.keys(bucket(store)); },
        async SavePersistent(value, store, key) {
            bucket(store)[key] = structuredClone(value);
        },
        async RemovePersistent(store, ...keys) {
            if (!keys.length) buckets.delete(store);
            for (const key of keys) delete bucket(store)[key];
        },
        async SaveTemporary(value) {
            const key = crypto.randomUUID();
            temporary.set(key, value);
            return key;
        },
        async LoadTemporary<T>(key: string) { return temporary.get(key) as T; },
        async RemoveTemporary(...keys) { for (const key of keys) temporary.delete(key); }
    };
    return controller;
}

const plugin = Object.assign(Object.create(MangaPlugin.prototype), { Identifier: 'site', Title: 'Site' }) as MangaPlugin;
const manga = new Manga(null, plugin, 'series', 'Series');
const chapter = (id: string) => new Chapter(null, manga, id, `Chapter ${id}`);

async function fixture(db = storage()) {
    const manager = new DownloadManager(db);
    const scheduler = new DownloadScheduler(db);
    manager.setDownloadScheduler(scheduler);
    await Promise.all([manager.Ready, scheduler.Ready]);
    manager.Policy.settings.paused = true;
    return { manager, scheduler, db };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('download policies', () => {
    it('separates list and media failures, tests recovery and respects manual suspension', async () => {
        const policy = new DownloadPolicy(storage());
        await policy.Ready;
        policy.settings.threshold = 2;
        policy.Failure('site', 'list', new Error('missing selector'));
        expect(policy.Status('site')).toBe('degraded');
        policy.Success('site', 'list');
        expect(policy.Status('site')).toBe('healthy');
        policy.Failure('site', 'media', new Error('HTTP 503'));
        policy.Failure('site', 'media', new Error('HTTP 503'));
        policy.Success('site', 'list');
        expect(policy.Status('site')).toBe('suspended');
        expect(policy.Status('site', Date.now() + Day)).toBe('testing');
        policy.Site('site').manual = true;
        policy.Success('site', 'media');
        expect(policy.Blocked('site')).toBe(true);
        policy.Site('site').manual = false;
        expect(policy.Status('site')).toBe('healthy');
    });

    it('does not penalize websites for local errors, missing chapters, or cancellation', async () => {
        const policy = new DownloadPolicy(storage());
        await policy.Ready;
        policy.settings.threshold = 1;
        for (const error of ['Disk full', 'HTTP 404', 'NotAllowedError', 'login required']) policy.Failure('site', 'media', new Error(error));
        policy.Failure('site', 'media', new DOMException('stopped', 'AbortError'));
        expect(policy.Status('site')).toBe('healthy');
        expect(classify(new Error('unknown output error'), true)).toBe('storage');
    });

    it('respects both Retry-After formats and overnight windows', () => {
        expect(retryTime({ retryAfter: '15' }, 0)).toBe(15000);
        expect(retryTime({ retryAfter: new Date(Day).toUTCString() }, 0)).toBe(Day);
        expect(inWindow(23, 21, 4)).toBe(true);
        expect(inWindow(4, 21, 4)).toBe(false);
        expect(inWindow(12, 0, 0)).toBe(true);
    });

    it('backs off inactive series and keeps completed series manual', () => {
        const pref = { checked: 100 * Day, changed: Day };
        expect(due(pref, 7, 113 * Day)).toBe(false);
        expect(due(pref, 7, 114 * Day)).toBe(true);
        expect(due({ cadence: 'completed' }, 7)).toBe(false);
        expect(due({ cadence: 'monthly', checked: Day }, 7, 5 * Day)).toBe(false);
    });
});

describe('persistent downloads', () => {
    it('preserves explicit task pauses across website and global resume', async () => {
        const { manager } = await fixture();
        await manager.Enqueue(chapter('1'));
        const task = manager.Queue.Value[0];
        await manager.Control('pause', task);
        await manager.Control('pause', undefined, 'site');
        await manager.Control('resume');
        await manager.Control('resume', undefined, 'site');
        expect(task.Status.Value).toBe(Status.Paused);
    });

    it('pauses on insufficient disk space without penalizing the website', async () => {
        const { manager } = await fixture();
        manager.CheckSpace = async () => 10;
        manager.Policy.settings.reserve = 1;
        await manager.Enqueue(chapter('1'));
        await manager.Control('resume');
        await vi.waitFor(() => expect(manager.Policy.settings.paused).toBe(true));
        expect(manager.Policy.Status('site')).toBe('healthy');
        expect(manager.Queue.Value[0].Status.Value).toBe(Status.Failed);
        expect(manager.HasRecentFailure(manager.Queue.Value[0])).toBe(false);
        expect(manager.Policy.history[0].result).toBe('disk');
    });

    it('restores paused and prioritized tasks without duplicating them', async () => {
        const { manager, db } = await fixture();
        await manager.Enqueue(chapter('1'), chapter('2'));
        await manager.Control('first', manager.Queue.Value[1]);
        await manager.Control('pause', manager.Queue.Value[0]);
        const restored = (await fixture(db)).manager;
        await restored.Restore({ WebsitePlugins: [plugin] } as unknown as PluginController);
        expect(restored.Queue.Value.map(t => t.Media.Identifier)).toEqual(['2', '1']);
        expect(restored.Queue.Value[0].Status.Value).toBe(Status.Paused);
        expect((await restored.EnqueueWithOptions([chapter('2')])).accepted).toBe(0);
    });

    it('restores cooldown after restart and permits explicit retries', async () => {
        const { manager, scheduler, db } = await fixture();
        await manager.Enqueue(chapter('1'));
        const task = manager.Queue.Value[0];
        await manager.recordDownloadFailure(task);
        scheduler.markFailed(downloadKey(task.Media));
        const { manager: restored } = await fixture(db);
        expect((await restored.EnqueueWithOptions([chapter('1')])).skipped).toEqual({ cooldown: 1 });
        expect((await restored.EnqueueWithOptions([chapter('1')], { manualOverride: true })).accepted).toBe(1);
        expect(restored.getDownloadCooldownDays(task)).toBe(7);
        restored.Policy.Site('site').cooldown = 2;
        expect(restored.getDownloadCooldownDays(task)).toBe(2);
    });

    it('reuses successful pages after interruption and discards them if page identities change', async () => {
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close() {} })));
        const db = storage();
        const policy = new DownloadPolicy(db);
        policy.Site('site').sequential = true;
        const fetch = vi.fn(async () => new Blob(['data']));
        const second = vi.fn(async () => new Blob(['other'])).mockRejectedValueOnce(new Error('HTTP 404'));
        const pages = [{ Parent: null, Link: 'a', Fetch: fetch }, { Parent: null, Link: 'b', Fetch: second }];
        const run = () => new DownloadPages(db, 'test', policy, 'site').Fetch(pages, new AbortController().signal, new Map(), () => {});
        await expect(run()).rejects.toThrow('404');
        expect(fetch).toHaveBeenCalledTimes(1);
        const saved = await db.LoadPersistent<{ files: Record<number, string> }>(Store.Downloads, 'test');
        expect(await db.LoadTemporary(saved.files[0])).toBeInstanceOf(Blob);
        await run();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(2);
        pages[0].Link = 'new';
        await run();
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(3);
    });

    it('refuses text responses, empty pages and incomplete archives', async () => {
        await expect(validateImage(new Blob())).rejects.toThrow('Invalid image');
        await expect(validateImage(new Blob(['oops'], { type: 'text/html' }))).rejects.toThrow('Invalid image');
        const zip = new JSZip().file('1.jpg', 'page');
        const blob = await zip.generateAsync({ type: 'blob' });
        await expect(verifyArchive(blob, 2)).rejects.toThrow('Incomplete');
        await expect(verifyArchive(blob, 1)).resolves.toBeUndefined();
        await expect(verifyArchive(blob.slice(0, 10))).rejects.toThrow();
    });
});

describe('Download ALL series', () => {
    it('skips absent records but detects interrupted image exports during and after a scan', async () => {
        const { db, scheduler, manager } = await fixture();
        const item = chapter('1');
        const page = { kind: 'file', name: '1.png', getFile: async () => new Blob(['page']) };
        const images = { kind: 'directory', name: item.Title, values: () => [page] };
        const folder = { kind: 'directory', name: manga.Title, values: () => [images] };
        const directory = { EnsureAccess: vi.fn(), Value: { values: () => [folder] } };
        const settings = { OpenScope: () => ({ Get: (key: string) => key === Key.MediaDirectory ? directory : { Value: false } }) } as unknown as SettingsManager;
        const scanner = new DownloadDirectoryScanner(db, settings, scheduler, manager.Policy);
        await scanner.Scan();
        const load = vi.spyOn(db, 'LoadPersistent');
        expect(await scanner.Inspect(chapter('2'), false)).toBe('missing');
        expect(load).not.toHaveBeenCalled();
        Object.defineProperty(item, 'Entries', { value: { Value: [{}, {}] } });
        await scanner.BeginExport(item);
        expect(await scanner.Inspect(item, false)).toBe('incomplete');
        expect(load).toHaveBeenCalledExactlyOnceWith(Store.Downloads, 'writing:' + downloadKey(item));
        await scanner.Scan();
        expect(await scanner.Inspect(item, false)).toBe('incomplete');
        expect(scanner.repairs).toHaveLength(1);
        expect(scanner.repairs[0]).toBe(item);
    });

    it('checks only due bookmarks automatically and downloads only unviewed chapters when enabled', async () => {
        const { manager } = await fixture();
        const entries = [chapter('2'), chapter('1')];
        const bookmark = {
            Parent: plugin, Title: 'Series', StorageKey: 'good', Entries: { Value: entries },
            Update: vi.fn(), GetUnflaggedContent: async () => [entries[0]]
        };
        const completed = { ...bookmark, StorageKey: 'completed', Update: vi.fn() };
        manager.Policy.series.completed = { cadence: 'completed' };
        const bookmarks = { Entries: { Value: [bookmark, completed] } } as unknown as BookmarkPlugin;
        const scanner = {
            Scan: vi.fn(), Path: (item: Chapter) => [item.Title], Inspect: () => 'missing'
        } as unknown as DownloadDirectoryScanner;
        let enabled = false;
        const settings = { OpenScope: () => ({ Get: (key: string) => ({ Value: key === Key.DownloadScheduleEnabled ? enabled : 7 }) }) } as unknown as SettingsManager;
        const auto = new AutoDownloadScheduler(manager, scanner, bookmarks, settings, { LoadContainerFlags: vi.fn() } as unknown as ItemflagManager);
        expect(await auto.Run('automatic')).toMatchObject({ checked: 1, accepted: 0, found: 1 });
        expect(scanner.Scan).not.toHaveBeenCalled();
        enabled = true;
        expect(await auto.Run('automatic')).toMatchObject({ checked: 0, skippedSeries: 2 });
        manager.Policy.series.good.checked -= Day;
        expect(await auto.Run('automatic')).toMatchObject({ checked: 1, accepted: 1 });
        expect(manager.Queue.Value.map(t => t.Media.Identifier)).toEqual(['2']);
        expect(completed.Update).not.toHaveBeenCalled();
    });

    it('includes viewed chapters, skips stored ones, isolates a broken website and reports actual admissions', async () => {
        const { manager } = await fixture();
        const entries = [chapter('3'), chapter('2'), chapter('1')];
        await manager.Enqueue(entries[1]);
        const good = {
            Parent: plugin, Title: 'good', StorageKey: 'good', Entries: { Value: entries },
            Update: vi.fn(), GetUnflaggedContent: vi.fn(async () => [])
        };
        const bad = { ...good, StorageKey: 'bad', Update: vi.fn().mockRejectedValue(new Error('missing selector')) };
        const bookmarks = { Entries: { Value: [bad, good] } } as unknown as BookmarkPlugin;
        const scanner = {
            Directory: { EnsureAccess: vi.fn() }, Scan: vi.fn(),
            Path: (item: Chapter) => [item.Title],
            Inspect: (item: Chapter) => item.Identifier === '3' ? 'stored' : 'missing'
        } as unknown as DownloadDirectoryScanner;
        const auto = new AutoDownloadScheduler(manager, scanner, bookmarks, {} as SettingsManager, { LoadContainerFlags: vi.fn() } as unknown as ItemflagManager);
        const running = auto.CheckAndDownload();
        expect(await auto.CheckAndDownload()).toBeUndefined();
        const report = await running;
        expect(report).toMatchObject({ checked: 1, failed: 1, accepted: 1, skipped: { stored: 1, 'in queue': 1 } });
        expect(manager.Queue.Value.map(t => t.Media.Identifier)).toEqual(['2', '1']);
        expect(good.Update).toHaveBeenCalledTimes(1);
        expect(manager.Policy.Status('site')).toBe('healthy');
    });
});

describe('library backups', () => {
    it('rejects invalid settings before merging, then refreshes reading flags on restore', async () => {
        const { manager, db } = await fixture();
        const bookmark = { StorageKey: 'series' };
        const bookmarks = { Entries: { Value: [bookmark] }, Merge: vi.fn() } as unknown as BookmarkPlugin;
        const flags = { LoadContainerFlags: vi.fn() } as unknown as ItemflagManager;
        const settings = { OpenScope: () => ({ Get: vi.fn() }) } as unknown as SettingsManager;
        const backup = new LibraryBackup(db, bookmarks, settings, manager.Policy, flags);
        const data = {
            version: 1, bookmarks: [], history: [], policy: defaults, settings: {}, flags: { series: [] },
            sites: { site: { parallel: 999 } }, series: { series: { page: 7 } }
        };
        vi.spyOn(InteractiveFileContentProvider.prototype, 'LoadFile').mockImplementation(async () => new Blob([JSON.stringify(data)]));
        await expect(backup.Restore()).rejects.toThrow('Invalid website preference');
        expect(bookmarks.Merge).not.toHaveBeenCalled();
        data.sites.site.parallel = 2;
        await backup.Restore();
        expect(flags.LoadContainerFlags).toHaveBeenCalledWith(bookmark);
        expect(manager.Policy.series.series.page).toBe(7);
    });
});
