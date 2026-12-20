import { Observable } from './Observable';
import { Store, type StorageController } from './StorageController';
import type { MediaChild, MediaContainer } from './providers/MediaPlugin';

export const Day = 86400000;
export type Series = MediaContainer<MediaChild>;
export function seriesKey(media: Series) {
    return `${media.Parent?.Identifier} :: ${media.Identifier}`;
}

export function chapterNumber(title: string) {
    const match = /(?:\b(?:ch(?:apter)?\.?|episode|ep\.?)\s*|#|^\s*)(\d+(?:\.\d+)?)/i.exec(title);
    return match ? Number(match[1]) : undefined;
}

export function classify(error: unknown, saving = false) {
    const { status, name, message } = (error ?? {}) as { status?: number; name?: string; message?: string };
    const text = `${name} ${message ?? error}`;
    if (name === 'AbortError') return 'cancelled';
    if (/quota|disk full|no space|ENOSPC/i.test(text)) return 'disk';
    if (saving || /NotAllowedError|permission denied|NotFoundError/i.test(text)) return 'storage';
    if (globalThis.navigator?.onLine === false || /ERR_INTERNET_DISCONNECTED/i.test(text)) return 'offline';
    if (status === 429 || /too many requests|\b429\b/i.test(text)) return 'rate limit';
    if (status === 401 || status === 403 || /forbidden|login|sign in|unauthorized|\b40[13]\b/i.test(text)) return 'login required';
    if (status === 404 || /\b404\b/.test(text)) return 'unavailable';
    if (status >= 500 || /\b50\d\b/.test(text)) return 'server';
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
    alias?: string; primary?: string; offset?: number; language?: string; ignored?: string;
    cadence?: 'adaptive' | 'weekly' | 'monthly' | 'completed' | 'suspended' | 'custom';
    days?: number; checked?: number; changed?: number; latest?: string; monthly?: boolean;
    chapter?: string; page?: number; readAt?: number;
};
type Health = { failures?: number; reason?: string; success?: number; since?: number; until?: number };
export type WebsitePolicy = {
    manual?: boolean; paused?: boolean; cooldown?: number; parallel?: number; sequential?: boolean;
    limitedUntil?: number; list?: Health; media?: Health;
};
export type HistoryItem = { time: number; site: string; series: string; chapter: string; result: string; detail?: string };
export const defaults = {
    parallel: 1, kib: 0, reserve: 0, start: 0, end: 0, threshold: 3, recoveryHours: 24,
    paused: false, retentionDays: 0
};

export class DownloadPolicy {
    readonly Changed = new Observable(0);
    readonly Ready: Promise<void>;
    readonly settings = { ...defaults };
    readonly sites: Record<string, WebsitePolicy> = Object.create(null);
    readonly series: Record<string, SeriesPolicy> = Object.create(null);
    history: HistoryItem[] = [];
    warning = '';
    private nextTransfer = 0;
    private writing = Promise.resolve();

    constructor(private storage: StorageController) {
        this.Ready = this.Load();
    }

    private async Load() {
        const data = await this.storage.LoadPersistent?.<Pick<DownloadPolicy, 'settings' | 'sites' | 'series' | 'history'>>(Store.Downloads, 'preferences');
        if (!data) return;
        Object.assign(this.settings, data.settings);
        Object.assign(this.sites, data.sites);
        Object.assign(this.series, data.series);
        this.history = data.history;
    }

    Save() {
        this.Changed.Value++;
        this.writing = this.writing.then(() => this.storage.SavePersistent?.({
            settings: this.settings, series: this.series, sites: this.sites, history: this.history
        }, Store.Downloads, 'preferences')).catch(error => {
            this.warning = `Unable to save download preferences: ${error}`;
            this.Changed.Value++;
        });
        return this.writing;
    }

    Log(item: Omit<HistoryItem, 'time'>) {
        this.history.unshift({ ...item, time: Date.now() });
        if (this.history.length > 1000) this.history.pop();
        return this.Save();
    }

    Site(id: string) {
        return this.sites[id] ??= {};
    }

    Title(media: Series) {
        const pref = this.series[seriesKey(media)];
        return this.series[pref?.primary]?.alias || pref?.alias || media.Title;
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

    Blocked(id: string) {
        return ['suspended', 'rate limited'].includes(this.Status(id));
    }

    Success(id: string, channel: 'list' | 'media') {
        this.Site(id)[channel] = { success: Date.now() };
        void this.Save();
    }

    Failure(id: string, channel: 'list' | 'media', error: unknown) {
        const reason = classify(error);
        const site = this.Site(id);
        if (reason === 'rate limit') site.limitedUntil = retryTime(error);
        if (reason === 'server' || reason === 'connector') {
            const health = site[channel] ??= {};
            health.reason = String(error).slice(0, 250);
            health.failures = (health.failures ?? 0) + 1;
            health.since ??= Date.now();
            if (health.failures >= this.settings.threshold) health.until = Date.now() + this.settings.recoveryHours * 3600000;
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
