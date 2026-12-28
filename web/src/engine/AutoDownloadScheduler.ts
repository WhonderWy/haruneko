import { downloadKey, type DownloadManager, type QueueResult } from './DownloadManager';
import type { DownloadScheduleEntry } from './DownloadScheduler';
import { isRestricted, reviewFailure } from './DownloadRecovery';
import { chapterDisplay, chapterPageUrl, pageUrl } from './ChapterIndicators';
import type { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import { chapterNumber, classify, Day, interval, inWindow, type SeriesPolicy } from './DownloadPolicy';
import { Chapter, MangaPlugin } from './providers/MangaPlugin';
import type { Bookmark } from './providers/Bookmark';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import type { ItemflagManager } from './ItemflagManager';
import type { Check, Numeric, SettingsManager } from './SettingsManager';
import { Key } from './SettingsGlobal';
import { SetInterval, ClearInterval, SetTimeout, ClearTimeout } from './BackgroundTimers';
import { defaultSchedule, updateTime } from './UpdateSchedule';
import { Observable } from './Observable';

type Mode = 'automatic' | 'check' | 'all' | 'verify' | 'recovered';
type ScanRow = {
    site: string; website: string; series: string; stage: string;
    total: number; inspected: number; found: number; queued: number;
};
type Report = QueueResult & {
    active: ScanRow[];
    mode: Mode; total: number; checked: number; failed: number; skippedSeries: number;
    found: number; current: string; finished?: number; error?: string; cancelled?: boolean;
    details: { site: string; series: string; chapter?: string; reason: string; text?: string; indicator?: string; url?: string; inferred?: string }[];
};

export function nextCheck(pref: SeriesPolicy, days: number, now = Date.now()) {
    if (pref.cadence === 'completed' || pref.cadence === 'suspended') return Infinity;
    if (pref.retryListAt) return pref.retryListAt;
    if (!pref.checked) return 0;
    const period = pref.cadence === 'custom' ? pref.days || days
        : pref.cadence === 'monthly' ? 5 : pref.cadence === 'weekly' ? 1
            : interval((now - (pref.changed ?? pref.checked)) / Day, pref.monthly);
    return pref.checked + period * Day;
}

export function due(pref: SeriesPolicy, days: number, now = Date.now()) {
    return now >= nextCheck(pref, days, now);
}

export function deferList(pref: SeriesPolicy) {
    const hours = [1, 6, 24, 72, 168];
    pref.listFailures = (pref.listFailures || 0) + 1;
    pref.retryListAt = Date.now() + hours[Math.min(pref.listFailures, hours.length) - 1] * 3600000;
}

type ScanContext = {
    report: Report;
    failures: Map<string, DownloadScheduleEntry[]>;
    linked: Set<string>;
    claimed: Set<string>;
    paths: Set<string>;
    testing: Set<string>;
    scan?: Promise<void>;
    admissions: Map<Bookmark, () => Promise<void>>;
    requested?: Set<string>;
    retry: Set<string>;
    mode: Mode;
    automatic: boolean;
    check: boolean;
    verify: boolean;
    recovered: boolean;
};

export class AutoDownloadScheduler {
    private timer?: number;
    private wakeTimer?: Promise<number>;
    private readonly retryAfter = new Map<string, number>();
    private running = false;
    private cancelled = false;
    readonly Report = new Observable<Report>(null);
    public LastAll?: Report;

    constructor(private manager: DownloadManager, private scanner: DownloadDirectoryScanner,
        private bookmarks: BookmarkPlugin, private settings: SettingsManager, private flags: ItemflagManager) {}

    private readonly Tick = () => {
        if (!this.running || this.Busy || navigator.onLine === false) return;
        const { start, end } = this.manager.Policy.settings;
        if (!this.settings.OpenScope().Get<Check>(Key.CheckNewContent).Value || !inWindow(new Date().getHours(), start, end)) return;
        void this.Run('automatic');
    };

    private readonly Resume = () => {
        if (!document.hidden) this.Tick();
    };

    public async Start() {
        if (this.running) return;
        this.running = true;
        this.timer = await SetInterval(this.Tick, 3600000);
        if (!this.running) {
            ClearInterval(this.timer);
            return;
        }
        window.addEventListener('online', this.Tick);
        document.addEventListener('visibilitychange', this.Resume);
        document.addEventListener('resume', this.Tick);
        this.Tick();
    }

    public Stop() {
        window.removeEventListener('online', this.Tick);
        document.removeEventListener('visibilitychange', this.Resume);
        document.removeEventListener('resume', this.Tick);
        if (this.timer !== undefined) ClearInterval(this.timer);
        if (this.Report.Value?.mode === 'automatic') this.Cancel();
        this.running = false;
    }

    public get IsRunning() { return this.running; }
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Legacy scheduler API.
    public get isRunning() { return this.IsRunning; }
    public get Busy() { return !!this.Report.Value && !this.Report.Value.finished; }
    private readonly reserved = new Set<string>();
    private readonly scanning = new Map<string, Bookmark>();
    private dispatch?: () => void;
    private readonly Backends = () => {
        const keys = new Set<unknown>();
        for (const item of this.scanning.values()) {
            if (item.Parent instanceof MangaPlugin) for (const key of item.Parent.BackendKeys) keys.add(key);
        }
        return keys;
    };

    public Cancel() {
        this.cancelled = true;
        // An in-flight update must still finish before its website can download.
        for (const site of this.reserved) if (!this.scanning.has(site)) this.reserved.delete(site);
        this.manager.Process();
    }
    public CheckAndDownload() { return this.Run('all'); }

    public RestoreDeferred() {
        window.addEventListener('online', this.Wake);
        document.addEventListener('resume', this.Wake);
        this.Wake();
    }

    private Arm(delay = 0) {
        void this.wakeTimer?.then(ClearTimeout);
        this.wakeTimer = undefined;
        const requests = Object.entries(this.manager.Policy.deferred);
        if (!requests.length) return;
        const now = Date.now();
        const next = requests.reduce((min, [key, request]) => {
            const at = Math.max(request.at, this.retryAfter.get(key) ?? 0);
            return Math.min(min, at > now ? at - now : delay);
        }, Infinity);
        this.wakeTimer = SetTimeout(this.Wake, next);
    }

    private readonly Wake = () => {
        if (this.Busy) return; // Run re-arms the timer on completion.
        const policy = this.manager.Policy;
        const { start, end } = policy.settings;
        const now = Date.now();
        const ready = Object.entries(policy.deferred).filter(([key, request]) =>
            request.at <= now && (this.retryAfter.get(key) ?? 0) <= now && navigator.onLine !== false && !policy.Blocked(request.site)
            && policy.series[key]?.cadence !== 'suspended'
            && (request.mode !== 'automatic' || this.running && inWindow(new Date(now).getHours(), start, end)));
        if (!ready.length) return this.Arm(60000);
        const mode = ready[0][1].mode;
        void this.Run(mode, new Set(ready.filter(([, request]) => request.mode === mode).map(([key]) => key)));
    };

    public RunNow(key: string) {
        const request = this.manager.Policy.deferred[key];
        if (request && !this.manager.Policy.Blocked(request.site) && this.manager.Policy.series[key]?.cadence !== 'suspended') {
            return this.Run(request.mode, new Set([key]));
        }
    }

    public CancelDeferred(key: string) {
        delete this.manager.Policy.deferred[key];
        this.retryAfter.delete(key);
        this.Arm();
        return this.manager.Policy.Save();
    }

    public Reschedule() {
        const policy = this.manager.Policy;
        const now = Date.now();
        for (const [key, request] of Object.entries(policy.deferred)) {
            if (request.at > now) {
                request.at = updateTime(policy.series[key]?.update ?? policy.sites[request.site]?.update ?? defaultSchedule, now) ?? now;
            }
        }
        this.Arm();
        void policy.Save();
    }
    public readonly checkAndDownload = this.CheckAndDownload;
    public readonly start = this.Start;
    public readonly stop = this.Stop;

    public NextCheck(bookmark: Bookmark) {
        const policy = this.manager.Policy;
        const pref = policy.series[bookmark.StorageKey] ?? {};
        const site = policy.sites[bookmark.Parent.Identifier];
        if (bookmark.IsOrphaned) return 'Website missing';
        if (pref.cadence === 'suspended' || site?.manual) return 'Suspended';
        const request = policy.deferred[bookmark.StorageKey];
        if (request) return `Scheduled · ${new Date(request.at).toLocaleString()}`;
        if (pref.cadence === 'completed') return 'Completed · manual checks only';
        if (!this.running) return 'Automatic checks disabled';
        const next = Math.max(site?.limitedUntil || 0, site?.list?.until || 0, site?.media?.until || 0,
            nextCheck(pref, this.settings.OpenScope().Get<Numeric>(Key.DownloadScheduleInterval).Value));
        return next <= Date.now() ? 'Due at next allowed check' : new Date(next).toLocaleString();
    }

    public async Run(mode: Mode, requested?: Set<string>) {
        if (this.Busy) return;
        this.cancelled = false;
        const report: Report = { mode, total: 0, checked: 0, failed: 0, skippedSeries: 0, found: 0, current: '', accepted: 0, skipped: {}, details: [], active: [] };
        for (const bookmark of this.bookmarks.Entries.Value) {
            if (requested && !requested.has(bookmark.StorageKey)) continue;
            this.reserved.add(bookmark.Parent.Identifier);
            if (this.reserved.size >= this.manager.Policy.settings.scans) break;
        }
        const ready = this.manager.BeginScan(this.reserved, mode === 'all' && !requested, () => this.dispatch?.(), this.Backends);
        report.current = this.reserved.size && [...this.reserved].every(site => this.manager.HasActive(site))
            ? 'Waiting for active downloads to finish' : 'Preparing scan';
        this.Report.Value = { ...report };
        const policy = this.manager.Policy;
        const automatic = mode === 'automatic';
        const verify = mode === 'verify';
        const recovered = mode === 'recovered';
        try {
            const check = mode === 'check' || automatic && !this.settings.OpenScope().Get<Check>(Key.DownloadScheduleEnabled).Value;
            await Promise.all([ready, this.bookmarks.Ready]);
            if (this.cancelled) return report;
            const failures = Map.groupBy(this.manager.Failures, entry => `${entry.failure.site} :: ${entry.failure.series}`);
            const now = Date.now();
            const bookmarks = this.bookmarks.Entries.Value.filter(b => {
                const key = b.StorageKey;
                if (requested) return requested.has(key) && policy.deferred[key]?.mode === mode;
                if (recovered) return failures.get(key)?.some(entry => this.manager.Recovered(entry.key));
                if (mode === 'verify') return true;
                const site = b.Parent.Identifier;
                const pref = policy.series[key] ?? {};
                if (b.IsOrphaned || policy.Blocked(site) || pref.cadence === 'suspended'
                    || automatic && !due(pref, this.settings.OpenScope().Get<Numeric>(Key.DownloadScheduleInterval).Value, now)) return true;
                const pending = policy.deferred[key];
                const at = pending?.at ?? updateTime(pref.update ?? policy.sites[site]?.update ?? defaultSchedule, now);
                if (!at) return true;
                if (!pending || mode === 'all' || pending.mode === 'automatic' && mode === 'check') {
                    policy.deferred[key] = { mode, at, site, title: b.Title };
                }
                report.details.push({ site, series: b.Title, reason: `Scheduled · ${new Date(at).toLocaleString()}` });
                return false;
            });
            if (Object.keys(policy.deferred).length) await policy.Save();
            report.total = bookmarks.length;
            const linked = new Set(bookmarks.map(b => policy.series[b.StorageKey]?.primary).filter(Boolean));
            // Prefer an affected chapter or a new parser. If no test was possible
            // (e.g. only local copies), try another series on the next pass.
            const priority = (bookmark: Bookmark) => {
                const key = bookmark.StorageKey;
                if (policy.Status(bookmark.Parent.Identifier) !== 'testing') return Number(!!policy.series[key]?.primary);
                const revision = bookmark.Parent instanceof MangaPlugin && bookmark.Parent.ParserRevision;
                if (revision && failures.get(key)?.some(({ failure }) => revision !== (failure.reviewed ?? failure.revision))) return -3;
                if (failures.get(key)?.some(entry => this.manager.ProbeCandidate(entry.key))) return -2;
                return -1;
            };
            bookmarks.sort((a, b) => priority(a) - priority(b) || (priority(a) < 0
                ? (policy.series[a.StorageKey]?.checked || 0) - (policy.series[b.StorageKey]?.checked || 0) : 0));
            const ctx: ScanContext = {
                report, failures, linked, claimed: new Set(), paths: new Set(), testing: new Set(),
                admissions: new Map(), requested, retry: new Set(), mode, automatic, check, verify, recovered
            };
            if (bookmarks.length && !check && !automatic) await this.scanner.Directory.EnsureAccess();
            if (this.cancelled) return report;
            if (verify) await (ctx.scan = this.scanner.Scan());
            await this.RunPool(bookmarks, ctx);
            if (requested) for (const key of requested) {
                if (!ctx.retry.has(key)) delete policy.deferred[key];
            }
        } catch (error) {
            report.error = String(error);
            await policy.Log({ site: '', series: '', chapter: '', result: 'scan error', detail: report.error });
        } finally {
            report.cancelled = this.cancelled;
            report.finished = Date.now();
            report.current = '';
            if (mode === 'all') this.LastAll = report;
            this.reserved.clear();
            this.dispatch = undefined;
            this.manager.EndScan();
            this.Report.Value = { ...report };
            if (requested) for (const key of requested) {
                if (policy.deferred[key]) this.retryAfter.set(key, Date.now() + 60000);
                else this.retryAfter.delete(key);
            }
            await policy.Save();
            this.Arm();
        }
        return report;
    }

    private async ProcessBookmark(bookmark: Bookmark, ctx: ScanContext, row: ScanRow): Promise<void> {
        const { report, failures, linked, claimed, paths, testing, mode, automatic, check, verify, recovered } = ctx;
        const policy = this.manager.Policy;
        if (this.cancelled || ctx.requested && !policy.deferred[bookmark.StorageKey]) return;
        const site = bookmark.Parent.Identifier;
        const pref = policy.series[bookmark.StorageKey] ??= {};
        const records = failures.get(bookmark.StorageKey) ?? [];
        const revision = bookmark.Parent instanceof MangaPlugin ? bookmark.Parent.ParserRevision : undefined;
        const changed = revision && records.some(({ failure }) => revision !== (failure.reviewed ?? failure.revision));
        const probe = policy.Status(site) === 'testing';
        const mediaProbe = probe && !policy.sites[site].list?.until;
        const loggedSkips = new Set<string>();
        const logSkip = (reason: string, chapter: Chapter) => {
            if (!['paid', 'login required', 'region restricted', 'unreleased', 'removed', 'restricted', 'stored', 'moved'].includes(reason)) return;
            const key = `${downloadKey(chapter)}::${reason}`;
            if (loggedSkips.has(key)) return;
            loggedSkips.add(key);
            const inferred = this.manager.Inferred(chapter);
            const display = chapterDisplay(chapter, policy.sites[site]?.indicators);
            void policy.Log({ site, series: bookmark.Title, chapter: chapter.Title, result: `skipped: ${reason}`,
                detail: inferred ? `Inferred from ${inferred.source} · ${display.text}` : display.match ? `${display.match.label} · ${display.text}` : display.text,
                url: chapterPageUrl(chapter) });
        };
        const detail = (reason: string, chapter?: Chapter | string) => {
            const row = { site, series: bookmark.Title, reason };
            if (chapter instanceof Chapter) {
                const display = chapterDisplay(chapter, policy.sites[site]?.indicators);
                const inferred = this.manager.Inferred(chapter);
                report.details.push({ ...row, chapter: chapter.Title,
                    text: display.text !== chapter.Title ? display.text : undefined,
                    indicator: display.match?.label ?? (isRestricted(chapter.Access) ? display.badge : undefined),
                    url: chapterPageUrl(chapter), inferred: inferred ? `same row as ${inferred.source}` : undefined });
            } else report.details.push({ ...row, chapter });
        };
        const skip = (reason: string, chapter: Chapter | string) => {
            detail(reason, chapter);
            report.skipped[reason] = (report.skipped[reason] || 0) + 1;
            if (chapter instanceof Chapter) logSkip(reason, chapter);
        };
        const reason = bookmark.IsOrphaned ? 'website missing'
            : policy.Blocked(site) ? policy.Status(site)
                : pref.cadence === 'suspended' ? 'series suspended'
                    : automatic && pref.cadence === 'completed' ? 'completed'
                        : automatic && pref.retryListAt > Date.now() ? 'chapter list cooldown'
                            : automatic && !changed && (!probe || mediaProbe && pref.checked >= policy.sites[site].media.until)
                                && !due(pref, this.settings.OpenScope().Get<Numeric>(Key.DownloadScheduleInterval).Value) ? 'not due'
                                : probe && (testing.has(site) || mediaProbe && (check || verify)) ? 'awaiting recovery test' : '';
        if (reason) {
            detail(reason);
            report.skippedSeries++;
            return;
        }
        if (!check) {
            try { await (ctx.scan ??= this.scanner.Scan()); }
            catch (error) {
                ctx.retry.add(bookmark.StorageKey);
                throw error;
            }
        }
        if (this.cancelled || ctx.requested && !policy.deferred[bookmark.StorageKey]) return;
        report.current = bookmark.Title;
        row.stage = 'Fetching chapters';
        this.Report.Value = { ...report };
        if (!policy.CanStart(site, mediaProbe ? 'media' : 'list')) {
            detail('awaiting website recovery');
            report.skippedSeries++;
            return;
        }
        if (probe) testing.add(site);
        const operation = policy.Begin(site);
        try {
            await bookmark.Update();
        } catch (error) {
            const category = classify(error);
            if (!['offline', 'cancelled', 'disk', 'storage', 'rate limit'].includes(category)) deferList(pref);
            policy.Failure(site, 'list', error, bookmark.StorageKey);
            detail(`chapter list: ${category}`);
            report.failed++;
            let listUrl: string | undefined;
            try { if (bookmark.Parent instanceof MangaPlugin) listUrl = pageUrl(bookmark.Parent.URI, bookmark.Identifier); } catch { /* no usable base URL */ }
            await policy.Log({ site, series: bookmark.Title, chapter: '', result: classify(error), detail: String(error), url: listUrl });
            return;
        } finally { operation.finish(); }
        if (this.cancelled) return;
        policy.Success(site, 'list', probe && !mediaProbe);
        delete pref.listFailures;
        delete pref.retryListAt;
        try {
            row.stage = 'Checking chapters';
            this.Report.Value = { ...report };
            await this.flags.LoadContainerFlags(bookmark);
            const entries = bookmark.Entries.Value.filter((item): item is Chapter => item instanceof Chapter);
            row.total = entries.length;
            await this.manager.RefreshChapters(entries);
            this.manager.LearnFromEntries(entries);
            const byId = new Map(entries.map(chapter => [chapter.Identifier, chapter]));
            for (const { key, failure } of records) {
                const chapter = byId.get(failure.id);
                const explicit = chapter?.Parent.ChapterAccess.get(failure.id) ?? bookmark.ChapterAccess?.get(failure.id);
                if (!chapter && explicit === undefined) continue;
                const access = explicit ?? chapter?.Access ?? 'unknown';
                // Text filters are reversible. Keep their evidence separate
                // from parser holds, retry dates and attempt counters.
                const updated = chapter && (failure.explicit !== (explicit !== undefined)
                    || JSON.stringify(failure.row) !== JSON.stringify(chapter.Row));
                if (updated) {
                    failure.row = chapter.Row;
                    failure.explicit = explicit !== undefined;
                }
                if (reviewFailure(failure, revision, access, explicit !== undefined) || updated) {
                    await this.manager.SaveReview(key);
                }
            }
            for (const [id, access] of bookmark.ChapterAccess ?? []) {
                if (!byId.has(id) && isRestricted(access)) skip(access, records.find(r => r.failure.id === id)?.failure.chapter ?? id);
            }
            const latest = entries[0]?.Identifier;
            if (latest !== pref.latest) {
                if (pref.changed) pref.monthly = Date.now() - pref.changed >= 20 * Day;
                pref.latest = latest;
                pref.changed = Date.now();
            }
            const unseen = new Set(automatic || check ? await bookmark.GetUnflaggedContent() : []);
            if (!entries.length && !bookmark.ChapterAccess?.size) detail('empty chapter list');
            if (check) {
                const root = mode === 'check' && this.scanner.Directory?.Value;
                const inspect = root && await root.queryPermission({ mode: 'read' }) === 'granted';
                for (const chapter of entries) {
                    if (this.cancelled) return;
                    row.inspected++;
                    const restriction = this.manager.Restriction(chapter);
                    if (restriction) {
                        skip(restriction, chapter);
                        continue;
                    }
                    const state = inspect ? (await this.scanner.Check(chapter)).state : undefined;
                    if (inspect ? state === 'missing' || state === 'incomplete' : unseen.has(chapter)) {
                        report.found++;
                        row.found++;
                    }
                }
                report.checked++;
                pref.checked = Date.now();
                return;
            }
            if (verify) this.scanner.Gaps(entries);
            const candidates: Chapter[] = [];
            const reservations = new Map<Chapter, { path: string; alias: string }>();
            for (const [index, chapter] of entries.entries()) {
                if (this.cancelled) break;
                row.inspected = index;
                if (index % 20 === 0) this.Report.Value = { ...report };
                const key = downloadKey(chapter);
                if (recovered && (!this.manager.Recovered(key) || chapter.Access !== 'viewable')) continue;
                const restriction = this.manager.Restriction(chapter);
                if (restriction && !verify) {
                    skip(restriction, chapter);
                    continue;
                }
                const number = chapterNumber(chapter.Title);
                const group = pref.primary || bookmark.StorageKey;
                const alias = linked.has(group) && number !== undefined ? `${group}::${number + (pref.offset || 0)}` : '';
                const path = this.scanner.Path(chapter).join('/');
                const state = await this.scanner.Inspect(chapter, verify, !restriction);
                if (state === 'stored' || state === 'moved' || state === 'removed' || state === 'unverified' || state === 'conflict') {
                    if (alias) claimed.add(alias);
                    skip(state === 'removed' ? 'removed by retention' : state, chapter);
                    continue;
                }
                if (verify) continue;
                if (automatic && !unseen.has(chapter)) {
                    skip('viewed or reading', chapter);
                    continue;
                }
                reservations.set(chapter, { path, alias });
                candidates.push(chapter);
                row.found++;
            }
            if (this.cancelled) return;
            row.inspected = entries.length;
            row.stage = candidates.length ? 'Queuing chapters' : 'Checked';
            this.Report.Value = { ...report };
            report.found += candidates.length;
            if (candidates.length) ctx.admissions.set(bookmark, async () => {
                try {
                    const result = await this.manager.EnqueueWithOptions(candidates, {
                        inspected: true,
                        probeKey: mediaProbe ? candidates.map(downloadKey).find(key => this.manager.ProbeCandidate(key)) : undefined,
                        recovered, entries, pincer: automatic || mode === 'all',
                        claim: chapter => {
                            const { path, alias } = reservations.get(chapter);
                            if (paths.has(path) || alias && claimed.has(alias)) return false;
                            paths.add(path);
                            if (alias) claimed.add(alias);
                            return true;
                        },
                        onSkip: (item, reason) => {
                            detail(reason, item instanceof Chapter ? item : item.Title);
                            if (item instanceof Chapter) logSkip(reason, item);
                        }
                    });
                    if (!recovered) pref.checked = Date.now();
                    report.accepted += result.accepted;
                    row.queued = result.accepted;
                    for (const [reason, count] of Object.entries(result.skipped)) report.skipped[reason] = (report.skipped[reason] ?? 0) + count;
                } catch (error) {
                    report.checked--;
                    report.failed++;
                    detail(`queue error: ${error}`);
                    await policy.Log({ site, series: bookmark.Title, chapter: '', result: 'queue error', detail: String(error) });
                }
            });
            report.checked++;
            if (!candidates.length && !verify && !recovered) pref.checked = Date.now();
        } catch (error) {
            ctx.retry.add(bookmark.StorageKey);
            detail('local error');
            report.failed++;
            await policy.Log({ site, series: bookmark.Title, chapter: '', result: 'local error', detail: String(error) });
        }

    }

    private async RunPool(items: Bookmark[], ctx: ScanContext) {
        const pending = items.slice();
        // Resolve stored copies and reservations together per linked group.
        // Unrelated sites can start downloading as soon as their scan finishes.
        const sources = new Map<Bookmark, Bookmark[]>();
        for (const group of Map.groupBy(items, item => this.manager.Policy.series[item.StorageKey]?.primary || item.StorageKey).values()) {
            group.sort((a, b) => Number(!!this.manager.Policy.series[a.StorageKey]?.primary) - Number(!!this.manager.Policy.series[b.StorageKey]?.primary));
            for (const item of group) sources.set(item, group);
        }
        const finished = new Set<Bookmark>();
        const admit = async (item: Bookmark) => {
            finished.add(item);
            const group = sources.get(item);
            if (!group.every(source => finished.has(source))) return;
            for (const source of group) {
                if (this.cancelled) break;
                if (ctx.requested && !this.manager.Policy.deferred[source.StorageKey]) continue;
                await ctx.admissions.get(source)?.();
                ctx.admissions.delete(source);
            }
        };
        const { report } = ctx;
        const done = Promise.withResolvers<void>();
        const run = async (item: Bookmark, row: ScanRow) => {
            try {
                await this.ProcessBookmark(item, ctx, row);
            } catch (error) {
                report.failed++;
                report.details.push({ site: row.site, series: item.Title, reason: String(error) });
            }
            try {
                await admit(item);
            } finally {
                this.scanning.delete(row.site);
                report.active = report.active.filter(active => active !== row);
                report.current = report.active[0]?.series ?? '';
                this.manager.Process();
                this.Report.Value = { ...report };
            }
        };
        // Process calls this synchronously before starting downloads. Reserve
        // only actual scan slots, including slots waiting for a site to drain.
        let initial = true;
        this.dispatch = () => {
            this.reserved.clear();
            for (const site of this.scanning.keys()) this.reserved.add(site);
            const limit = this.manager.Policy.settings.scans;
            // On Download ALL, keep eligible download sites free
            // when other bookmarks can fill the initial scan slots.
            const queued = initial ? this.manager.QueuedSites() : undefined;
            initial = false;
            while (!this.cancelled && pending.length && this.scanning.size < limit) {
                const busy = this.Backends();
                for (const key of this.manager.ActiveBackends()) busy.add(key);
                let index = -1;
                let best = Infinity;
                for (const [i, item] of pending.entries()) {
                    const site = item.Parent.Identifier;
                    if (this.scanning.has(site) || this.manager.HasActive(site)) continue;
                    const shared = item.Parent instanceof MangaPlugin && item.Parent.BackendKeys.some(key => busy.has(key));
                    const cost = (queued?.has(site) ? 2 : 0) + Number(shared);
                    if (cost < best) {
                        index = i;
                        best = cost;
                        if (!cost) break;
                    }
                }
                if (index < 0) {
                    for (const item of pending) {
                        this.reserved.add(item.Parent.Identifier);
                        if (this.reserved.size >= limit) break;
                    }
                    if (!this.scanning.size) report.current = 'Waiting for active downloads to finish';
                    break;
                }
                const [item] = pending.splice(index, 1);
                const site = item.Parent.Identifier;
                const row: ScanRow = { site, website: item.Parent.Title, series: item.Title, stage: 'Preparing scan',
                    total: 0, inspected: 0, found: 0, queued: 0 };
                this.reserved.add(site);
                this.scanning.set(site, item);
                report.active = [...report.active, row];
                this.Report.Value = { ...report };
                void run(item, row);
            }
            if (!this.scanning.size && (this.cancelled || !pending.length)) done.resolve();
        };
        this.manager.Process();
        await done.promise;
    }

    public async RemoveRead() {
        let removed = 0;
        for (const chapter of this.scanner.expired) {
            if (await this.flags.IsConfirmedViewed(chapter) && await this.scanner.RemoveRead(chapter)) removed++;
        }
        return removed;
    }
}
