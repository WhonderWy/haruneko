import { defaults, maxChapterWait, type ChapterWait, type DownloadPolicy, type HistoryItem, type SeriesPolicy, type WebsitePolicy } from './DownloadPolicy';
import { InteractiveFileContentProvider } from './InteractiveFileContentProvider';
import { validRules } from './ChapterIndicators';
import { validSchedule } from './UpdateSchedule';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import { Key } from './SettingsGlobal';
import type { SettingsManager } from './SettingsManager';
import { Store, type StorageController } from './StorageController';
import type { BookmarkSerialized } from './providers/Bookmark';
import { FlagType, type ItemFlag, type ItemflagManager } from './ItemflagManager';

// Never transfer passwords, proxy credentials, paths, executable settings or directory permissions.
const portable = [Key.MangaExportFormat, Key.UseWebsiteSubDirectory, Key.RetryCooldownDays,
    Key.DownloadScheduleInterval, Key.DownloadScheduleEnabled, Key.Language, Key.DescramblingFormat, Key.DescramblingQuality];
type Backup = {
    version: number; bookmarks: BookmarkSerialized[]; flags: Record<string, ItemFlag[]>;
    policy: typeof defaults; settings: Record<string, unknown>; sites: Record<string, WebsitePolicy>;
    series: Record<string, SeriesPolicy>; history: HistoryItem[];
};

function record(value: unknown) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function integer(value: number, min = 0, max = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value >= min && value <= max;
}

// A portable reading mark is never proof of local archive ownership.
function portableFlag(flag: ItemFlag): ItemFlag {
    return { IdentifierHash: flag.IdentifierHash, TitleHash: flag.TitleHash, kind: flag.kind };
}

function fields(value: object, strings: string[], numbers: string[], booleans: string[] = []) {
    return record(value) && strings.every(key => value[key] === undefined || typeof value[key] === 'string')
        && numbers.every(key => value[key] === undefined || integer(value[key]))
        && booleans.every(key => value[key] === undefined || typeof value[key] === 'boolean');
}

function validWait(wait?: ChapterWait) {
    return wait === undefined || !!wait && ['flat', 'random', 'progressive'].includes(wait.mode)
        && integer(wait.min, 0, maxChapterWait) && integer(wait.max, wait.min, maxChapterWait);
}

// Validate the entire file before writing any bookmarks or changing the running queue.
function validate(data: Backup) {
    if (data?.version !== 1 || !Array.isArray(data.bookmarks) || !Array.isArray(data.history)
        || ![data.settings, data.policy, data.flags, data.series, data.sites].every(record)) throw new Error('Invalid library backup');
    const p = data.policy;
    if (!integer(p.parallel, 1, 8) || !integer(p.scans ?? p.parallel, 1, 8) || !integer(p.writes ?? defaults.writes, 1, 8)
        || !integer(p.kib, 0, 1000000) || !integer(p.reserve, 0, 10000000)
        || !integer(p.start, 0, 23) || !integer(p.end, 0, 23) || !integer(p.threshold, 1, 100)
        || !integer(p.recoveryHours, 1, 720) || !integer(p.retentionDays, 0, 3650)
        || !integer(p.unavailableAfter ?? 3, 1, 100) || !integer(p.reviewAfter ?? 5, 1, 100)
        || !validWait(p.chapterWait) || typeof p.paused !== 'boolean') throw new Error('Invalid download preference');
    for (const site of Object.values(data.sites)) {
        if (!fields(site, [], ['limitedUntil'], ['paused', 'manual', 'sequential'])
            || !validWait(site.chapterWait) || !validSchedule(site.update) || site.indicators !== undefined && !validRules(site.indicators)
            || !integer(site.cooldown ?? 0, 0, 365) || !integer(site.parallel ?? 1, 1, 8)) throw new Error('Invalid website preference');
        for (const health of [site.list, site.media]) {
            if (health !== undefined && !fields(health, ['reason', 'firstSeries'], ['until', 'since', 'success', 'failures', 'suspendedAt', 'recovered'], ['multiple'])) throw new Error('Invalid website history');
        }
    }
    for (const pref of Object.values(data.series)) {
        if (!fields(pref, ['alias', 'primary', 'language', 'ignored', 'latest', 'chapter'], ['checked', 'changed', 'page', 'readAt', 'listFailures', 'retryListAt'], ['monthly'])
            || !validSchedule(pref.update) || !integer(pref.days ?? 1, 1, 365) || !Number.isFinite(pref.offset ?? 0)
            || !['adaptive', 'weekly', 'monthly', 'completed', 'suspended', 'custom'].includes(pref.cadence ?? 'adaptive')) {
            throw new Error('Invalid series preference');
        }
    }
    for (const flags of Object.values(data.flags)) {
        if (!Array.isArray(flags) || flags.some(flag => typeof flag?.IdentifierHash !== 'string' || typeof flag.TitleHash !== 'string'
            || ![FlagType.Viewed, FlagType.Current].includes(flag.kind))) throw new Error('Invalid reading flags');
    }
    for (const row of data.history) {
        if (!integer(row?.time) || typeof row.result !== 'string' || !fields(row, ['site', 'series', 'chapter', 'detail', 'url'], [])) throw new Error('Invalid history');
    }
}

export class LibraryBackup {
    private io = new InteractiveFileContentProvider();
    constructor(private storage: StorageController, private bookmarks: BookmarkPlugin,
        private settings: SettingsManager, private policy: DownloadPolicy, private flags: ItemflagManager) {}

    public async Export() {
        const data: Backup = {
            version: 1, bookmarks: await this.storage.LoadPersistent(Store.Bookmarks), flags: {},
            settings: Object.fromEntries(portable.map(key => [key, this.settings.OpenScope().Get(key)?.Value])),
            policy: this.policy.settings, series: this.policy.series, sites: structuredClone(this.policy.sites),
            history: this.policy.history.map(({ time, site, series, chapter, result, url }) => ({ time, site, series, chapter, result, url }))
        };
        // Connector and filesystem errors may contain signed URLs or native paths.
        for (const site of Object.values(data.sites)) {
            if (site.list) delete site.list.reason;
            if (site.media) delete site.media.reason;
        }
        for (const bookmark of this.bookmarks.Entries.Value) {
            const flags = await this.storage.LoadPersistent<ItemFlag[]>(Store.Itemflags, bookmark.StorageKey) ?? [];
            data.flags[bookmark.StorageKey] = flags.map(portableFlag);
        }
        await this.io.SaveFile(new Blob([JSON.stringify(data)], { type: 'application/json' }), { suggestedName: 'HaruNeko-library.json' });
    }

    public async Restore() {
        const file = await this.io.LoadFile();
        const parsed: Backup | unknown[] = JSON.parse(await file.text());
        if (Array.isArray(parsed)) return this.bookmarks.Merge(parsed);
        validate(parsed);
        await this.bookmarks.Merge(parsed.bookmarks);
        for (const bookmark of this.bookmarks.Entries.Value) {
            const key = bookmark.StorageKey;
            const flags = parsed.flags[key];
            if (Array.isArray(flags)) {
                await this.storage.SavePersistent(flags.map(portableFlag), Store.Itemflags, key);
                await this.flags.LoadContainerFlags(bookmark);
            }
            if (parsed.series[key]) this.policy.series[key] = parsed.series[key];
        }
        for (const key of portable) {
            const setting = this.settings.OpenScope().Get(key);
            const value = parsed.settings[key];
            if (setting && typeof value === typeof setting.Value && (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number')) {
                setting.Deserialize(value);
            }
        }
        parsed.policy.scans ??= parsed.policy.parallel;
        for (const key of Object.keys(defaults)) this.policy.settings[key] = parsed.policy[key] ?? defaults[key];
        if (this.policy.storagePause) this.policy.settings.paused = true;
        Object.assign(this.policy.sites, parsed.sites);
        this.policy.ReplaceHistory(parsed.history);
        await this.policy.Save();
    }
}
