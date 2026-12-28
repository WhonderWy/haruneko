import { Observable } from './Observable';
import type { UpdateSchedule } from './UpdateSchedule';
import type { IndicatorRules } from './ChapterIndicators';
import { Store, type StorageController } from './StorageController';
import type { MediaChild, MediaContainer } from './providers/MediaPlugin';

export const Day = 86400000;
export type Series = MediaContainer<MediaChild>;
export function seriesKey(media: Series) {
    return `${media.Parent?.Identifier} :: ${media.Identifier}`;
}

export function chapterNumber(title: string) {
    const normalized = title.normalize('NFKC');
    const match = /第\s*(\d+(?:\.\d+)?)\s*(?:話|回)/u.exec(normalized)
        ?? /(?:\b(?:ch(?:apter)?\.?|episode|ep\.?)\s*|#|^\s*)(\d+(?:\.\d+)?)/i.exec(normalized);
    return match ? Number(match[1]) : undefined;
}

export function classify(error: unknown, saving = false) {
    // Wrappers include filenames and chapter names. Only interpret the
    // original operation's error, preserving explicit storage failures.
    let cause = error;
    let storage = false;
    const seen = new Set<unknown>();
    while (cause instanceof Error && !seen.has(cause)) {
        storage ||= cause.name === 'DownloadStorageError';
        if (cause.cause == null) break;
        seen.add(cause);
        cause = cause.cause;
    }
    const { status, name, message, code } = (cause ?? {}) as { status?: number; name?: string; message?: string; code?: string };
    const text = `${name} ${message ?? cause}`;
    if (name === 'AbortError') return 'cancelled';
    if (name === 'QuotaExceededError' || code === 'ENOSPC' || /^(?:quota exceeded|disk full|no space (?:left(?: on device)?|available)|ENOSPC)(?:$|[.:,])/i.test(message ?? '')) return 'disk';
    if (storage || name === 'DownloadStorageError' || name === 'NotAllowedError' || code === 'EACCES'
        || /^(?:NotAllowedError|permission denied|Settings_Global_MediaDirectory)(?:$|[.:,])/i.test(message ?? '')) return 'storage';
    if (saving) return 'export';
    if (/NotFoundError/i.test(text)) return 'storage';
    if (globalThis.navigator?.onLine === false || /ERR_INTERNET_DISCONNECTED/i.test(text)) return 'offline';
    if (status === 429 || /too many requests|\b429\b/i.test(text)) return 'rate limit';
    if (status === 402 || /paywall|purchase required|paid chapter/i.test(text)) return 'paid';
    if (status === 451 || /region (?:locked|restricted)|geo.?blocked/i.test(text)) return 'region restricted';
    if (/Plugin_Common_Chapter_UnavailableError|Fetch_CloudFlareChallenge|Fetch_VercelChallenge|Fetch_AWSWAFChallenge/.test(text)) return 'access unknown';
    if (status === 401 || status === 403 || /forbidden|login|sign in|unauthorized|\b40[13]\b/i.test(text)) return 'login required';
    if (status === 404 || /\b404\b/.test(text)) return 'unavailable';
    if (status >= 500 || /\b50\d\b/.test(text)) return 'server';
    if (/No pages found|Plugin_Common_Chapter_InvalidError|missing selector|SyntaxError|Cannot read properties of (?:null|undefined)/i.test(text)) return 'parser';
    if (/invalid image/i.test(text)) return 'invalid image';
    return 'connector';
}

export function retryTime(error: unknown, now = Date.now()) {
    const header = (error as { retryAfter?: string })?.retryAfter;
    const until = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    return until > now ? until : now + 60000;
}

export function inWindow(hour: number, start: number, end: number) {
    return start === end || (start < end ? hour >= start && hour < end : hour >= start || hour < end);
}

export function interval(daysInactive: number, monthly: boolean) {
    return daysInactive >= 365 ? 30 : daysInactive >= 90 ? 14 : monthly ? 5 : 1;
}

export type SeriesPolicy = {
    update?: UpdateSchedule;
    alias?: string; primary?: string; offset?: number; language?: string; ignored?: string;
    cadence?: 'adaptive' | 'weekly' | 'monthly' | 'completed' | 'suspended' | 'custom';
    days?: number; checked?: number; changed?: number; latest?: string; monthly?: boolean;
    chapter?: string; page?: number; readAt?: number;
    listFailures?: number; retryListAt?: number;
};
type Health = {
    failures?: number; reason?: string; success?: number; since?: number; until?: number;
    firstSeries?: string; multiple?: boolean; suspendedAt?: number; recovered?: number;
};
type Channel = 'list' | 'media';
export type ChapterWait = { mode: 'flat' | 'random' | 'progressive'; min: number; max: number };
export const defaultChapterWait: ChapterWait = { mode: 'random', min: 200, max: 500 };
export const maxChapterWait = 2147483647; // Maximum browser timeout in milliseconds.

export function chapterDelay({ mode, min, max } = defaultChapterWait, previous?: number) {
    if (mode === 'flat') return min;
    if (mode === 'random') return min + Math.floor(Math.random() * (max - min + 1));
    return previous === undefined ? min : Math.min(max, Math.max(min, 1, previous * 2));
}

export type WebsitePolicy = {
    chapterWait?: ChapterWait;
    update?: UpdateSchedule;
    indicators?: IndicatorRules;
    manual?: boolean; paused?: boolean; cooldown?: number; parallel?: number; sequential?: boolean;
    limitedUntil?: number; list?: Health; media?: Health;
};
export type HistoryItem = { time: number; site: string; series: string; chapter: string; result: string; detail?: string; url?: string };
export const defaults = {
    chapterWait: defaultChapterWait,
    parallel: 1, scans: 1, writes: 1, kib: 0, reserve: 0, start: 0, end: 0, threshold: 3, recoveryHours: 24,
    paused: false, retentionDays: 0, unavailableAfter: 3, reviewAfter: 5
};

export class DownloadPolicy {
    readonly deferred: Record<string, { mode: 'check' | 'all' | 'automatic'; at: number; title: string; site: string }> = Object.create(null);
    readonly Changed = new Observable(0);
    readonly Ready: Promise<void>;
    readonly settings = { ...defaults, chapterWait: { ...defaultChapterWait } };
    readonly sites: Record<string, WebsitePolicy> = Object.create(null);
    readonly series: Record<string, SeriesPolicy> = Object.create(null);
    history: HistoryItem[] = [];
    warning = '';
    // Local safety state must not be imported from another machine's backup.
    storagePause = '';
    private nextTransfer = 0;
    private readonly operations = new Map<string, number>();
    private writing = Promise.resolve();
    private pending?: Promise<void>;
    private historyDirty = false;
    private logTimer?: ReturnType<typeof setTimeout>;
    private deferredLogs?: PromiseWithResolvers<void>;

    constructor(private storage: StorageController) {
        this.Ready = this.Load();
    }

    ChapterWait(id: string) {
        return this.sites[id]?.chapterWait ?? this.settings.chapterWait;
    }

    private async Load() {
        const data = await this.storage.LoadPersistent?.<Pick<DownloadPolicy, 'settings' | 'sites' | 'series' | 'history' | 'storagePause' | 'deferred'>>(Store.Downloads, 'preferences');
        if (!data) return;
        Object.assign(this.settings, data.settings);
        const scans = data.settings?.scans ?? this.settings.parallel;
        this.settings.scans = Number.isInteger(scans) && scans >= 1 && scans <= 8 ? scans : defaults.scans;
        const { writes } = this.settings;
        if (!Number.isInteger(writes) || writes < 1 || writes > 8) this.settings.writes = defaults.writes;
        this.warning = this.storagePause = data.storagePause ?? '';
        if (this.storagePause) this.settings.paused = true;
        Object.assign(this.sites, data.sites);
        Object.assign(this.series, data.series);
        Object.assign(this.deferred, data.deferred);
        this.history = await this.storage.LoadPersistent<HistoryItem[]>(Store.Downloads, 'history') ?? data.history ?? [];
        this.historyDirty = !!data.history;
    }

    Save() {
        clearTimeout(this.logTimer);
        this.logTimer = undefined;
        const deferred = this.deferredLogs;
        this.deferredLogs = undefined;
        if (this.pending) {
            deferred?.resolve(this.pending);
            return this.pending;
        }
        this.Changed.Value++;
        this.pending = this.writing = this.writing.then(async () => {
            this.pending = undefined;
            const history = this.historyDirty;
            this.historyDirty = false;
            const preferences = this.storage.SavePersistent?.({
                settings: this.settings, series: this.series, sites: this.sites, storagePause: this.storagePause, deferred: this.deferred
            }, Store.Downloads, 'preferences');
            await Promise.all([preferences, history && this.storage.SavePersistent?.(this.history, Store.Downloads, 'history')]);
        }).catch(error => {
            this.historyDirty = true;
            this.warning = `Unable to save download preferences: ${error}`;
            this.Changed.Value++;
        });
        deferred?.resolve(this.writing);
        return this.writing;
    }

    ReplaceHistory(items: HistoryItem[]) {
        this.history = items.slice(0, 1000);
        this.historyDirty = true;
    }

    Flush() {
        return this.historyDirty ? this.Save() : this.writing;
    }

    Log(item: Omit<HistoryItem, 'time'>) {
        this.history.unshift({ ...item, time: Date.now() });
        if (this.history.length > 1000) this.history.pop();
        this.historyDirty = true;
        if (item.result.startsWith('skipped:')) {
            this.logTimer ??= setTimeout(() => void this.Save(), 250);
            return (this.deferredLogs ??= Promise.withResolvers<void>()).promise;
        }
        return this.Save();
    }

    Site(id: string) {
        return this.sites[id] ??= {};
    }

    Status(id: string, now = Date.now()) {
        const site = this.sites[id];
        if (site?.manual) return 'suspended';
        if (site?.limitedUntil > now) return 'rate limited';
        const channels = [site?.list, site?.media];
        if (channels.some(h => h?.until > now)) return 'suspended';
        if (channels.some(h => h?.until)) return 'testing';
        return channels.some(h => h?.failures) ? 'degraded' : 'healthy';
    }

    // A suspension only blocks its own channel: a chapter-list outage must
    // not stop media downloads, and a media outage must not stop list checks.
    // Manual suspension and rate limits still block the whole site.
    Blocked(id: string, channel?: Channel) {
        const site = this.sites[id];
        if (site?.manual || site?.limitedUntil > Date.now()) return true;
        if (channel) return !!site?.[channel]?.until && site[channel].until > Date.now();
        return [site?.list, site?.media].some(h => h?.until > Date.now());
    }

    CanStart(id: string, channel: Channel) {
        if (this.Blocked(id, channel)) return false;
        const site = this.Site(id);
        const down = (c: Channel) => !!site[c]?.until && site[c].until <= Date.now();
        if (!down('list') && !down('media')) return true;
        if (this.operations.get(id)) return false;
        // When both channels are recovering, probe the list first.
        return down('list') ? channel === 'list' : channel === 'media';
    }

    Begin(id: string) {
        this.operations.set(id, (this.operations.get(id) ?? 0) + 1);
        const testing = this.Status(id) === 'testing';
        return {
            testing,
            finish: () => {
                const remaining = this.operations.get(id) - 1;
                if (remaining) this.operations.set(id, remaining);
                else this.operations.delete(id);
            }
        };
    }

    Success(id: string, channel: Channel, probe = false) {
        const health = this.Site(id)[channel];
        // Work already in flight at suspension cannot clear the incident.
        if (health?.until && !probe) return;
        this.Site(id)[channel] = { success: Date.now(), recovered: health?.until ? health.since : health?.recovered };
        void this.Save();
    }

    Suspend(id: string, channel: Channel, series: string, reason: string) {
        const health = this.Site(id)[channel] ??= {};
        const now = Date.now();
        if (health.until > now) return;
        health.since ??= now;
        health.suspendedAt = now;
        health.until = now + this.settings.recoveryHours * 3600000;
        health.reason = reason;
        void this.Log({ site: id, series, chapter: '', result: `${channel} suspended`,
            detail: `${reason} · Next test ${new Date(health.until).toISOString()}` });
    }

    Failure(id: string, channel: Channel, error: unknown, series?: string) {
        const reason = classify(error);
        const site = this.Site(id);
        if (reason === 'rate limit') site.limitedUntil = Math.max(site.limitedUntil || 0, retryTime(error));
        if (reason === 'server' || reason === 'connector' || channel === 'list' && reason === 'parser') {
            const health = site[channel] ??= {};
            if (health.until > Date.now()) return;
            health.reason = String(error).slice(0, 250);
            health.failures = (health.failures ?? 0) + 1;
            health.since ??= Date.now();
            health.firstSeries ??= series;
            if (series && series !== health.firstSeries) health.multiple = true;
            if (health.until || health.failures >= this.settings.threshold && health.multiple) {
                this.Suspend(id, channel, series, health.reason);
            }
        }
        void this.Save();
    }

    async Throttle(bytes: number, signal: AbortSignal) {
        if (!this.settings.kib) return;
        this.nextTransfer = Math.max(this.nextTransfer, Date.now()) + bytes * 1000 / (1024 * this.settings.kib);
        const until = this.nextTransfer;
        while (Date.now() < until && !signal.aborted && this.settings.kib) {
            await new Promise(resolve => setTimeout(resolve, Math.min(500, until - Date.now())));
        }
    }
}
