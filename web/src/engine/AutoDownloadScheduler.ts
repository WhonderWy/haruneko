import type { DownloadManager, QueueResult } from './DownloadManager';
import type { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import { chapterNumber, classify, Day, interval, inWindow, type SeriesPolicy } from './DownloadPolicy';
import { Chapter } from './providers/MangaPlugin';
import type { Bookmark } from './providers/Bookmark';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import { FlagType, type ItemflagManager } from './ItemflagManager';
import type { Check, Numeric, SettingsManager } from './SettingsManager';
import { Key } from './SettingsGlobal';
import { SetInterval, ClearInterval } from './BackgroundTimers';
import { Observable } from './Observable';

type Mode = 'automatic' | 'check' | 'all' | 'verify';
type Report = QueueResult & {
    mode: Mode; total: number; checked: number; failed: number; skippedSeries: number;
    found: number; current: string; finished?: number; error?: string; cancelled?: boolean;
};

export function due(pref: SeriesPolicy, days: number, now = Date.now()) {
    if (pref.cadence === 'completed' || pref.cadence === 'suspended') return false;
    if (!pref.checked) return true;
    const period = pref.cadence === 'custom' ? pref.days || days
        : pref.cadence === 'monthly' ? 5 : pref.cadence === 'weekly' ? 1
            : interval((now - (pref.changed ?? pref.checked)) / Day, pref.monthly);
    return now >= pref.checked + period * Day;
}

export class AutoDownloadScheduler {
    private timer?: number;
    private running = false;
    private cancelled = false;
    readonly Report = new Observable<Report>(null);

    constructor(private manager: DownloadManager, private scanner: DownloadDirectoryScanner,
        private bookmarks: BookmarkPlugin, private settings: SettingsManager, private flags: ItemflagManager) {}

    public async Start() {
        if (this.running) return;
        this.running = true;
        const tick = () => {
            const settings = this.settings.OpenScope();
            const { start, end } = this.manager.Policy.settings;
            if (this.Busy || !settings.Get<Check>(Key.CheckNewContent).Value || navigator.onLine === false
                || !inWindow(new Date().getHours(), start, end)) return;
            void this.Run('automatic');
        };
        this.timer = await SetInterval(tick, 3600000);
        if (!this.running) {
            ClearInterval(this.timer);
            return;
        }
        tick();
    }

    public Stop() {
        if (this.timer !== undefined) ClearInterval(this.timer);
        if (this.Report.Value?.mode === 'automatic') this.Cancel();
        this.running = false;
    }

    public get IsRunning() { return this.running; }
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Legacy scheduler API.
    public get isRunning() { return this.IsRunning; }
    public get Busy() { return !!this.Report.Value && !this.Report.Value.finished; }
    public Cancel() { this.cancelled = true; }
    public CheckAndDownload() { return this.Run('all'); }
    public readonly checkAndDownload = this.CheckAndDownload;
    public readonly start = this.Start;
    public readonly stop = this.Stop;

    private Eligible(bookmark: Bookmark, mode: Mode, pref: SeriesPolicy) {
        const id = bookmark.Parent.Identifier;
        const policy = this.manager.Policy;
        if (bookmark.IsOrphaned || policy.Blocked(id) || pref.cadence === 'suspended') return false;
        if (mode === 'automatic' && pref.cadence === 'completed') return false;
        return mode !== 'automatic' || policy.Status(id) === 'testing'
            || due(pref, this.settings.OpenScope().Get<Numeric>(Key.DownloadScheduleInterval).Value);
    }

    public async Run(mode: Mode) {
        if (this.Busy) return;
        this.cancelled = false;
        const report: Report = { mode, total: 0, checked: 0, failed: 0, skippedSeries: 0, found: 0, current: '', accepted: 0, skipped: {} };
        this.Report.Value = report;
        const policy = this.manager.Policy;
        const automatic = mode === 'automatic';
        const check = mode === 'check' || automatic && !this.settings.OpenScope().Get<Check>(Key.DownloadScheduleEnabled).Value;
        const verify = mode === 'verify';
        try {
            if (!check && !automatic) await this.scanner.Directory.EnsureAccess();
            await Promise.all([this.manager.Ready, this.bookmarks.Ready]);
            const bookmarks = [...this.bookmarks.Entries.Value];
            report.total = bookmarks.length;
            const linked = new Set(bookmarks.map(b => policy.series[b.StorageKey]?.primary).filter(Boolean));
            bookmarks.sort((a, b) => Number(!!policy.series[a.StorageKey]?.primary) - Number(!!policy.series[b.StorageKey]?.primary));
            const claimed = new Set<string>();
            const paths = new Set<string>();
            let scanned = false;
            if (verify) {
                await this.scanner.Scan();
                scanned = true;
            }
            for (const bookmark of bookmarks) {
                if (this.cancelled) break;
                const site = bookmark.Parent.Identifier;
                const pref = policy.series[bookmark.StorageKey] ??= {};
                if (!this.Eligible(bookmark, mode, pref)) {
                    report.skippedSeries++;
                    continue;
                }
                if (!check && !scanned) {
                    await this.scanner.Scan();
                    scanned = true;
                }
                report.current = bookmark.Title;
                this.Report.Value = { ...report };
                try {
                    await bookmark.Update();
                } catch (error) {
                    policy.Failure(site, 'list', error);
                    report.failed++;
                    await policy.Log({ site, series: bookmark.Title, chapter: '', result: classify(error), detail: String(error) });
                    continue;
                }
                if (this.cancelled) break;
                policy.Success(site, 'list');
                try {
                    await this.flags.LoadContainerFlags(bookmark);
                    const entries = bookmark.Entries.Value.filter((item): item is Chapter => item instanceof Chapter);
                    const latest = entries[0]?.Identifier;
                    if (latest !== pref.latest) {
                        if (pref.changed) pref.monthly = Date.now() - pref.changed >= 20 * Day;
                        pref.latest = latest;
                        pref.changed = Date.now();
                    }
                    const unseen = new Set(automatic || check ? await bookmark.GetUnflaggedContent() : []);
                    if (check) {
                        report.found += unseen.size;
                        report.checked++;
                        pref.checked = Date.now();
                        continue;
                    }
                    if (verify) this.scanner.Gaps(entries);
                    const candidates: Chapter[] = [];
                    for (const chapter of entries.reverse()) {
                        if (this.cancelled) break;
                        const number = chapterNumber(chapter.Title);
                        const group = pref.primary || bookmark.StorageKey;
                        const alias = linked.has(group) && number !== undefined ? `${group}::${number + (pref.offset || 0)}` : '';
                        const path = this.scanner.Path(chapter).join('/');
                        const state = await this.scanner.Inspect(chapter, verify);
                        if (state === 'stored' || state === 'moved' || state === 'removed') {
                            if (alias) claimed.add(alias);
                            report.skipped.stored = (report.skipped.stored ?? 0) + 1;
                            continue;
                        }
                        if (verify || automatic && !unseen.has(chapter)) continue;
                        if (paths.has(path) || alias && claimed.has(alias)) {
                            report.skipped.duplicate = (report.skipped.duplicate ?? 0) + 1;
                            continue;
                        }
                        paths.add(path);
                        if (alias) claimed.add(alias);
                        candidates.push(chapter);
                    }
                    if (!this.cancelled && candidates.length) {
                        report.found += candidates.length;
                        const result = await this.manager.EnqueueWithOptions(candidates);
                        report.accepted += result.accepted;
                        for (const [reason, count] of Object.entries(result.skipped)) report.skipped[reason] = (report.skipped[reason] ?? 0) + count;
                    }
                    if (!this.cancelled) {
                        report.checked++;
                        if (!verify) pref.checked = Date.now();
                    }
                } catch (error) {
                    report.failed++;
                    await policy.Log({ site, series: bookmark.Title, chapter: '', result: 'local error', detail: String(error) });
                }
            }
        } catch (error) {
            report.error = String(error);
        } finally {
            report.cancelled = this.cancelled;
            report.finished = Date.now();
            report.current = '';
            this.Report.Value = { ...report };
            await policy.Save();
        }
        return report;
    }

    public async RemoveRead() {
        let removed = 0;
        for (const chapter of this.scanner.expired) {
            if (await this.flags.GetItemFlagType(chapter) === FlagType.Viewed && await this.scanner.RemoveRead(chapter)) removed++;
        }
        return removed;
    }
}
