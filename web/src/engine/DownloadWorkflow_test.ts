import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { AutoDownloadScheduler, deferList, due, nextCheck } from './AutoDownloadScheduler';
import { assess, failureRecord, recordOutcome, reviewFailure } from './DownloadRecovery';
import { DownloadManager, downloadKey, pincerOrder } from './DownloadManager';
import { chapterDisplay, indicator, inspectIndicators, pageUrl, rowSignature, validRules } from './ChapterIndicators';
import { DownloadPages, validateImage } from './DownloadPages';
import { chapterDelay, chapterNumber, classify, Day, defaults, DownloadPolicy, inWindow, retryTime } from './DownloadPolicy';
import { DownloadScheduler } from './DownloadScheduler';
import { DownloadTask, Status } from './DownloadTask';
import { verifyArchive } from './exporters/VerifiedOutput';
import { MangaPlugin, Manga, Chapter } from './providers/MangaPlugin';
import { Store, type StorageController } from './StorageController';
import type { PluginController } from './PluginController';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import { FlagType, ItemflagManager } from './ItemflagManager';
import type { SettingsManager } from './SettingsManager';
import { LibraryBackup } from './LibraryBackup';
import { InteractiveFileContentProvider } from './InteractiveFileContentProvider';
import { Key } from './SettingsGlobal';
import * as timers from './BackgroundTimers';
import { defaultSchedule } from './UpdateSchedule';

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
function otherChapter(site: string, id: string) {
    const source = Object.assign(Object.create(MangaPlugin.prototype), { Identifier: site, Title: site });
    return new Manga(null, source, 'series', 'Series').CreateEntry(id, `Chapter ${id}`);
}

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
    it('defaults to random waits of 200–500 ms inclusive and supports fixed and custom ranges', () => {
        vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.99999).mockReturnValueOnce(0.5);
        expect(chapterDelay()).toBe(200);
        expect(chapterDelay()).toBe(500);
        expect(chapterDelay({ mode: 'random', min: 10, max: 30 })).toBe(20);
        expect(chapterDelay({ mode: 'flat', min: 25, max: 50 }, 25)).toBe(25);
        expect(chapterDelay({ mode: 'flat', min: 0, max: 50 })).toBe(0);
    });

    it('inherits the saved global wait unless a website explicitly overrides it', async () => {
        const { manager, db } = await fixture();
        const policy = manager.Policy;
        expect(policy.ChapterWait('site')).toEqual({ mode: 'random', min: 200, max: 500 });
        policy.Site('site').parallel = 2;
        policy.Site('other').chapterWait = { mode: 'flat', min: 0, max: 0 };
        policy.settings.chapterWait = { mode: 'random', min: 700, max: 900 };
        await policy.Save();
        const restored = (await fixture(db)).manager.Policy;
        expect(restored.ChapterWait('site')).toEqual(policy.settings.chapterWait);
        expect(restored.ChapterWait('other').min).toBe(0);
        restored.Site('other').chapterWait = undefined;
        expect(restored.ChapterWait('other')).toEqual(policy.settings.chapterWait);
    });

    it('paces only the same website, doubles up to the cap and resets after draining', async () => {
        const { manager, db } = await fixture();
        const wait = { mode: 'progressive', min: 100, max: 250 } as const;
        manager.Policy.settings.chapterWait = wait;
        await manager.Policy.Save();
        expect((await fixture(db)).manager.Policy.ChapterWait('site')).toEqual(wait);
        vi.useFakeTimers();
        vi.spyOn(timers, 'SetTimeout').mockImplementation(async (callback, ms) => {
            setTimeout(callback, ms);
            return 1;
        });
        const started: number[] = [];
        const start = Date.now();
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            started.push(Date.now() - start);
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.EnqueueWithOptions([...['a', 'b', 'c', 'd', 'e'].map(chapter), otherChapter('other', 'f')]);
        await manager.Control('resume');
        await vi.advanceTimersByTimeAsync(99);
        expect(started).toEqual([0, 0]);
        await vi.advanceTimersByTimeAsync(701);
        expect(started).toEqual([0, 0, 100, 300, 550, 800]);
        await manager.EnqueueWithOptions(['g', 'h'].map(chapter));
        await vi.advanceTimersByTimeAsync(100);
        expect(started.slice(-2)).toEqual([800, 900]);
    });

    it('parses Japanese chapters, full-width digits and decimal episodes', () => {
        expect(chapterNumber('第1話「まず名前から」')).toBe(1);
        expect(chapterNumber('第５１話「いなくならない②」')).toBe(51);
        expect(chapterNumber('第１２．５回')).toBe(12.5);
        expect(chapterNumber('特別更新')).toBeUndefined();
    });

    it('classifies the operation failure independently of the destination name', () => {
        for (const title of ['Quota', 'No Space', 'Permission denied', 'Disk full']) {
            const cause = new DOMException('stale handle', 'InvalidStateError');
            expect(classify(new Error(`${title}/chapter: ${cause}`, { cause }), true)).toBe('export');
        }
        expect(classify(new Error('Output', { cause: new DOMException('full', 'QuotaExceededError') }), true)).toBe('disk');
        expect(classify(new Error('Output', { cause: new Error('No space left on device') }), true)).toBe('disk');
        expect(classify(new Error('Output', { cause: new DOMException('revoked', 'NotAllowedError') }), true)).toBe('storage');
    });

    it('coalesces skip history and keeps it separate from preference-only writes', async () => {
        const { manager, db } = await fixture();
        const writes = vi.spyOn(db, 'SavePersistent');
        for (let i = 0; i < 1200; i++) void manager.Policy.Log({ site: 'site', series: 's', chapter: `${i}`, result: 'skipped: paid' });
        await manager.Policy.Flush();
        expect(writes.mock.calls.map(call => call[2]).sort()).toEqual(['history', 'preferences']);
        await Promise.all([manager.Policy.Save(), manager.Policy.Save()]);
        expect(writes).toHaveBeenCalledTimes(3);
        const restored = (await fixture(db)).manager.Policy;
        expect(restored.history).toHaveLength(1000);
        expect(restored.history[0].chapter).toBe('1199');
    });

    it('inherits the old chapter limit once and persists independent scan capacity', async () => {
        const db = storage();
        const legacy = { ...defaults, parallel: 5, scans: undefined };
        await db.SavePersistent({ settings: legacy, history: [] }, Store.Downloads, 'preferences');
        const { manager } = await fixture(db);
        expect(manager.Policy.settings.scans).toBe(5);
        manager.Policy.settings.scans = 3;
        await manager.Policy.Save();
        expect((await fixture(db)).manager.Policy.settings).toMatchObject({ parallel: 5, scans: 3 });
    });

    it('separates list and media failures, tests recovery and respects manual suspension', async () => {
        const policy = new DownloadPolicy(storage());
        await policy.Ready;
        policy.settings.threshold = 2;
        policy.Failure('site', 'list', new Error('missing selector'));
        expect(policy.Status('site')).toBe('degraded');
        policy.Success('site', 'list');
        expect(policy.Status('site')).toBe('healthy');
        policy.Failure('site', 'media', new Error('HTTP 503'), 'one');
        policy.Failure('site', 'media', new Error('HTTP 503'), 'two');
        policy.Success('site', 'list');
        expect(policy.Status('site')).toBe('suspended');
        policy.Success('site', 'media', false);
        expect(policy.Status('site')).toBe('suspended');
        expect(policy.Status('site', Date.now() + Day)).toBe('testing');
        vi.useFakeTimers();
        vi.advanceTimersByTime(Day);
        expect(policy.CanStart('site', 'list')).toBe(false);
        expect(policy.CanStart('site', 'media')).toBe(true);
        const operation = policy.Begin('site');
        expect(policy.CanStart('site', 'media')).toBe(false);
        policy.Site('site').manual = true;
        policy.Success('site', 'media', operation.testing);
        operation.finish();
        expect(policy.Blocked('site')).toBe(true);
        policy.Site('site').manual = false;
        expect(policy.Status('site')).toBe('healthy');
        // A suspension only blocks its own channel: a chapter-list outage
        // must not stop media downloads, and vice versa.
        policy.Suspend('other', 'list', 'Series', 'chapter list outage');
        expect(policy.Blocked('other', 'list')).toBe(true);
        expect(policy.Blocked('other', 'media')).toBe(false);
        expect(policy.CanStart('other', 'media')).toBe(true);
        expect(policy.CanStart('other', 'list')).toBe(false);
        policy.Suspend('other', 'media', 'Series', 'media outage');
        expect(policy.Blocked('other', 'media')).toBe(true);
        expect(policy.Blocked('other')).toBe(true);
    });

    it('does not penalize websites for local errors, missing chapters, or cancellation', async () => {
        const policy = new DownloadPolicy(storage());
        await policy.Ready;
        policy.settings.threshold = 1;
        for (const error of ['Disk full', 'HTTP 404', 'NotAllowedError', 'login required']) policy.Failure('site', 'media', new Error(error));
        policy.Failure('site', 'media', new DOMException('stopped', 'AbortError'));
        expect(policy.Status('site')).toBe('healthy');
        expect(classify(new Error('unknown output error'), true)).toBe('export');
        expect(classify(new DOMException('revoked', 'NotAllowedError'), true)).toBe('storage');
    });

    it('classifies AWS WAF challenges as access unknown', () => {
        const error = Object.assign(new Error('The request to "https://example.com" was rejected by AWS WAF challenge.'), { name: 'Exception<FetchProvider_Fetch_AWSWAFChallenge>' });
        expect(classify(error)).toBe('access unknown');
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

describe('website incidents and parser review', () => {
    it('suspends immediately after a complete failed assessment and preserves waiting work across restart', async () => {
        const { manager, db } = await fixture();
        const entries = [chapter('1'), chapter('2')];
        const run = vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            this.Fail(new Error('No pages found'));
        });
        await manager.EnqueueWithOptions(entries, { entries });
        await manager.EnqueueWithOptions([chapter('next')]);
        await manager.Control('resume');
        await vi.waitFor(() => expect(manager.Failures).toHaveLength(2));
        expect(run).toHaveBeenCalledTimes(2);
        expect(manager.Policy.Status('site')).toBe('suspended');
        const events = manager.Policy.history.filter(item => item.result === 'media suspended');
        expect(events).toHaveLength(1);
        expect(events[0].detail).toContain('All 2 viewable chapters failed (parser: 2)');
        expect(manager.Queue.Value.at(-1).Status.Value).toBe(Status.Queued);
        await manager.Control('pause');
        const restored = (await fixture(db)).manager;
        await restored.Restore({ WebsitePlugins: [plugin] } as unknown as PluginController);
        expect(restored.Policy.Status('site')).toBe('suspended');
        expect(restored.Queue.Value.at(-1).Media.Identifier).toBe('next');
        expect(restored.Failures.map(entry => entry.failure.hold)).toEqual(['Needs review', 'Needs review']);
    });

    it('requires complete coverage of viewable chapters and ignores restrictions and non-source errors', () => {
        const entries = [chapter('1'), chapter('2')];
        expect(assess([], new Set())).toBeUndefined();
        expect(assess(entries, new Set(['1']))).toBeUndefined();
        const selected = new Set(['1', '2']);
        for (const result of ['disk', 'storage', 'cancelled', 'login required', 'access unknown', 'offline', 'rate limit'] as const) {
            const batch = assess(entries, selected);
            expect(recordOutcome(batch, entries[0], result)).toBeUndefined();
            expect(recordOutcome(batch, entries[1], 'server')).toBeUndefined();
        }
        Object.defineProperty(entries[1], 'Access', { value: 'unknown', configurable: true });
        expect(assess(entries, selected)).toBeUndefined();
        Object.defineProperty(entries[1], 'Access', { value: 'paid' });
        const batch = assess(entries, new Set(['1']));
        expect(recordOutcome(batch, entries[0], 'parser')).toContain('All 1 viewable chapters failed');
        expect(recordOutcome(batch, entries[0], 'parser')).toBeUndefined();
    });

    it('infers access from identical row signatures and keeps skips out of suspension', async () => {
        const a = chapter('inf-a'); a.Row = { text: 'Chapter inf-a LOCKED-EXAMPLE', labels: ['LOCKED-EXAMPLE'] };
        const b = chapter('inf-b'); b.Row = { text: 'Chapter inf-b LOCKED-EXAMPLE', labels: ['LOCKED-EXAMPLE'] };
        const bare = chapter('inf-bare'); bare.Row = { text: 'Chapter inf-bare', labels: [] };
        expect(rowSignature(a)).toBe(rowSignature(b));
        expect(rowSignature(bare)).toBeUndefined();
        expect(pageUrl('https://example.test/', '/manga/1')).toBe('https://example.test/manga/1');
        expect(pageUrl('https://example.test/', '12345')).toBeUndefined();
        const { manager } = await fixture();
        manga.ChapterAccess.set('inf-a', 'paid');
        try {
            manager.LearnFromEntries([a, b]);
            expect(manager.Inferred(b)).toMatchObject({ access: 'paid', source: 'inf-a' });
            expect(manager.Restriction(b)).toBe('paid');
            const c = chapter('inf-c'); c.Row = { text: 'Chapter inf-c 無料', labels: ['無料'] };
            const result = await manager.EnqueueWithOptions([a, b, c], { entries: [a, b, c] });
            expect(result).toMatchObject({ accepted: 1, skipped: { paid: 2 } });
            expect(manager.Policy.Status('site')).toBe('healthy');
            expect(manager.Policy.history.filter(item => item.result.endsWith(' suspended'))).toEqual([]);
            const batch = assess([chapter('s1'), chapter('s2')], new Set(['s1', 's2']));
            expect(recordOutcome(batch, chapter('s1'), 'paid')).toBeUndefined();
            expect(recordOutcome(batch, chapter('s2'), 'region restricted')).toBeUndefined();
            expect(assess([chapter('s1'), chapter('s2')], new Set(['s1']))).toBeUndefined();
        } finally { manga.ChapterAccess.delete('inf-a'); }
    });

    it('uses distinct series for partial failures and offers only the recovered outage for retry', async () => {
        const { manager, scheduler } = await fixture();
        const policy = manager.Policy;
        for (let i = 0; i < 3; i++) policy.Failure('site', 'media', new Error('HTTP 503'), 'one');
        expect(policy.Status('site')).toBe('degraded');
        policy.Failure('site', 'media', new Error('HTTP 503'), 'two');
        expect(policy.Status('site')).toBe('suspended');
        const entries = [chapter('1'), chapter('2'), chapter('3')];
        for (const item of entries) scheduler.MarkFailed(downloadKey(item), 7, failureRecord(item, 'server', policy, 1));
        scheduler.GetSchedule(downloadKey(entries[1])).failure.incident--;
        scheduler.GetSchedule(downloadKey(entries[2])).failure.hold = 'Needs review';
        policy.Site('site').media.until = Date.now() - 1;
        expect(manager.ProbeCandidate(downloadKey(entries[0]))).toBe(true);
        policy.Success('site', 'media', true);
        expect((await manager.EnqueueWithOptions(entries, { recovered: true })).accepted).toBe(1);
        expect(manager.Queue.Value[0].Media.Identifier).toBe('1');
        expect(manager.Queue.Value[0].Recovery).toBe(true);
    });

    it('keeps a mixed assessment local and excludes uncertain access from recovery failures', async () => {
        const { manager } = await fixture();
        const entries = [chapter('ok'), chapter('missing')];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            if (this.Media.Identifier !== 'ok') this.Fail(new Error('HTTP 404'));
            else Object.defineProperty(this, 'Status', { value: { Value: Status.Completed } });
        });
        await manager.EnqueueWithOptions(entries, { entries });
        await manager.Control('resume');
        await vi.waitFor(() => expect(manager.Failures).toHaveLength(1));
        expect(manager.Policy.Status('site')).toBe('healthy');
        manager.Policy.Suspend('site', 'media', 'Series', 'outage');
        manager.Policy.Site('site').media.until = Date.now() - 1;
        const unknown = chapter('unknown');
        Object.defineProperty(unknown, 'Access', { value: 'unknown' });
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            this.Fail(new Error('HTTP 503'));
        });
        await manager.EnqueueWithOptions([unknown]);
        await vi.waitFor(() => expect(manager.Failures).toHaveLength(2));
        expect(manager.Policy.Status('site')).toBe('testing');
        expect(manager.Schedule(downloadKey(unknown)).failure.hold).toBe('Needs review');
    });

    it('restores unrelated cooldowns and review holds when access returns', async () => {
        const { manager } = await fixture();
        for (const count of [1, 5]) {
            const failure = failureRecord(chapter('server'), 'server', manager.Policy, count);
            expect(reviewFailure(failure, 'v2', 'paid', true)).toBe(true);
            expect(failure.hold).toBe('Unavailable');
            expect(reviewFailure(failure, 'v2', 'viewable', true)).toBe(true);
            expect(failure.retry).toBe(false);
            expect(failure.hold).toBe(count === 5 ? 'Needs review' : undefined);
        }
    });

    it('restores retry eligibility on public sites after a transient omission without bypassing exhausted retries', async () => {
        const { manager } = await fixture();
        for (const attempts of [1, 5]) {
            const entry = failureRecord(chapter('1'), 'server', manager.Policy, attempts);
            reviewFailure(entry, 'v1', 'unknown');
            expect(reviewFailure(entry, 'v1', 'viewable')).toBe(true);
            expect(entry.hold).toBe(attempts === 5 ? 'Needs review' : undefined);
            expect(entry.retry).toBe(false);
        }
    });

    it('requires a fresh review before resuming an automatic retry on a newer parser', async () => {
        const { db, manager, scheduler } = await fixture();
        const source = Object.create(plugin) as MangaPlugin;
        source.ParserRevision = 'old';
        const parent = new Manga(null, source, 'series', 'Series');
        const item = parent.CreateEntry('retry', 'Retry');
        parent.ChapterAccess.set('retry', 'viewable');
        const key = downloadKey(item);
        const failure = failureRecord(item, 'parser', manager.Policy, 1);
        source.ParserRevision = 'updated';
        reviewFailure(failure, source.ParserRevision, 'viewable', true);
        scheduler.MarkFailed(key, 7, failure);
        await manager.EnqueueWithOptions([item]);
        const plugins = { WebsitePlugins: [source] } as unknown as PluginController;
        const same = (await fixture(db)).manager;
        await same.Restore(plugins);
        const queued = same.Queue.Value[0];
        expect(queued.Status.Value).toBe(Status.Queued);
        expect((queued.Media as Chapter).Parent.ChapterAccess.get('retry')).toBe('viewable');
        source.ParserRevision = 'newer';
        const updated = (await fixture(db)).manager;
        await updated.Restore(plugins);
        expect(updated.Queue.Value[0].Status.Value).toBe(Status.Failed);
        expect(updated.Schedule(key).failure.reviewed).toBe('updated');
    });

    it('holds repeated 404s and other failures independently, with manual override and success reset', async () => {
        const { manager, scheduler } = await fixture();
        const item = chapter('failure');
        const key = downloadKey(item);
        for (const [reason, limit, expected] of [['unavailable', 3, 'Unavailable'], ['server', 5, 'Needs review']] as const) {
            for (let i = 1; i <= limit; i++) {
                const row = failureRecord(item, reason, manager.Policy, i, scheduler.GetSchedule(key)?.failure);
                scheduler.MarkFailed(key, 7, row);
                expect(row.hold).toBe(i === limit ? expected : undefined);
            }
            expect((await manager.EnqueueWithOptions([item])).skipped).toEqual({ [expected]: 1 });
            scheduler.MarkDownloaded(key);
            expect(scheduler.GetSchedule(key).failure).toBeUndefined();
        }
        expect((await manager.EnqueueWithOptions([item], { manualOverride: true })).accepted).toBe(1);
    });

    it('reviews each new parser once, retaining restricted or uncertain access', async () => {
        const { manager } = await fixture();
        for (const access of ['viewable', 'unknown', 'paid', 'region restricted', 'login required', 'removed', 'unreleased'] as const) {
            const row = failureRecord(chapter('1'), 'parser', manager.Policy, 1);
            row.revision = row.reviewed = 'old';
            expect(reviewFailure(row, 'old', access)).toBe(access !== 'viewable');
            expect(reviewFailure(row, 'new', access)).toBe(true);
            expect(row.retry).toBe(access === 'viewable');
            expect(row.hold).toBe(access === 'viewable' ? undefined : access === 'unknown' ? 'Needs review' : 'Unavailable');
            expect(reviewFailure(row, 'new', access)).toBe(false);
        }
    });

    it('persists the next series check and caps consecutive list failures at one week', async () => {
        vi.useFakeTimers();
        const { manager, db } = await fixture();
        const pref = manager.Policy.series.example = { checked: Date.now() };
        for (const hours of [1, 6, 24, 72, 168, 168]) {
            deferList(pref);
            expect(nextCheck(pref, 7)).toBe(Date.now() + hours * 3600000);
        }
        await manager.Policy.Save();
        expect((await fixture(db)).manager.Policy.series.example.retryListAt).toBe(nextCheck(pref, 7));
    });
});

describe('persistent downloads', () => {
    it.each([
        [undefined, 'Series ／ Title'],
        ['My / alias', 'My ／ alias']
    ])('records the exact image destination with folder alias %s', async (alias, folderName) => {
        // The registry also constructs XML-based exporters in the Node test environment.
        vi.stubGlobal('DOMParser', class {});
        vi.stubGlobal('XMLSerializer', class {});
        const { manager, scheduler, db } = await fixture();
        const source = Object.create(plugin) as MangaPlugin;
        Object.defineProperties(source, { storageController: { value: db }, URI: { value: new URL('https://example.org') } });
        const item = new Manga(null, source, 'series', 'Series / Title').CreateEntry('chapter', '第1話「まず名前から」');
        manager.Policy.series['site :: series'] = { alias, primary: 'other' };
        manager.Policy.series.other = { alias: 'Shared alias' };
        const opened: string[] = [];
        const stream = { write: vi.fn(), close: vi.fn() };
        const handle = {
            name: 'folder',
            values: () => [].values(),
            getDirectoryHandle: async (name: string, options?: FileSystemGetDirectoryOptions) => {
                if (!options?.create) throw new DOMException('No previous chapter', 'NotFoundError');
                opened.push(name);
                return handle;
            },
            getFileHandle: async (name: string) => {
                opened.push(name);
                return { createWritable: async () => stream };
            }
        };
        const directory = { EnsureAccess: vi.fn(), Value: handle };
        const settings = { OpenScope: () => ({ Get: (key: string) => key === Key.MediaDirectory ? directory :
            { Value: key === Key.MangaExportFormat ? 'image/*' : key === Key.UseWebsiteSubDirectory } }) } as unknown as SettingsManager;
        const scanner = new DownloadDirectoryScanner(db, settings, scheduler, manager.Policy);
        vi.spyOn(scanner, 'Record').mockImplementation(async (_chapter, _output, parts) => parts.join('/'));
        vi.stubGlobal('HakuNeko', {
            DownloadManager: manager, SettingsManager: settings, DownloadDirectoryScanner: scanner,
            MediaFolder: { Directory: directory, Path: { Value: '/mnt/media' } }
        });
        const key = await db.SaveTemporary(new Blob(['image'], { type: 'image/png' }));
        await item.Store(new Map([[0, key]]));
        expect(opened).toEqual(['Site', folderName, '第1話「まず名前から」', '1.png']);
        expect(scanner.Path(item)).toEqual(opened.slice(0, -1));
        expect(item.OutputPath).toBe(opened.slice(0, -1).join('/'));
        const rows = manager.Filesystem.Recent().reverse();
        expect(rows.map(row => row.event)).toEqual(['OPEN', 'OPEN', 'OPEN', 'WRITE', 'SAVED']);
        expect(rows.map(row => row.path)).toEqual([1, 2, 3, 4, 4].map(n => `/mnt/media/${opened.slice(0, n).join('/')}`));
        expect(rows.every(row => !row.relative)).toBe(true);
        expect(manager.Policy.history).toEqual([]);
        manager.Policy.series['site :: series'].alias = 'Changed';
        HakuNeko.MediaFolder.Path.Value = '/mnt/changed';
        expect(scanner.Path(item)[1]).toBe('Changed');
        expect(item.Parent.Title).toBe('Series / Title');
        expect(item.Destination).toEqual({ root: '/mnt/media', path: `/mnt/media/Site/${folderName}/第1話「まず名前から」`,
            parts: opened.slice(0, -1), alias });
    });

    function mockImages(items: Chapter[]) {
        vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
        const fetch = vi.fn(async () => new Blob(['image']));
        for (const item of items) {
            vi.spyOn(item, 'Update').mockResolvedValue(undefined);
            Object.defineProperty(item, 'Entries', { value: { Value: [{ Link: item.Identifier, Fetch: fetch }] } });
            vi.spyOn(item, 'Store').mockResolvedValue(undefined);
        }
        return fetch;
    }

    it('defaults to one writer and downloads another site while the first is saving', async () => {
        const { manager } = await fixture();
        const items = [chapter('first'), otherChapter('other', 'second'), otherChapter('last', 'third')];
        const fetch = mockImages(items);
        const gate = Promise.withResolvers<void>();
        vi.mocked(items[0].Store).mockReturnValue(gate.promise);
        await manager.Enqueue(...items);
        const [first, second, third] = manager.Queue.Value;
        await vi.waitFor(() => expect(second.WaitingToSave.Value).toBe(true));
        expect(first.Status.Value).toBe(Status.Processing);
        expect(first.WaitingToSave.Value).toBe(false);
        expect(second.Status.Value).toBe(Status.Processing);
        expect(items[1].Store).not.toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(third.Status.Value).toBe(Status.Queued);
        gate.reject(new DOMException('changed', 'InvalidStateError'));
        await vi.waitFor(() => expect(third.Status.Value).toBe(Status.Completed));
        expect(second.Status.Value).toBe(Status.Completed);
        expect(first.Status.Value).toBe(Status.Failed);
        expect(items[1].Store).toHaveBeenCalledBefore(vi.mocked(items[2].Store));
    });

    it('stops waiting saves on disk exhaustion and reuses their pages after resume', async () => {
        const { manager } = await fixture();
        const items = [chapter('first'), otherChapter('other', 'second')];
        const fetch = mockImages(items);
        const gate = Promise.withResolvers<void>();
        vi.mocked(items[0].Store).mockReturnValue(gate.promise);
        await manager.Enqueue(...items);
        const second = manager.Queue.Value[1];
        await vi.waitFor(() => expect(second.WaitingToSave.Value).toBe(true));
        gate.reject(new Error('Disk full'));
        await vi.waitFor(() => expect(second.Status.Value).toBe(Status.Queued));
        expect(manager.Policy.storagePause).toContain('Disk full');
        expect(items[1].Store).not.toHaveBeenCalled();
        await manager.Control('resume');
        await vi.waitFor(() => expect(second.Status.Value).toBe(Status.Completed));
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('applies live write limits in FIFO order and restores the saved limit', async () => {
        const { manager, db } = await fixture();
        manager.Policy.settings.parallel = 4;
        const items = ['a', 'b', 'c', 'd'].map(id => otherChapter(id, id));
        mockImages(items);
        const ready = items.map(() => Promise.withResolvers<void>());
        items.forEach((item, i) => vi.mocked(item.Update).mockReturnValue(ready[i].promise));
        const gates = items.map(() => Promise.withResolvers<void>());
        const started: number[] = [];
        items.forEach((item, i) => vi.mocked(item.Store).mockImplementation(async () => {
            started.push(i);
            await gates[i].promise;
        }));
        await manager.Enqueue(...items);
        // FIFO is defined by save requests, independent of network timing.
        ready[0].resolve();
        await vi.waitFor(() => expect(started).toEqual([0]));
        for (const i of [1, 2, 3]) {
            ready[i].resolve();
            await vi.waitFor(() => expect(manager.Queue.Value[i].WaitingToSave.Value).toBe(true));
        }
        manager.Policy.settings.writes = 2;
        await manager.Policy.Save();
        manager.Process();
        await vi.waitFor(() => expect(started).toEqual([0, 1]));
        expect((await fixture(db)).manager.Policy.settings.writes).toBe(2);
        manager.Policy.settings.writes = 1;
        manager.Process();
        gates[1].resolve();
        await vi.waitFor(() => expect(manager.Queue.Value[1].Status.Value).toBe(Status.Completed));
        expect(started).toEqual([0, 1]);
        gates[0].resolve();
        await vi.waitFor(() => expect(started).toEqual([0, 1, 2]));
        gates[2].resolve();
        await vi.waitFor(() => expect(started).toEqual([0, 1, 2, 3]));
        gates[3].resolve();
        await vi.waitFor(() => expect(manager.Queue.Value.every(task => task.Status.Value === Status.Completed)).toBe(true));
    });

    it('keeps downloading after a chapter export fails and retains its pages for retry', async () => {
        const { manager } = await fixture();
        const items = ['one', 'two'].map(chapter);
        const fetch = mockImages(items);
        vi.mocked(items[0].Store).mockRejectedValueOnce(new DOMException('changed', 'InvalidStateError'));
        await manager.Enqueue(...items);
        await vi.waitFor(() => expect(manager.Queue.Value.map(task => task.Status.Value)).toEqual([Status.Failed, Status.Completed]));
        expect(manager.Policy.settings.paused).toBe(false);
        expect(manager.Policy.Status('site')).toBe('healthy');
        expect(manager.Policy.history.some(entry => entry.result === 'export')).toBe(true);
        await manager.Control('retry', manager.Queue.Value[0]);
        await vi.waitFor(() => expect(manager.Queue.Value[0].Status.Value).toBe(Status.Completed));
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('preserves explicit task pauses across website and global resume', async () => {
        const { manager } = await fixture();
        await manager.EnqueueWithOptions([chapter('1')]);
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
        // A manual enqueue resumes the manager, then the disk-full failure
        // pauses it again without penalizing the website.
        await manager.Enqueue(chapter('1'));
        await vi.waitFor(() => expect(manager.Policy.settings.paused).toBe(true));
        expect(manager.Policy.Status('site')).toBe('healthy');
        expect(manager.Queue.Value[0].Status.Value).toBe(Status.Failed);
        expect(manager.HasRecentFailure(manager.Queue.Value[0])).toBe(false);
        expect(manager.Policy.history[0].result).toBe('disk');
        await manager.Enqueue(chapter('2'));
        expect(manager.Policy.settings.paused).toBe(true);
        expect(manager.Queue.Value[0].Status.Value).toBe(Status.Queued);
        manager.CheckSpace = async () => 2 ** 24;
        await manager.Control('resume');
        expect(manager.Policy.storagePause).toBe('');
        expect(manager.Policy.warning).not.toContain('Downloads paused');
    });

    it('restores paused and prioritized tasks without duplicating them', async () => {
        const { manager, db } = await fixture();
        await manager.EnqueueWithOptions([chapter('1'), chapter('2')]);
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

    it('restores local completed paths outside this session and forgets UI entries independently of download status', async () => {
        const { scheduler, db } = await fixture();
        const key = downloadKey(chapter('done'));
        const destination = { path: '/mnt/old/Series/Chapter done.cbz', root: '/mnt/old', parts: ['Series', 'Chapter done.cbz'] };
        await scheduler.MarkDownloaded(key, destination.parts.join('/'), {
            site: 'site', series: 'series', title: 'Series', id: 'done', chapter: 'Chapter done', destination, time: 12345
        });
        const plugins = { WebsitePlugins: [plugin] } as unknown as PluginController;
        const restored = (await fixture(db)).manager;
        await restored.Restore(plugins);
        const [task] = restored.Queue.Value;
        expect(task.Status.Value).toBe(Status.Completed);
        expect(task).toMatchObject({ Restored: true, CompletedAt: 12345, Destination: destination });
        await restored.Dequeue(task);
        const next = await fixture(db);
        await next.manager.Restore(plugins);
        expect(next.manager.Queue.Value).toHaveLength(0);
        expect(next.scheduler.IsDownloaded(key)).toBe(true);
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

    it('keeps temporary page storage failures out of the website counters', async () => {
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close() {} })));
        const { db, manager } = await fixture();
        vi.spyOn(db, 'SaveTemporary').mockRejectedValue(new Error('IndexedDB transaction failed'));
        const pages = new DownloadPages(db, 'test', manager.Policy, 'site');
        const item = { Parent: null, Fetch: async () => new Blob(['data']) };
        const error = await pages.Fetch([item], new AbortController().signal, new Map(), () => {}).catch(error => error);
        expect(classify(error)).toBe('storage');
    });
});

describe('library safety', () => {
    function seriesWithTitles(id: string, titles: string[]) {
        const parent = new Manga(null, plugin, id, 'Series');
        const items = titles.map((title, index) => parent.CreateEntry(`${id}-${index}`, title));
        Object.defineProperty(parent, 'Entries', { value: { Value: items } });
        return items;
    }

    it('does not transfer a read flag or authorize cleanup by title', async () => {
        const { manager, db } = await fixture();
        const flags = new ItemflagManager(db);
        const [read, unread] = seriesWithTitles('same', ['特別更新', '特別更新']);
        await flags.FlagItem(read, FlagType.Viewed);
        expect((await flags.GetUnFlaggedItems(read.Parent)).map(entry => entry.Identifier)).toEqual([unread.Identifier]);
        expect(await flags.GetItemFlagType(unread)).toBeUndefined();
        const scanner = { expired: [unread, read], RemoveRead: vi.fn(async (_item: Chapter) => true) };
        const auto = new AutoDownloadScheduler(manager, scanner as unknown as DownloadDirectoryScanner, null, null, flags);
        expect(await auto.RemoveRead()).toBe(1);
        expect(scanner.RemoveRead.mock.calls.map(([item]) => item.Identifier)).toEqual([read.Identifier]);
        await flags.FlagItem(unread, FlagType.Viewed);
        await flags.UnflagItem(read);
        expect(await flags.IsConfirmedViewed(unread)).toBe(true);
        expect(await flags.GetItemFlagType(read)).toBeUndefined();
    });

    it('does not assign a legacy reading mark when two IDs share its hash', async () => {
        const db = storage();
        const parent = new Manga(null, plugin, 'legacy', 'Series');
        const items = ['Aa', 'BB'].map(id => parent.CreateEntry(id, 'Special'));
        Object.defineProperty(parent, 'Entries', { value: { Value: items } });
        await new ItemflagManager(db).FlagItem(items[0], FlagType.Viewed);
        const key = 'site :: legacy';
        const flags = await db.LoadPersistent<{ Identifier?: string }[]>(Store.Itemflags, key);
        delete flags[0].Identifier;
        await db.SavePersistent(flags, Store.Itemflags, key);
        const restored = new ItemflagManager(db);
        expect((await restored.GetUnFlaggedItems(parent)).map(item => item.Identifier)).toEqual(['Aa', 'BB']);
        await restored.FlagItem(items[0], FlagType.Viewed);
        expect(await restored.IsConfirmedViewed(items[0])).toBe(true);
        expect(await restored.GetItemFlagType(items[1])).toBeUndefined();
    });

    it('migrates unambiguous titles only and does not authorize cleanup from migrated flags', async () => {
        const flags = new ItemflagManager(storage());
        const [one, special] = seriesWithTitles('old', ['First', 'Special', 'Special']);
        const [replacement, other] = seriesWithTitles('new', ['First', 'Special']);
        await flags.FlagItem(one, FlagType.Viewed);
        await flags.FlagItem(special, FlagType.Viewed);
        await flags.MigrateFlags(one.Parent, replacement.Parent);
        expect(await flags.GetItemFlagType(replacement)).toBe(FlagType.Viewed);
        expect(await flags.IsConfirmedViewed(replacement)).toBe(false);
        expect(await flags.GetItemFlagType(other)).toBeUndefined();
    });

    async function mount() {
        const { manager, scheduler, db } = await fixture();
        const [item] = seriesWithTitles('book', ['特別更新']);
        const read = vi.fn(async () => new Blob(['image']));
        const output = { kind: 'directory', name: item.Title, values: () => [{ name: '1.png', kind: 'file', getFile: read }],
            isSameEntry: async (other: unknown) => other === output };
        const reopen = vi.fn(async () => output);
        const series = { kind: 'directory', name: 'Series', values: () => [output], getDirectoryHandle: reopen,
            getFileHandle: vi.fn(async (name: string) => ({ name, kind: 'file', getFile: read })) };
        const root = { values: vi.fn(() => [series]), getDirectoryHandle: async () => series, queryPermission: async () => 'granted' };
        const directory = { EnsureAccess: vi.fn(), Value: root };
        const format = { Value: 'image/*' };
        const settings = { OpenScope: () => ({ Get: (key: string) => key === Key.MediaDirectory ? directory
            : key === Key.MangaExportFormat ? format : { Value: false } }) } as unknown as SettingsManager;
        const scanner = new DownloadDirectoryScanner(db, settings, scheduler, manager.Policy);
        manager.Scanner = scanner;
        return { item, db, scanner, scheduler, root, reopen, read, manager, format, series, output };
    }

    it('finds image folders on selection without a scan and clears stale state when removed', async () => {
        const { manager, item, scheduler, root, reopen, scanner } = await mount();
        await manager.CheckChapters([item], () => true);
        expect(root.values).not.toHaveBeenCalled();
        expect(item.DetectedPath.Value).toEqual(scanner.Path(item));
        expect(scheduler.IsDownloaded(downloadKey(item))).toBe(true);
        reopen.mockRejectedValue(new DOMException('missing', 'NotFoundError'));
        expect((await manager.EnqueueWithOptions([item])).accepted).toBe(1);
        expect(item.DetectedPath.Value).toBeNull();
        expect(scheduler.IsDownloaded(downloadKey(item))).toBe(false);
        expect(scanner.repairs).toEqual([]);
    });

    it('rejects empty folders and zero-byte pages', async () => {
        const { item, scanner, output, read, series } = await mount();
        read.mockResolvedValue(new Blob());
        expect((await scanner.Check(item)).state).toBe('incomplete');
        output.values = () => [];
        expect((await scanner.Check(item)).state).toBe('incomplete');
        await scanner.BeginExport(item, scanner.Path(item), series as unknown as FileSystemDirectoryHandle);
    });

    it('does not count a recorded archive as an image folder', async () => {
        const { scanner, item, scheduler, db, reopen } = await mount();
        const key = downloadKey(item);
        await scheduler.MarkDownloaded(key, 'Series/old.cbz');
        await db.SavePersistent({ handle: { kind: 'file', name: 'old.cbz' }, count: 5 }, Store.Downloads, 'output:' + key);
        reopen.mockRejectedValueOnce(new DOMException('missing', 'NotFoundError'));
        expect((await scanner.Check(item)).state).toBe('incomplete');
        expect(scheduler.IsDownloaded(key)).toBe(false);
        expect((await scanner.Check(item)).state).toBe('stored');
    });

    it.each([['application/pdf', '.pdf'], ['application/x-cbz', '.cbz'], ['application/epub+zip', '.epub']])(
        'checks the configured %s file independently of an existing image directory', async (type, extension) => {
            const { item, scanner, format, series, scheduler, db } = await mount();
            await db.SavePersistent({ handle: { kind: 'directory', name: item.Title }, count: 1 }, Store.Downloads, 'output:' + downloadKey(item));
            expect((await scanner.Check(item)).state).toBe('stored');
            format.Value = type;
            series.getFileHandle.mockRejectedValueOnce(new DOMException('missing', 'NotFoundError'));
            expect((await scanner.Check(item)).state).toBe('incomplete');
            expect(scheduler.IsDownloaded(downloadKey(item))).toBe(false);
            expect((await scanner.Check(item)).state).toBe('stored');
            expect(series.getFileHandle).toHaveBeenCalledWith(item.Title + extension);
        });

    it('logs a single-entry batch skip and only allows a confirmed individual overwrite', async () => {
        const { item, manager, scanner, output, series } = await mount();
        vi.spyOn(manager, 'Process').mockImplementation(() => {});
        const confirm = manager.ConfirmDownload = vi.fn(() => false);
        expect((await manager.EnqueueWithOptions([item])).skipped).toEqual({ downloaded: 1 });
        expect(confirm).not.toHaveBeenCalled();
        expect(manager.Policy.history[0].result).toBe('skipped: downloaded');
        await manager.Enqueue(item);
        expect(confirm).toHaveBeenCalledOnce();
        expect(manager.Queue.Value).toHaveLength(0);
        confirm.mockReturnValue(true);
        await manager.Enqueue(item);
        expect(manager.Queue.Value[0].ApprovedOutput).toBe(output);
        item.ApprovedOutput = manager.Queue.Value[0].ApprovedOutput;
        await scanner.BeginExport(item, scanner.Path(item), series as unknown as FileSystemDirectoryHandle);
    });

    it('lists only existing series directories, deduplicating repeated entries', async () => {
        const { scanner, item } = await mount();
        const absent = new Manga(null, plugin, 'missing', 'Missing');
        expect(await scanner.ExistingSeriesFolders([absent, item.Parent, item.Parent])).toEqual([['Series']]);
        expect(await scanner.ExistingSeriesFolders([absent])).toEqual([]);
    });

    it('blocks a second chapter ID at the same destination during inspection and manual export', async () => {
        const { item, scanner, scheduler, db } = await mount();
        const other = item.Parent.CreateEntry('different', item.Title);
        await scanner.Scan();
        await scanner.BeginExport(item);
        await expect(scanner.BeginExport(other)).rejects.toThrow('Destination conflict');
        await scanner.Scan();
        expect(await scanner.Inspect(other, false)).toBe('conflict');
        expect(scheduler.IsDownloaded(downloadKey(other))).toBe(false);
        expect(scanner.repairs).toEqual([]);
        expect(scanner.expired).toEqual([]);
        await db.RemovePersistent(Store.Downloads, 'writing:' + downloadKey(item));
        await scanner.Scan();
        expect(await scanner.Inspect(item, false)).toBe('stored');
        expect(await scanner.Inspect(other, false)).toBe('conflict');
    });

    it('does not grant overwrite permission by scanning an external directory', async () => {
        const { item, scanner, root } = await mount();
        await scanner.Scan();
        expect(await scanner.Inspect(item, false)).toBe('stored');
        const parent = await root.getDirectoryHandle() as unknown as FileSystemDirectoryHandle;
        await expect(scanner.BeginExport(item, scanner.Path(item), parent)).rejects.toThrow('Unverified destination');
    });

    it('retries short SMB reads without invalidating completed downloads', async () => {
        const { item, scanner, read, scheduler } = await mount();
        await scanner.Scan();
        await scheduler.MarkDownloaded(downloadKey(item), scanner.Path(item).join('/'));
        const file = new Blob(['image']);
        vi.spyOn(file, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(2));
        read.mockResolvedValue(file);
        expect(await scanner.Inspect(item, true, false)).toBe('unverified');
        expect(read).toHaveBeenCalledTimes(4);
        expect(scheduler.IsDownloaded(downloadKey(item))).toBe(true);
        expect(scanner.repairs).toEqual([]);
    });

    it('protects unowned files when the website lists two chapters with one title', async () => {
        const { scanner, scheduler } = await mount();
        const items = seriesWithTitles('legacy', ['特別更新', '特別更新']);
        await scanner.Scan();
        for (const entry of items) expect(await scanner.Inspect(entry, false)).toBe('conflict');
        expect(scheduler.GetAllDownloaded()).toEqual([]);
    });

    it('reopens stale directory handles on a transient SMB error', async () => {
        const { scanner, item, root, read, reopen } = await mount();
        const changed = new DOMException('changed', 'InvalidStateError');
        root.values.mockImplementationOnce(() => { throw changed; });
        read.mockRejectedValueOnce(changed);
        await scanner.Scan();
        expect(root.values).toHaveBeenCalledTimes(2);
        expect(await scanner.Inspect(item, false)).toBe('stored');
        expect(reopen).toHaveBeenCalledWith(item.Title);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('keeps the completed status and forbids repair and cleanup when SMB cannot verify a file', async () => {
        const { scanner, scheduler, item, read } = await mount();
        await scanner.Scan();
        await scheduler.MarkDownloaded(downloadKey(item), scanner.Path(item).join('/'));
        read.mockRejectedValue(new DOMException('stale', 'InvalidStateError'));
        expect(await scanner.Inspect(item, true, false)).toBe('unverified');
        expect(read).toHaveBeenCalledTimes(4);
        expect(scheduler.IsDownloaded(downloadKey(item))).toBe(true);
        expect(scanner.repairs).toEqual([]);
        expect(scanner.expired).toEqual([]);
        expect(scanner.findings[0]).toContain('InvalidStateError');
        expect(await scanner.RemoveRead(item)).toBe(false);
    });
});

describe('Download ALL series', () => {
    function scanFixture(manager: DownloadManager, entries: Chapter[]) {
        const parent = entries[0].Parent;
        const bookmark = {
            Parent: parent.Parent, Title: parent.Title, StorageKey: 'site :: series', Entries: { Value: entries },
            ChapterAccess: parent.ChapterAccess, Update: vi.fn(), GetUnflaggedContent: async () => entries
        };
        const bookmarks = { Entries: { Value: [bookmark] } };
        const scanner = {
            Directory: { EnsureAccess: vi.fn() }, Scan: vi.fn(async () => {}),
            Path: (item: Chapter) => [item.Title], Inspect: vi.fn<(_: Chapter) => string>(() => 'missing')
        };
        const settings = { OpenScope: () => ({ Get: () => ({ Value: true }) }) };
        const auto = new AutoDownloadScheduler(manager, scanner as unknown as DownloadDirectoryScanner, bookmarks as unknown as BookmarkPlugin,
            settings as unknown as SettingsManager, { LoadContainerFlags: vi.fn() } as unknown as ItemflagManager);
        const add = (item: Chapter) => {
            const extra = { ...bookmark, Parent: item.Parent.Parent, StorageKey: `${item.Parent.Parent.Identifier} :: ${item.Identifier}`,
                Entries: { Value: [item] }, Update: vi.fn(), GetUnflaggedContent: async () => [item] };
            bookmarks.Entries.Value.push(extra);
            return extra;
        };
        return { auto, bookmark, bookmarks, scanner, add };
    }

    it('persists a scan-only request and runs only the deferred bookmark after restart', async () => {
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('document', new EventTarget());
        vi.spyOn(timers, 'SetTimeout').mockResolvedValue(1);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-01-02T07:00Z'));
        const { manager, db } = await fixture();
        const { auto, bookmark, add } = scanFixture(manager, [chapter('1')]);
        const other = add(otherChapter('site', 'other'));
        manager.Policy.Site('site').update = { ...defaultSchedule, time: '18:00' };
        manager.Policy.series[other.StorageKey] = { update: defaultSchedule };
        expect(await auto.Run('check')).toMatchObject({ checked: 1, accepted: 0 });
        expect(other.Update).toHaveBeenCalledOnce();
        expect(bookmark.Update).not.toHaveBeenCalled();
        expect(manager.Policy.deferred[bookmark.StorageKey]).toMatchObject({ at: Date.parse('2026-01-02T09:00Z'), mode: 'check' });
        const restored = (await fixture(db)).manager;
        const next = scanFixture(restored, [chapter('1')]);
        const untouched = next.add(otherChapter('site', 'other'));
        vi.setSystemTime(new Date('2026-01-03T08:00Z'));
        next.auto.RestoreDeferred();
        await vi.waitFor(() => expect(next.auto.Report.Value?.finished).toBeTruthy());
        expect(next.bookmark.Update).toHaveBeenCalledOnce();
        expect(untouched.Update).not.toHaveBeenCalled();
        expect(next.scanner.Directory.EnsureAccess).not.toHaveBeenCalled();
        expect(restored.Queue.Value).toHaveLength(0);
        expect(restored.Policy.deferred).toEqual({});
    });

    it('deduplicates scheduled scans, supports Run now and persists cancellation', async () => {
        vi.spyOn(timers, 'SetTimeout').mockResolvedValue(1);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-01-02T07:00Z'));
        const { manager, db } = await fixture();
        const { auto, bookmark, scanner } = scanFixture(manager, [chapter('1')]);
        manager.Policy.Site('site').update = { ...defaultSchedule, time: '18:00' };
        await auto.Run('automatic');
        expect(manager.Policy.deferred[bookmark.StorageKey].mode).toBe('automatic');
        await auto.Run('check');
        await auto.Run('check');
        expect(Object.keys(manager.Policy.deferred)).toEqual([bookmark.StorageKey]);
        expect(await auto.RunNow(bookmark.StorageKey)).toMatchObject({ checked: 1, accepted: 0 });
        expect(bookmark.Update).toHaveBeenCalledOnce();
        await auto.Run('all');
        expect(scanner.Scan).not.toHaveBeenCalled();
        expect(manager.Policy.deferred[bookmark.StorageKey].mode).toBe('all');
        await auto.CancelDeferred(bookmark.StorageKey);
        expect((await fixture(db)).manager.Policy.deferred).toEqual({});
    });

    it('wakes at the release time and retries a deferred download after folder access returns', async () => {
        const timer = vi.spyOn(timers, 'SetTimeout').mockResolvedValue(1);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-01-02T08:59Z'));
        const { manager } = await fixture();
        manager.Policy.storagePause = 'test';
        const { auto, scanner, bookmark } = scanFixture(manager, [chapter('1')]);
        manager.Policy.Site('site').update = { ...defaultSchedule, time: '18:00' };
        await auto.Run('all');
        expect(timer.mock.calls.at(-1)[1]).toBeGreaterThan(59000);
        expect(timer.mock.calls.at(-1)[1]).toBeLessThanOrEqual(60000);
        expect(bookmark.Update).not.toHaveBeenCalled();
        vi.setSystemTime(new Date('2026-01-02T09:00Z'));
        scanner.Directory.EnsureAccess.mockRejectedValueOnce(new Error('folder unavailable'));
        timer.mock.calls.at(-1)[0]();
        await vi.waitFor(() => expect(auto.Busy).toBe(false));
        expect(manager.Policy.deferred[bookmark.StorageKey]).toBeDefined();
        expect(auto.Report.Value.error).toContain('folder unavailable');
        vi.setSystemTime(new Date('2026-01-02T09:01:01Z'));
        timer.mock.calls.at(-1)[0]();
        await vi.waitFor(() => expect(auto.Busy).toBe(false));
        expect(bookmark.Update).toHaveBeenCalledOnce();
        expect(manager.Queue.Value).toHaveLength(1);
        expect(manager.Policy.deferred).toEqual({});
    });

    it('counts missing chapters during sync without enqueuing or requesting folder permission', async () => {
        const { manager } = await fixture();
        const { auto, scanner } = scanFixture(manager, [chapter('1'), chapter('2')]);
        Object.assign(scanner.Directory, { Value: { queryPermission: async () => 'granted' } });
        Object.assign(scanner, { Check: async (item: Chapter) => ({ state: item.Identifier === '1' ? 'stored' : 'missing' }) });
        expect(await auto.Run('check')).toMatchObject({ found: 1, accepted: 0 });
        expect(scanner.Directory.EnsureAccess).not.toHaveBeenCalled();
        expect(manager.Queue.Value).toHaveLength(0);
    });

    it('scans five sites and downloads from five others without borrowing idle slots', async () => {
        const { manager } = await fixture();
        const { auto, bookmarks, add } = scanFixture(manager, [chapter('first')]);
        const items = Array.from({ length: 11 }, (_, i) => otherChapter(`site-${i}`, `chapter-${i}`));
        for (const item of items) add(item);
        const scans = Promise.withResolvers<void>();
        const downloads = Promise.withResolvers<void>();
        for (const bookmark of bookmarks.Entries.Value) bookmark.Update.mockReturnValue(scans.promise);
        const started: string[] = [];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            started.push(this.Media.Parent.Parent.Identifier);
            await downloads.promise;
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        manager.Policy.settings.scans = 5;
        manager.Policy.settings.parallel = 5;
        const running = auto.Run('check');
        await vi.waitFor(() => expect(auto.Report.Value.active).toHaveLength(5));
        expect(bookmarks.Entries.Value.filter(item => item.Update.mock.calls.length)).toHaveLength(5);
        await manager.EnqueueWithOptions(items);
        await manager.Control('resume');
        expect(started).toHaveLength(5);
        expect(new Set([...started, ...auto.Report.Value.active.map(row => row.site)]).size).toBe(10);
        auto.Cancel();
        scans.resolve();
        expect(await running).toMatchObject({ cancelled: true, active: [] });
        expect(started).toHaveLength(5);
        downloads.resolve();
        await vi.waitFor(() => expect(started).toHaveLength(items.length));
    });

    it('prefers distinct backends, falls back to shared ones and respects live scan limits', async () => {
        const { manager } = await fixture();
        const { auto, bookmark, add } = scanFixture(manager, [chapter('first')]);
        const same = add(otherChapter('same', 'same'));
        const different = add(otherChapter('different', 'different'));
        const shared = vi.fn();
        vi.spyOn(bookmark.Parent, 'BackendKeys', 'get').mockReturnValue([shared]);
        vi.spyOn(same.Parent, 'BackendKeys', 'get').mockReturnValue([shared]);
        const gate = Promise.withResolvers<void>();
        for (const item of [bookmark, same, different]) item.Update.mockReturnValue(gate.promise);
        const running = auto.Run('check');
        await vi.waitFor(() => expect(bookmark.Update).toHaveBeenCalledOnce());
        expect(auto.Report.Value.active).toHaveLength(1);
        manager.Policy.settings.scans = 2;
        manager.Process();
        expect(different.Update).toHaveBeenCalledOnce();
        expect(same.Update).not.toHaveBeenCalled();
        manager.Policy.settings.scans = 3;
        manager.Process();
        expect(same.Update).toHaveBeenCalledOnce();
        gate.resolve();
        expect(await running).toMatchObject({ checked: 3, active: [] });
    });

    it('uses otherwise idle websites for scans when Download ALL resumes a paused queue', async () => {
        const { manager } = await fixture();
        const { auto, bookmark, add } = scanFixture(manager, [chapter('first')]);
        const other = add(otherChapter('other', 'other'));
        const gate = Promise.withResolvers<void>();
        other.Update.mockReturnValue(gate.promise);
        const run = vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            await gate.promise;
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.EnqueueWithOptions([chapter('waiting')]);
        const running = auto.Run('all');
        await vi.waitFor(() => expect(other.Update).toHaveBeenCalledOnce());
        expect(run).toHaveBeenCalledOnce();
        expect(bookmark.Update).not.toHaveBeenCalled();
        auto.Cancel();
        gate.resolve();
        expect(await running).toMatchObject({ cancelled: true });
    });

    it('finishes active jobs on the same site, scans, then starts manual, existing and new jobs in order', async () => {
        const { manager } = await fixture();
        manager.Policy.Site('site').chapterWait = { mode: 'flat', min: 0, max: 0 };
        manager.Policy.settings.parallel = manager.Policy.Site('site').parallel = 2;
        const first = Promise.withResolvers<void>();
        const second = Promise.withResolvers<void>();
        const scan = Promise.withResolvers<void>();
        const started: string[] = [];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            const id = this.Media.Identifier;
            started.push(id);
            if (id === 'a') await first.promise;
            if (id === 'b') await second.promise;
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.EnqueueWithOptions(['a', 'b', 'c'].map(chapter));
        await manager.Control('resume');
        const { auto, bookmark, scanner } = scanFixture(manager, [chapter('new')]);
        bookmark.Update.mockReturnValue(scan.promise);
        const running = auto.Run('all');
        expect(auto.Report.Value.current).toContain('Waiting');
        first.resolve();
        await vi.waitFor(() => expect(manager.Policy.history).toHaveLength(1));
        expect(scanner.Scan).not.toHaveBeenCalled();
        expect(started).toEqual(['a', 'b']);
        second.resolve();
        await vi.waitFor(() => expect(bookmark.Update).toHaveBeenCalledOnce());
        await manager.Enqueue(chapter('x'), chapter('y'));
        await manager.Enqueue(chapter('y'));
        expect(started).toEqual(['a', 'b']);
        scan.resolve();
        await running;
        await vi.waitFor(() => expect(started).toEqual(['a', 'b', 'y', 'x', 'c', 'new']));
    });

    it('starts new and existing downloads while another website is still scanning', async () => {
        const { manager } = await fixture();
        manager.Policy.Site('site').chapterWait = { mode: 'flat', min: 0, max: 0 };
        const { auto, bookmark, add } = scanFixture(manager, [chapter('slow')]);
        const slow = Promise.withResolvers<void>();
        bookmark.Update.mockReturnValue(slow.promise);
        add(otherChapter('fast', 'new'));
        manager.Policy.settings.scans = 2;
        manager.Policy.settings.parallel = 2;
        const started: string[] = [];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            started.push(this.Media.Identifier);
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.EnqueueWithOptions([chapter('queued'), otherChapter('unrelated', 'existing')]);
        const running = auto.Run('all');
        await vi.waitFor(() => expect(started).toEqual(['existing', 'new']));
        expect(auto.Busy).toBe(true);
        await manager.Enqueue(chapter('manual'));
        expect(started).toEqual(['existing', 'new']);
        slow.resolve();
        expect(await running).toMatchObject({ checked: 2, accepted: 2 });
        await vi.waitFor(() => expect(started).toEqual(['existing', 'new', 'manual', 'queued', 'slow']));
    });

    it('does not spend a scan slot waiting for a busy site and holds its queue through its last series', async () => {
        const { manager } = await fixture();
        const active = Promise.withResolvers<void>();
        const lastScan = Promise.withResolvers<void>();
        const started: string[] = [];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            started.push(this.Media.Identifier);
            if (this.Media.Identifier === 'active') await active.promise;
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.Enqueue(chapter('active'), chapter('queued'));
        const { auto, bookmark, add } = scanFixture(manager, [chapter('one')]);
        const last = add(chapter('two'));
        last.Update.mockReturnValue(lastScan.promise);
        const other = add(otherChapter('other', 'other'));
        const running = auto.Run('check');
        await vi.waitFor(() => expect(other.Update).toHaveBeenCalledOnce());
        expect(bookmark.Update).not.toHaveBeenCalled();
        active.resolve();
        await vi.waitFor(() => expect(last.Update).toHaveBeenCalledOnce());
        expect(bookmark.Update).toHaveBeenCalledBefore(last.Update);
        expect(started).toEqual(['active']);
        lastScan.resolve();
        expect(await running).toMatchObject({ checked: 3 });
        await vi.waitFor(() => expect(started).toEqual(['active', 'queued']));
    });

    it('leaves pending websites free to download and protects an in-flight update through cancellation', async () => {
        const { manager } = await fixture();
        const { auto, bookmark, add } = scanFixture(manager, [chapter('slow')]);
        const other = add(otherChapter('other', 'pending'));
        const gate = Promise.withResolvers<void>();
        bookmark.Update.mockReturnValue(gate.promise);
        const started: string[] = [];
        vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            started.push(this.Media.Identifier);
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.EnqueueWithOptions([chapter('held'), otherChapter('other', 'released')]);
        const running = auto.Run('all');
        await vi.waitFor(() => expect(bookmark.Update).toHaveBeenCalledOnce());
        await vi.waitFor(() => expect(started).toEqual(['released']));
        auto.Cancel();
        expect(started).toEqual(['released']);
        expect(other.Update).not.toHaveBeenCalled();
        gate.resolve();
        expect(await running).toMatchObject({ cancelled: true, accepted: 0 });
        await vi.waitFor(() => expect(started).toEqual(['released', 'held']));
    });

    it('resumes for Download ALL at the start and respects a newer pause', async () => {
        const { manager } = await fixture();
        const { auto, bookmark } = scanFixture(manager, [chapter('1')]);
        const scan = Promise.withResolvers<void>();
        bookmark.Update.mockReturnValue(scan.promise);
        const running = auto.Run('all');
        await vi.waitFor(() => expect(bookmark.Update).toHaveBeenCalledOnce());
        expect(manager.Policy.settings.paused).toBe(false);
        await manager.Control('pause');
        scan.resolve();
        expect(await running).toMatchObject({ accepted: 1 });
        expect(manager.Policy.settings.paused).toBe(true);
        expect(manager.Queue.Value[0].Status.Value).toBe(Status.Queued);
    });

    it('releases a cancelled scan while a job is still finishing', async () => {
        const { manager } = await fixture();
        const gate = Promise.withResolvers<void>();
        const run = vi.spyOn(DownloadTask.prototype, 'Run').mockImplementation(async function(this: DownloadTask) {
            await gate.promise;
            Reflect.set(this.Status, 'Value', Status.Completed);
        });
        await manager.Enqueue(chapter('running'));
        const { auto, bookmark } = scanFixture(manager, [chapter('scan')]);
        const pending = auto.Run('check');
        auto.Cancel();
        expect(await pending).toMatchObject({ cancelled: true });
        expect(bookmark.Update).not.toHaveBeenCalled();
        await manager.Enqueue(chapter('next'));
        gate.resolve();
        await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    });

    it('promotes manual batches without overriding site and task pauses', async () => {
        const { manager } = await fixture();
        manager.Policy.Site('site').paused = true;
        await manager.EnqueueWithOptions(['1', '2', '3'].map(chapter));
        const held = manager.Queue.Value[0];
        await manager.Control('pause', held);
        await manager.Enqueue(chapter('3'), chapter('4'));
        expect(manager.Policy.settings.paused).toBe(false);
        expect(manager.Policy.Site('site').paused).toBe(true);
        expect(manager.Queue.Value.map(task => task.Media.Identifier)).toEqual(['3', '4', '1', '2']);
        expect(held.Status.Value).toBe(Status.Paused);
        await manager.Control('pause');
    });

    it('limits scans across sites, skips busy sites and stops dispatching on cancellation', async () => {
        const { manager } = await fixture();
        manager.Policy.settings.scans = 2;
        const { auto, bookmarks, bookmark, scanner } = scanFixture(manager, [chapter('a')]);
        const gate = Promise.withResolvers<void>();
        bookmark.Update.mockReturnValue(gate.promise);
        const add = (id: string) => {
            const update = vi.fn(() => gate.promise);
            const parent = Object.assign(Object.create(MangaPlugin.prototype), { Identifier: id });
            bookmarks.Entries.Value.push({ ...bookmark, Parent: parent, StorageKey: id, Update: update });
            return update;
        };
        const same = add('site');
        const other = add('other');
        const last = add('last');
        const running = auto.Run('automatic');
        await vi.waitFor(() => expect(other).toHaveBeenCalledOnce());
        expect(bookmark.Update).toHaveBeenCalledOnce();
        expect(scanner.Scan).toHaveBeenCalledOnce();
        auto.Cancel();
        gate.resolve();
        expect(await running).toMatchObject({ cancelled: true, accepted: 0 });
        expect(same).not.toHaveBeenCalled();
        expect(last).not.toHaveBeenCalled();
        expect(manager.Policy.settings.paused).toBe(true);
    });

    it('reserves the shared destination for the preferred source even when it finishes last', async () => {
        const { manager } = await fixture();
        manager.Policy.settings.scans = 2;
        const { auto, bookmark, bookmarks, scanner } = scanFixture(manager, [chapter('preferred')]);
        const gate = Promise.withResolvers<void>();
        bookmark.Update.mockReturnValue(gate.promise);
        const parent = Object.assign(Object.create(MangaPlugin.prototype), { Identifier: 'other' });
        const alternate = new Manga(null, parent, 'other', 'Other').CreateEntry('alt', 'Alternate');
        bookmarks.Entries.Value.unshift({ ...bookmark, Parent: parent, StorageKey: 'other', Entries: { Value: [alternate] },
            Update: vi.fn(), GetUnflaggedContent: async () => [alternate] });
        manager.Policy.series.other = { primary: bookmark.StorageKey };
        scanner.Path = () => ['shared'];
        const running = auto.Run('automatic');
        await vi.waitFor(() => expect(scanner.Inspect).toHaveBeenCalledOnce());
        gate.resolve();
        expect(await running).toMatchObject({ accepted: 1, skipped: { duplicate: 1 } });
        expect(manager.Queue.Value[0].Media.Identifier).toBe('preferred');
        expect(manager.Policy.settings.paused).toBe(true);
    });

    it.each([1, 2])('checks stored alternatives before admission with %i scan slots', async scans => {
        const { manager } = await fixture();
        manager.Policy.settings.scans = scans;
        const { auto, bookmark, add, scanner } = scanFixture(manager, [chapter('1')]);
        const other = otherChapter('other', '1');
        const alternate = add(other);
        manager.Policy.series[alternate.StorageKey] = { primary: bookmark.StorageKey };
        const gate = Promise.withResolvers<void>();
        alternate.Update.mockReturnValue(gate.promise);
        scanner.Inspect.mockImplementation(item => item === other ? 'stored' : 'missing');
        const pending = auto.Run('automatic');
        await vi.waitFor(() => expect(scanner.Inspect).toHaveBeenCalledOnce());
        expect(manager.Queue.Value).toHaveLength(0);
        gate.resolve();
        expect(await pending).toMatchObject({ checked: 2, accepted: 0, skipped: { stored: 1, duplicate: 1 } });
    });

    it('alternates the ends of a descending list without changing it', () => {
        expect(pincerOrder([])).toEqual([]);
        expect(pincerOrder([1])).toEqual([1]);
        expect(pincerOrder([4, 3, 2, 1])).toEqual([1, 4, 2, 3]);
        expect(pincerOrder(Object.freeze([5, 4, 3, 2, 1]))).toEqual([1, 5, 2, 4, 3]);
    });

    it.each(['automatic', 'all'] as const)('checks locked stretches and queues isolated free chapters in %s', async mode => {
        const { manager } = await fixture();
        manager.Policy.storagePause = 'Downloads paused: test storage';
        const parent = new Manga(null, plugin, 'series', 'Series');
        const free = [1, 2, 3, 47, 64, 98, 99, 100];
        const entries = Array.from({ length: 100 }, (_, i) => {
            const n = 100 - i;
            const item = parent.CreateEntry(`${n}`, `第${n}話`);
            return free.includes(n) ? item.WithMetadata({ label: '無料' }, 'viewable')
                : item.WithMetadata({ label: '有料' }, n % 2 ? 'paid' : undefined);
        });
        const { auto, scanner } = scanFixture(manager, entries);
        expect(await auto.Run(mode)).toMatchObject({ accepted: 8, skipped: { paid: 92 } });
        expect(manager.Queue.Value.map(task => Number(task.Media.Identifier))).toEqual([1, 100, 2, 99, 3, 98, 47, 64]);
        expect(entries[0].Identifier).toBe('100');
        expect(scanner.Inspect).toHaveBeenCalledTimes(8);
        expect(manager.Queue.Value[0].Assessment).toMatchObject({ total: 100, remaining: 8, excluded: 92 });
    });

    it('keeps manual selection order, including a single explicit override, and excludes locked items from checks', async () => {
        const { manager } = await fixture();
        const entries = [chapter('5'), chapter('4').WithMetadata({ status: '未公開' }), chapter('3'), chapter('2')];
        const { auto } = scanFixture(manager, entries);
        expect(await auto.Run('check')).toMatchObject({ accepted: 0, found: 3, skipped: { unreleased: 1 } });
        expect((await manager.EnqueueWithOptions([entries[1]])).accepted).toBe(0);
        await manager.EnqueueWithOptions(entries);
        await manager.Enqueue(entries[1]);
        expect(manager.Queue.Value.map(t => t.Media.Identifier)).toEqual(['4', '5', '3', '2']);
        expect(manager.Queue.Value[0].Manual).toBe(true);
    });

    it('does not reserve a shared destination for a deferred candidate', async () => {
        const { manager, scheduler } = await fixture();
        const first = chapter('1');
        const other = new Chapter(null, manga, 'alternative', first.Title);
        scheduler.MarkFailed(downloadKey(first));
        const { auto } = scanFixture(manager, [first, other]);
        expect(await auto.Run('all')).toMatchObject({ accepted: 1, skipped: { 'not due': 1 } });
        expect(manager.Queue.Value[0].Media).toBe(other);
    });

    it('keeps labels separate from titles and only demotes standalone Japanese evidence', async () => {
        const parent = new Manga(null, plugin, 'series', 'Series');
        const item = parent.CreateEntry('1', '有料の恋').WithMetadata({ label: '待てば無料', statusLabel: 'FREE', token: 'secret', url: 'https://example.com' });
        expect(item.Row.text).toBe('有料の恋 待てば無料 FREE');
        expect(chapterDisplay(item).subtitle).toBe('待てば無料 FREE');
        expect(indicator(item)).toBeUndefined();
        item.WithMetadata({ label: 'ログインして読む' });
        expect(item.Title).toBe('有料の恋');
        expect(chapterDisplay(item).badge).toBe('要ログイン');
        expect(indicator(item, { disabled: ['ログインして読む'] })).toBeUndefined();
        item.WithMetadata({ badge: '🔒' });
        expect(indicator(item)?.access).toBe('restricted');
        item.WithMetadata({ badge: '有料' }, 'viewable');
        expect(indicator(item, { ignore: ['有料'] })).toBeUndefined();
        item.WithMetadata({ badge: '無料' }, 'paid');
        expect(chapterDisplay(item).badge).toBe('有料');
        expect(validRules({ ignore: [''] })).toBe(false);
        expect(validRules({ ignore: ['先読み'] })).toBe(true);
    });

    it('persists site rules and queue evidence, counts each label once per chapter and respects disabled rules', async () => {
        const { manager, db } = await fixture();
        const item = chapter('1').WithMetadata({ badge: '先読み', label: '先読み' });
        const second = chapter('2').WithMetadata({ badge: '先読み' });
        expect(inspectIndicators([item, second], {})[0]).toMatchObject({ label: '先読み', count: 2, examples: ['Series · Chapter 1', 'Series · Chapter 2'] });
        await manager.EnqueueWithOptions([item]);
        manager.Policy.Site('other').indicators = { ignore: ['先読み'] };
        expect(manager.Restriction(item)).toBeUndefined();
        manager.Policy.Site('site').indicators = { ignore: ['先読み'] };
        await manager.Policy.Save();
        const restored = (await fixture(db)).manager;
        await restored.Restore({ WebsitePlugins: [plugin] } as unknown as PluginController);
        const pending = restored.Queue.Value[0].Media as Chapter;
        expect(restored.Restriction(pending)).toBe('restricted');
        restored.Policy.Site('site').indicators.disabled = ['先読み'];
        expect(restored.Restriction(pending)).toBeUndefined();
        await restored.RefreshChapters([chapter('1').WithMetadata({ badge: '公開終了' })]);
        expect(restored.Restriction(pending)).toBe('removed');
        await restored.RefreshChapters([chapter('1')]);
        expect(restored.Restriction(pending)).toBeUndefined();
    });

    it('keeps a queued restriction across parser updates until refreshed', async () => {
        const { manager, db } = await fixture();
        const source = Object.create(plugin) as MangaPlugin;
        source.ParserRevision = 'original';
        const series = new Manga(null, source, 'series', 'Series');
        await manager.EnqueueWithOptions([series.CreateEntry('1', 'First')]);
        await manager.RefreshChapters([series.CreateEntry('1', 'First').WithMetadata({}, 'paid')]);
        source.ParserRevision = 'changed';
        const restored = (await fixture(db)).manager;
        await restored.Restore({ WebsitePlugins: [source] } as unknown as PluginController);
        const pending = restored.Queue.Value[0].Media as Chapter;
        expect(restored.Restriction(pending)).toBe('paid');
        await restored.RefreshChapters([series.CreateEntry('1', 'First').WithMetadata({}, 'viewable')]);
        expect(restored.Restriction(pending)).toBeUndefined();
    });

    it('rechecks disappearing indicators without clearing other cooldowns or review holds', async () => {
        const { manager, scheduler } = await fixture();
        const entries = [chapter('1'), chapter('2'), chapter('3')];
        for (const [index, item] of entries.entries()) {
            if (index) scheduler.MarkFailed(downloadKey(item), 7, failureRecord(item, 'server', manager.Policy, index === 1 ? 1 : 5));
            item.WithMetadata({ badge: '有料' });
        }
        const { auto } = scanFixture(manager, entries);
        expect((await auto.Run('all')).skipped).toEqual({ paid: 3 });
        expect(manager.FailureIndicator(manager.Failures[0].failure)?.label).toBe('有料');
        entries.forEach(item => item.WithMetadata({ badge: '無料' }));
        expect(await auto.Run('all')).toMatchObject({ accepted: 1, skipped: { 'not due': 1, 'Needs review': 1 } });
        expect(manager.FailureIndicator(manager.Failures[0].failure)).toBeUndefined();
    });

    it('refreshes affected parser failures once, preserving holds and unrelated cooldowns across restarts', async () => {
        const { manager, scheduler, db } = await fixture();
        const source = Object.create(plugin) as MangaPlugin;
        source.ParserRevision = 'original';
        const parent = new Manga(null, source, 'series', 'Series');
        const items = ['fixed', 'locked', 'unknown', 'server', 'held', 'stored'].map(id => new Chapter(null, parent, id, id));
        for (const item of items) {
            const server = ['server', 'held'].includes(item.Identifier);
            scheduler.MarkFailed(downloadKey(item), 7, failureRecord(item, server ? 'server' : 'parser', manager.Policy, item.Identifier === 'held' ? 5 : 1));
        }
        const { auto, bookmark, scanner } = scanFixture(manager, items);
        manager.Policy.series[bookmark.StorageKey] = { checked: Date.now() };
        expect((await auto.Run('automatic')).checked).toBe(0);
        source.ParserRevision = 'new';
        bookmark.Update.mockImplementation(() => {
            parent.ChapterAccess.set('locked', 'paid');
            parent.ChapterAccess.set('unknown', 'unknown');
        });
        scanner.Inspect.mockImplementation((item: Chapter) => item.Identifier === 'stored' ? 'stored' : 'missing');
        const report = await auto.Run('automatic');
        expect(report).toMatchObject({ checked: 1, accepted: 1, skipped: { paid: 1, 'Needs review': 2, 'not due': 1, stored: 1 } });
        expect(manager.Queue.Value[0].Media.Identifier).toBe('fixed');
        expect(manager.Queue.Value[0].Recovery).toBe(true);
        expect((await auto.Run('automatic')).checked).toBe(0);
        expect(bookmark.Update).toHaveBeenCalledTimes(1);
        const restored = (await fixture(db)).manager;
        expect(restored.Failures.every(entry => entry.failure.reviewed === 'new')).toBe(true);
        expect(restored.Schedule(downloadKey(items[0])).failure.retry).toBe(false);
        expect(restored.Schedule(downloadKey(items[1])).failure.hold).toBe('Unavailable');
        expect(restored.Schedule(downloadKey(items[2])).failure.hold).toBe('Needs review');
        expect((await scanFixture(restored, items).auto.Run('automatic')).checked).toBe(0);
    });

    it('offers one outage probe through cooldown and keeps other chapters deferred', async () => {
        const { manager, scheduler } = await fixture();
        manager.Policy.storagePause = 'Downloads paused: test storage';
        const entries = [chapter('1'), chapter('2')];
        const { auto } = scanFixture(manager, entries);
        manager.Policy.Suspend('site', 'media', 'Series', 'HTTP 503');
        for (const item of entries) scheduler.MarkFailed(downloadKey(item), 7, failureRecord(item, 'server', manager.Policy, 1));
        expect((await auto.Run('all')).skippedSeries).toBe(1);
        manager.Policy.Site('site').media.until = Date.now() - 1;
        expect(await auto.Run('all')).toMatchObject({ accepted: 1, skipped: { 'not due': 1 } });
        expect(manager.Queue.Value[0].Recovery).toBe(true);
        expect(manager.Queue.Value[0].Status.Value).toBe(Status.Queued);
        expect(manager.Policy.Status('site')).toBe('testing');
    });

    it('tries another series after a media test finds only local copies', async () => {
        const { manager } = await fixture();
        const { auto, bookmark, bookmarks, scanner } = scanFixture(manager, [chapter('local')]);
        const other = { ...bookmark, StorageKey: 'site :: other', Update: vi.fn() };
        bookmarks.Entries.Value.push(other);
        scanner.Inspect.mockReturnValue('stored');
        manager.Policy.Suspend('site', 'media', 'Series', 'HTTP 503');
        manager.Policy.Site('site').media.until = Date.now() - 1;
        expect((await auto.Run('automatic')).checked).toBe(1);
        expect((await auto.Run('automatic')).checked).toBe(1);
        expect(bookmark.Update).toHaveBeenCalledTimes(1);
        expect(other.Update).toHaveBeenCalledTimes(1);
    });

    it('catches up once on reconnect or resume, respecting the check window and stop', async () => {
        vi.spyOn(timers, 'SetInterval').mockResolvedValue(1);
        vi.spyOn(timers, 'ClearInterval').mockImplementation(() => {});
        vi.stubGlobal('document', new EventTarget());
        vi.stubGlobal('window', new EventTarget());
        vi.stubGlobal('navigator', { onLine: false });
        const { manager } = await fixture();
        const { auto, bookmark } = scanFixture(manager, [chapter('1')]);
        await auto.Start();
        expect(auto.Busy).toBe(false);
        vi.stubGlobal('navigator', { onLine: true });
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('resume'));
        await vi.waitFor(() => expect(auto.Busy).toBe(false));
        expect(bookmark.Update).toHaveBeenCalledTimes(1);
        manager.Policy.series[bookmark.StorageKey].checked -= Day;
        const hour = new Date().getHours();
        manager.Policy.settings.start = (hour + 2) % 24;
        manager.Policy.settings.end = (hour + 3) % 24;
        document.dispatchEvent(new Event('resume'));
        expect(auto.Busy).toBe(false);
        manager.Policy.settings.start = manager.Policy.settings.end;
        document.dispatchEvent(new Event('resume'));
        await vi.waitFor(() => expect(auto.Busy).toBe(false));
        expect(bookmark.Update).toHaveBeenCalledTimes(2);
        auto.Stop();
        window.dispatchEvent(new Event('online'));
        expect(auto.Busy).toBe(false);
    });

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
        expect(load.mock.calls).toEqual([[Store.Downloads, 'writing:' + downloadKey(item)], [Store.Downloads, 'owner:series/chapter 1']]);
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
        await manager.EnqueueWithOptions([entries[1]]);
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
            version: 1, bookmarks: [], history: [], policy: structuredClone(defaults), settings: {}, flags: { series: [] },
            sites: { site: { parallel: 999 } }, series: { series: { page: 7 } }
        };
        vi.spyOn(InteractiveFileContentProvider.prototype, 'LoadFile').mockImplementation(async () => new Blob([JSON.stringify(data)]));
        await expect(backup.Restore()).rejects.toThrow('Invalid website preference');
        expect(bookmarks.Merge).not.toHaveBeenCalled();
        data.sites.site.parallel = 2;
        data.policy.chapterWait.max = 100;
        await expect(backup.Restore()).rejects.toThrow('Invalid download preference');
        data.policy.chapterWait.max = 800;
        manager.Policy.storagePause = 'Downloads paused: disk full';
        await backup.Restore();
        expect(manager.Policy.ChapterWait('site').max).toBe(800);
        expect(manager.Policy.settings.paused).toBe(true);
        expect(manager.Policy.storagePause).toContain('disk full');
        expect(flags.LoadContainerFlags).toHaveBeenCalledWith(bookmark);
        expect(manager.Policy.series.series.page).toBe(7);
    });
});
