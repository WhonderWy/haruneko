import { DownloadTask, Status } from './DownloadTask';
import { chapterPageUrl, indicator, rowSignature, type ChapterRow, matchRow } from './ChapterIndicators';
import { DownloadPages } from './DownloadPages';
import { FilesystemLog } from './exporters/FilesystemLog';
import { chapterDelay, classify, Day, defaultChapterWait, DownloadPolicy, inWindow, seriesKey, type ChapterWait } from './DownloadPolicy';
import { assess, failureRecord, isRestricted, recordOutcome, type Assessment, type Failure } from './DownloadRecovery';
import { ObservableArray, type IObservable } from './Observable';
import { Chapter, type ChapterAccess, MangaPlugin } from './providers/MangaPlugin';
import type { StoreableMediaContainer, MediaItem } from './providers/MediaPlugin';
import { Store, type StorageController } from './StorageController';
import { Key } from './SettingsGlobal';
import type { Numeric, SettingsManager } from './SettingsManager';
import { SetTimeout } from './BackgroundTimers';
import type { DownloadScheduler } from './DownloadScheduler';
import type { DownloadDirectoryScanner } from './DownloadDirectoryScanner';
import type { ProxyManager } from './ProxyManager';
import type { PluginController } from './PluginController';

type Media = StoreableMediaContainer<MediaItem>;
type DownloadCheck = { reason?: string; approved?: FileSystemHandle };
type SavedTask = {
    site: string; series: string; title: string; id: string; chapter: string;
    paused: boolean; manual: boolean; error?: string;
    assessment?: Assessment; recovery?: boolean; access?: ChapterAccess; revision?: string;
    row?: ChapterRow;
};
export type QueueResult = { accepted: number; skipped: Record<string, number> };

export function downloadKey(media: Media) {
    return `${media.Parent?.Parent?.Identifier}::${media.Parent?.Identifier}::${media.Identifier}`;
}

// Plugins supply newest first. Alternate the oldest and newest remaining
// eligible chapters, keeping the original list intact for recovery assessment.
export function pincerOrder<T>(items: readonly T[]): T[] {
    const ordered: T[] = [];
    for (let first = 0, last = items.length - 1; first <= last; first++, last--) {
        ordered.push(items[last]);
        if (first !== last) ordered.push(items[first]);
    }
    return ordered;
}

export class DownloadManager {
    public readonly Filesystem = new FilesystemLog();
    public readonly Policy: DownloadPolicy;
    public readonly Ready: Promise<void>;
    private readonly queue = new ObservableArray<DownloadTask, DownloadManager>([], this);
    private readonly active = new Set<DownloadTask>();
    private readonly pendingWrites: (() => void)[] = [];
    private writers = 0;
    private scan?: { sites: Set<string>; wake: () => void; backends: () => Set<unknown> };
    private readonly promoted = new WeakSet<DownloadTask>();
    private pauseVersion = 0;
    private readonly paceUntil = new Map<string, number>();
    private readonly chapterWaits = new Map<string, { until: number; delay: number; config: ChapterWait; scheduled: boolean }>();
    private readonly clearing = new Set<string>();
    private readonly pausedByUser = new Set<DownloadTask>();
    private failedDownloads: Record<string, number> = {};
    private scheduler?: DownloadScheduler;
    private writing = Promise.resolve();
    private waiting = false;
    private missing: SavedTask[] = [];
    // Inferred access from identical row signatures (see rowSignature).
    // In-memory only, keyed by website and parser revision: never written to
    // Policy, so it cannot affect suspension, holds or backups.
    private readonly inferred = new Map<string, { access: ChapterAccess; source: string; revision?: string }>();
    public FreeBytes?: number;
    public CheckSpace?: () => Promise<number>;
    public AfterDownload?: (chapter: Chapter) => Promise<string>;
    public Scanner?: DownloadDirectoryScanner;
    public ConfirmDownload?: (chapter: Chapter) => boolean;

    constructor(private storage: StorageController, private settings?: SettingsManager, private proxy?: ProxyManager) {
        this.Policy = new DownloadPolicy(storage);
        this.Ready = this.Load();
    }

    private async Load() {
        await this.Policy.Ready;
        this.failedDownloads = await this.storage.LoadPersistent?.<Record<string, number>>(Store.DownloadFailures) ?? {};
    }

    public SetDownloadScheduler(scheduler: DownloadScheduler) {
        this.scheduler = scheduler;
    }

    public get Queue(): IObservable<DownloadTask[], DownloadManager> {
        return this.queue;
    }

    public GetDownloadKey(task: DownloadTask) { return downloadKey(task.Media); }

    public get Failures() {
        return this.scheduler?.GetAllScheduled().filter(entry => entry.status === 'failed' && entry.failure) ?? [];
    }

    public FailureIndicator(failure: Failure) {
        if (!failure.explicit) return matchRow(failure.chapter, failure.row, this.Policy.sites[failure.site]?.indicators);
    }

    public Recovered(key: string) {
        const failure = this.scheduler?.GetSchedule(key)?.failure;
        return !!failure?.incident && !failure.hold && failure.access === 'viewable' && !this.FailureIndicator(failure)
            && this.Policy.sites[failure.site]?.media?.recovered === failure.incident;
    }

    public ProbeCandidate(key: string) {
        const failure = this.Schedule(key)?.failure;
        return !!failure?.incident && !failure.hold && failure.access === 'viewable' && !this.FailureIndicator(failure)
            && this.Policy.Status(failure.site) === 'testing' && this.Policy.sites[failure.site].media?.since === failure.incident;
    }

    public RetryChapter(key: string) {
        const failure = this.scheduler?.GetSchedule(key)?.failure;
        const plugin = this.plugins?.WebsitePlugins.find(p => p.Identifier === failure?.site);
        if (!(plugin instanceof MangaPlugin)) throw new Error('Website unavailable');
        const chapter = plugin.CreateEntry(failure.series, failure.title).CreateEntry(failure.id, failure.chapter);
        chapter.Row = failure.row;
        if (failure.explicit && failure.access) chapter.Parent.ChapterAccess.set(failure.id, failure.access);
        return this.Enqueue(chapter);
    }

    public SaveReview(key: string) { return this.scheduler.SaveReview(key); }
    public Schedule(key: string) { return this.scheduler?.GetSchedule(key); }

    private Site(task: DownloadTask) {
        return task.Media.Parent?.Parent?.Identifier ?? '';
    }

    public GetDownloadCooldownDays(task: DownloadTask) {
        const plugin = task.Media.Parent?.Parent;
        const override = plugin instanceof MangaPlugin ? plugin.Settings?.Get<Numeric>('retryCooldownDays')?.Value : undefined;
        return this.Policy.sites[this.Site(task)]?.cooldown || override
            || this.settings?.OpenScope().Get<Numeric>(Key.RetryCooldownDays)?.Value || 7;
    }

    public HasRecentFailure(task: DownloadTask, cooldownDays = this.GetDownloadCooldownDays(task)) {
        return Date.now() - this.failedDownloads[this.GetDownloadKey(task)] < cooldownDays * Day;
    }

    public async RecordDownloadFailure(task: DownloadTask) {
        const key = this.GetDownloadKey(task);
        this.failedDownloads[key] = Date.now();
        await this.storage.SavePersistent(this.failedDownloads[key], Store.DownloadFailures, key);
    }

    public async ClearDownloadFailure(task: DownloadTask) {
        const key = this.GetDownloadKey(task);
        delete this.failedDownloads[key];
        await this.storage.RemovePersistent(Store.DownloadFailures, key);
    }

    // Retain the original public API for callers outside the built-in frontends.
    public readonly setDownloadScheduler = this.SetDownloadScheduler;
    public readonly getDownloadKey = this.GetDownloadKey;
    public readonly getDownloadCooldownDays = this.GetDownloadCooldownDays;
    public readonly hasRecentFailure = this.HasRecentFailure;
    public readonly recordDownloadFailure = this.RecordDownloadFailure;
    public readonly clearDownloadFailure = this.ClearDownloadFailure;

    public async ClearFailures() {
        this.failedDownloads = {};
        await this.storage.RemovePersistent(Store.DownloadFailures);
        for (const entry of this.scheduler.GetAllScheduled()) {
            if (entry.status === 'failed') this.scheduler.ClearSchedule(entry.key);
        }
        this.Policy.ReplaceHistory(this.Policy.history.filter(item => item.result === 'completed'));
        await this.Policy.Save();
    }

    private Create(media: Media, manual: boolean) {
        const pages = media instanceof Chapter
            ? new DownloadPages(this.storage, 'pages:' + downloadKey(media), this.Policy, media.Parent.Parent.Identifier)
            : undefined;
        const task = new DownloadTask(media, this.storage, this.proxy, pages, this.SaveOutput);
        task.Manual = manual;
        return task;
    }

    private SaveQueue() {
        this.writing = this.writing.then(() => {
            const entries = this.queue.Value.filter(task => task.Media instanceof Chapter && task.Status.Value !== Status.Completed)
                .map(task => ({
                    site: this.Site(task), series: task.Media.Parent.Identifier, title: task.Media.Parent.Title,
                    id: task.Media.Identifier, chapter: task.Media.Title, paused: this.pausedByUser.has(task),
                    manual: task.Manual, error: task.Status.Value === Status.Failed ? task.Errors.Value[0]?.message || 'Failed' : undefined,
                    assessment: task.Assessment, recovery: task.Recovery,
                    row: task.Media instanceof Chapter ? task.Media.Row : undefined,
                    access: task.Media instanceof Chapter ? task.Media.Parent.ChapterAccess.get(task.Media.Identifier) : undefined,
                    revision: task.Media instanceof Chapter ? task.Media.Parent.Parent.ParserRevision : undefined
                }));
            return this.storage.SavePersistent?.([...entries, ...this.missing], Store.Downloads, 'queue');
        }).catch(error => {
            this.Policy.warning = `Could not save queue: ${error}`;
            this.Policy.Changed.Value++;
        });
        return this.writing;
    }

    private plugins?: PluginController;
    public async Restore(plugins: PluginController) {
        this.plugins = plugins;
        await Promise.all([this.Ready, this.scheduler?.Ready]);
        const entries = await this.storage.LoadPersistent<SavedTask[]>(Store.Downloads, 'queue') ?? [];
        const restored: DownloadTask[] = [];
        for (const entry of entries) {
            const plugin = plugins.WebsitePlugins.find(site => site.Identifier === entry.site);
            if (!(plugin instanceof MangaPlugin)) {
                this.missing.push(entry);
                continue;
            }
            const chapter = plugin.CreateEntry(entry.series, entry.title).CreateEntry(entry.id, entry.chapter);
            chapter.Row = entry.row;
            // A parser change invalidates old permission to download. Keep
            // known restrictions until a fresh chapter list supersedes them.
            if (entry.access && (entry.revision === plugin.ParserRevision || isRestricted(entry.access))) {
                chapter.Parent.ChapterAccess.set(entry.id, entry.access);
            }
            const task = this.Create(chapter, entry.manual);
            task.Assessment = entry.assessment;
            task.Recovery = entry.recovery;
            const failure = this.Schedule(downloadKey(chapter))?.failure;
            if (entry.error) task.Fail(new Error(entry.error));
            else if (!entry.manual && !entry.paused && failure && plugin.ParserRevision
                && plugin.ParserRevision !== (failure.reviewed ?? failure.revision)) {
                // A queued retry from an older parser needs fresh access evidence.
                task.Fail(new Error('Waiting for parser review'));
            }
            if (entry.paused) {
                task.Pause();
                this.pausedByUser.add(task);
            }
            restored.push(task);
        }
        if (this.missing.length) this.Policy.warning = `${this.missing.length} tasks require missing websites.`;
        const pending = new Set(restored.map(task => downloadKey(task.Media)));
        for (const entry of this.scheduler?.Completions() ?? []) {
            const plugin = plugins.WebsitePlugins.find(site => site.Identifier === entry.site);
            if (!(plugin instanceof MangaPlugin)) continue;
            const chapter = plugin.CreateEntry(entry.series, entry.title).CreateEntry(entry.id, entry.chapter);
            if (pending.has(downloadKey(chapter))) continue;
            const task = this.Create(chapter, false);
            task.RestoreCompletion(entry.time, entry.destination);
            restored.push(task);
        }
        this.queue.Value = restored;
        this.Process();
    }

    public async Enqueue(...containers: Media[]) {
        await this.EnqueueWithOptions(containers, { manualOverride: containers.length === 1, prioritize: true });
    }

    // Reserve only the requested websites, before awaiting directory access.
    public BeginScan(sites: Set<string>, resume: boolean, wake: () => void, backends: () => Set<unknown>) {
        if (this.scan) throw new Error('Scan already pending');
        this.scan = { sites, wake, backends };
        const version = this.pauseVersion;
        return this.Ready.then(() => {
            if (resume) this.ResumeRequested(version);
        });
    }

    public HasActive(site: string) {
        return [...this.active].some(task => this.Site(task) === site);
    }

    public QueuedSites() {
        const sites = new Set<string>();
        if (this.Policy.settings.paused) return sites;
        for (const task of this.queue.Value) {
            if (!sites.has(this.Site(task)) && this.Eligible(task)) sites.add(this.Site(task));
        }
        return sites;
    }

    public ActiveBackends() {
        const keys = new Set<unknown>();
        for (const task of this.active) {
            if (task.Media instanceof Chapter) for (const key of task.Media.Parent.Parent.BackendKeys ?? []) keys.add(key);
        }
        return keys;
    }

    public EndScan() {
        this.scan = undefined;
        this.Process();
    }

    private ResumeRequested(version: number) {
        if (version === this.pauseVersion && this.Policy.settings.paused && !this.Policy.storagePause) {
            this.Policy.settings.paused = false;
            void this.Policy.Save();
        }
    }

    public Restriction(chapter: Chapter) {
        if (isRestricted(chapter.Access)) return chapter.Access;
        const match = indicator(chapter, this.Policy.sites[chapter.Parent.Parent.Identifier]?.indicators);
        if (match) return match.access;
        return this.Inferred(chapter)?.access;
    }

    public Inferred(chapter: Chapter) {
        if (chapter.Parent.ChapterAccess.has(chapter.Identifier)) return;
        const signature = rowSignature(chapter);
        if (!signature) return;
        const entry = this.inferred.get(`${chapter.Parent.Parent.Identifier}::${signature}`);
        if (!entry) return;
        const revision = chapter.Parent.Parent.ParserRevision;
        if (entry.revision && revision && entry.revision !== revision) return;
        return entry;
    }

    private LearnInferred(chapter: Chapter, access: ChapterAccess, source = chapter.Identifier) {
        if (!isRestricted(access)) return;
        const signature = rowSignature(chapter);
        if (!signature) return;
        this.inferred.set(`${chapter.Parent.Parent.Identifier}::${signature}`,
            { access, source, revision: chapter.Parent.Parent.ParserRevision });
    }

    // Explicit parser evidence in a freshly fetched list teaches signatures
    // for other chapters in the same list that have no evidence of their own.
    public LearnFromEntries(entries: readonly Chapter[]) {
        for (const chapter of entries) {
            const access = chapter.Parent.ChapterAccess.get(chapter.Identifier);
            if (access) this.LearnInferred(chapter, access);
        }
    }

    private ClearInferred(chapter: Chapter) {
        const signature = rowSignature(chapter);
        if (signature) this.inferred.delete(`${chapter.Parent.Parent.Identifier}::${signature}`);
    }

    // Limit concurrent disk reads and stop scheduling them when selection changes.
    public async CheckChapters(entries: readonly Chapter[], current: () => boolean) {
        const scanner = this.Scanner;
        const root = scanner?.Directory.Value;
        if (!entries.length || !root || await root.queryPermission({ mode: 'read' }) !== 'granted') return;
        const pending = entries.values();
        const worker = async () => {
            while (current() && root === scanner.Directory.Value) {
                const next = pending.next();
                if (next.done) return;
                await scanner.Check(next.value);
            }
        };
        await Promise.all(Array.from({ length: Math.min(entries.length, 4) }, worker));
    }

    private async CheckDownload(chapter: Chapter, interactive: boolean): Promise<DownloadCheck> {
        const { state, handle } = await this.Scanner.Check(chapter);
        let reason: string;
        if (state === 'stored' || state === 'moved') {
            if (interactive && this.ConfirmDownload?.(chapter)) return { approved: handle };
            reason = 'downloaded';
        } else if (state === 'unverified' || state === 'conflict') {
            reason = state;
            this.Policy.warning = `Cannot verify download destination: ${chapter.Parent.Title} · ${chapter.Title} (${state})`;
        }
        if (reason) void this.Policy.Log({ site: chapter.Parent.Parent.Identifier, series: chapter.Parent.Title,
            chapter: chapter.Title, result: `skipped: ${reason}`, url: chapterPageUrl(chapter) });
        return { reason };
    }

    // A refresh creates new Chapter instances. Pending tasks (including
    // restored ones) must also see badges and access changes from this list.
    public async RefreshChapters(entries: readonly Chapter[]) {
        if (!entries.length || !this.queue.Value.length) return;
        const current = new Map(entries.map(chapter => [downloadKey(chapter), chapter]));
        let changed = false;
        for (const task of this.queue.Value) {
            if (!(task.Media instanceof Chapter) || this.active.has(task)) continue;
            const chapter = current.get(downloadKey(task.Media));
            if (!chapter || chapter === task.Media) continue;
            changed = true;
            task.Media.Row = chapter.Row;
            const access = chapter.Parent.ChapterAccess.get(chapter.Identifier);
            if (access) task.Media.Parent.ChapterAccess.set(chapter.Identifier, access);
            else task.Media.Parent.ChapterAccess.delete(chapter.Identifier);
        }
        if (changed) {
            this.Policy.Changed.Value++;
            await this.SaveQueue();
            this.Process();
        }
    }

    public async EnqueueWithOptions(containers: Media[], options: {
        manualOverride?: boolean; prioritize?: boolean; recovered?: boolean; entries?: readonly Chapter[]; probeKey?: string;
        pincer?: boolean; claim?: (chapter: Chapter) => boolean; inspected?: boolean;
        onSkip?: (media: Media, reason: string) => void;
    } = {}): Promise<QueueResult> {
        const version = this.pauseVersion;
        await Promise.all([this.Ready, this.scheduler?.Ready]);
        if (options.entries) this.LearnFromEntries(options.entries);
        const manual = options.manualOverride ?? false;
        const prioritize = manual || options.prioritize;
        const front = new Set<DownloadTask>();
        // Finish asynchronous checks before taking the queue snapshot: other
        // requests can enqueue or remove tasks while the filesystem responds.
        const checks = new Map<Chapter, DownloadCheck>();
        if (this.Scanner && !options.inspected) {
            for (const media of containers) {
                if (media instanceof Chapter) checks.set(media, await this.CheckDownload(media, manual && containers.length === 1));
            }
        }
        const result: QueueResult = { accepted: 0, skipped: {} };
        const tasks = this.queue.Value.slice();
        const byKey = new Map(tasks.map(task => [downloadKey(task.Media), task]));
        const groups = new Map<Chapter['Parent'], DownloadTask[]>();
        for (const media of containers) {
            const key = downloadKey(media);
            const existing = media instanceof Chapter ? byKey.get(key) : tasks.find(task => task.Media.IsSameAs(media));
            const task = existing ?? this.Create(media, manual);
            const site = this.Site(task);
            const failure = this.Schedule(key)?.failure;
            const restricted = !manual && media instanceof Chapter && this.Restriction(media);
            const recovery = !manual && media instanceof Chapter && media.Access === 'viewable'
                && (failure?.retry || options.recovered && this.Recovered(key) || options.probeKey === key && this.ProbeCandidate(key));
            const check = media instanceof Chapter ? checks.get(media) : undefined;
            let reason: string;
            if (check?.reason) reason = check.reason;
            else if (existing && (this.active.has(task) || ![Status.Failed, Status.Completed].includes(task.Status.Value))) reason = 'in queue';
            else if (!manual && this.Policy.Blocked(site, media instanceof Chapter ? 'media' : 'list')) reason = this.Policy.Status(site);
            else if (restricted) reason = restricted;
            else if (!manual && failure?.hold) reason = failure.hold;
            else if (!manual && this.scheduler?.IsDownloaded(key)) reason = 'downloaded';
            else if (!manual && !recovery && this.HasRecentFailure(task)) reason = 'cooldown';
            else if (!manual && !recovery && this.scheduler && !this.scheduler.ShouldDownload(key)) reason = 'not due';
            else if (!manual && existing?.Status.Value === Status.Completed && !this.scheduler) reason = 'downloaded';
            else if (options.claim && media instanceof Chapter && !options.claim(media)) reason = 'duplicate';
            if (reason) {
                if (prioritize && reason === 'in queue' && task.Status.Value === Status.Queued && !this.active.has(task)) {
                    front.add(task);
                    if (manual) task.Manual = true;
                }
                result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
                options.onSkip?.(media, reason);
                continue;
            }
            if (existing && existing.Media !== media && media instanceof Chapter) {
                const replacement = this.Create(media, manual);
                tasks[tasks.indexOf(existing)] = replacement;
                byKey.set(key, replacement);
                this.pausedByUser.delete(existing);
            } else if (existing) {
                task.Manual = manual;
                task.Resume();
            } else {
                tasks.push(task);
                byKey.set(key, task);
            }
            if (prioritize) front.add(byKey.get(key));
            if (media instanceof Chapter) {
                const admitted = byKey.get(key);
                admitted.ApprovedOutput = check?.approved;
                admitted.Recovery = !!recovery;
                admitted.Assessment = undefined;
                if (!groups.has(media.Parent)) groups.set(media.Parent, []);
                groups.get(media.Parent).push(admitted);
            }
            result.accepted++;
        }
        if (result.accepted || front.size) {
            if (prioritize) this.ResumeRequested(version);
            for (const [parent, group] of groups) {
                const entries = options.entries ?? parent.Entries.Value;
                const assessment = assess(entries, new Set(group.map(t => t.Media.Identifier)), chapter => !!this.Restriction(chapter));
                for (const task of group) task.Assessment = assessment;
            }
            if (front.size) {
                for (const task of front) this.promoted.add(task);
                this.queue.Value = [...front, ...tasks.filter(task => !front.has(task))];
            } else if (options.pincer) {
                const admitted = new Set([...groups.values()].flat());
                this.queue.Value = tasks.filter(task => !admitted.has(task)).concat(...[...groups.values()].map(pincerOrder));
            } else this.queue.Value = tasks;
            await this.SaveQueue();
            for (const group of groups.values()) {
                for (const task of group) {
                    const key = downloadKey(task.Media);
                    const failure = this.Schedule(key)?.failure;
                    if (failure?.retry && task.Recovery) {
                        failure.retry = false;
                        await this.SaveReview(key);
                    }
                }
            }
        }
        if (prioritize || result.accepted) this.Process();
        return result;
    }

    public async Dequeue(...tasks: DownloadTask[]) {
        const removed = new Set(tasks);
        this.queue.Value = this.queue.Value.filter(task => !removed.has(task));
        for (const id of new Set(tasks.map(task => this.Site(task)))) this.ResetWaitIfIdle(id);
        const cleanup = tasks.filter(task => task.Pages && !this.active.has(task) && task.Status.Value !== Status.Completed);
        for (const task of cleanup) this.clearing.add(downloadKey(task.Media));
        for (const task of tasks) {
            this.pausedByUser.delete(task);
            task.Abort();
        }
        await this.SaveQueue();
        await Promise.all(tasks.filter(task => task.Status.Value === Status.Completed)
            .map(task => this.scheduler?.ForgetCompletion(downloadKey(task.Media))));
        for (const task of cleanup) {
            try { await task.Pages.Clear(); }
            catch (error) {
                this.Policy.warning = `Could not discard partial pages: ${error}`;
                this.Policy.Changed.Value++;
            } finally { this.clearing.delete(downloadKey(task.Media)); }
        }
        this.Process();
    }

    public async Control(action: 'pause' | 'resume' | 'first' | 'retry', task?: DownloadTask, site?: string) {
        const targets = task ? [task] : this.queue.Value.filter(item => !site || this.Site(item) === site);
        if (action === 'first') {
            this.promoted.add(task);
            this.queue.Value = [task, ...this.queue.Value.filter(item => item !== task)];
        }
        if (!task && (action === 'pause' || action === 'resume')) {
            const prefs = site ? this.Policy.Site(site) : this.Policy.settings;
            prefs.paused = action === 'pause';
            if (!site && action === 'pause') this.pauseVersion++;
            if (!site && action === 'resume') {
                this.Policy.storagePause = '';
                if (this.Policy.warning.startsWith('Downloads paused:')) this.Policy.warning = '';
            }
            if (prefs.paused) for (const target of targets) {
                if (this.active.has(target)) target.Pause();
            }
            await this.Policy.Save();
        }
        for (const target of targets) {
            if (action === 'pause' && task) {
                this.pausedByUser.add(target);
                target.Pause();
            }
            if (action === 'resume' && target.Status.Value === Status.Paused && (task || !this.pausedByUser.has(target))) {
                this.pausedByUser.delete(target);
                target.Resume();
            }
            if (action === 'retry' && target.Status.Value === Status.Failed) {
                if (!task && target.Media instanceof Chapter && (this.Restriction(target.Media)
                    || this.Schedule(downloadKey(target.Media))?.failure?.hold)) continue;
                if (target.Media instanceof Chapter && this.Scanner) {
                    const check = await this.CheckDownload(target.Media, !!task);
                    if (check.reason) continue;
                    target.ApprovedOutput = check.approved;
                }
                target.Manual = !!task;
                target.Assessment = undefined;
                target.Recovery = false;
                target.Resume();
            }
        }
        this.Policy.Changed.Value++;
        await this.SaveQueue();
        this.Process();
    }

    private ResetWaitIfIdle(id: string) {
        if (this.chapterWaits.has(id) && !this.HasActive(id) && !this.queue.Value.some(item =>
            (item.Status.Value === Status.Queued || item.Status.Value === Status.Paused) && this.Site(item) === id)) {
            this.chapterWaits.delete(id);
        }
    }

    private WaitAfterChapter(task: DownloadTask) {
        if (task.Status.Value === Status.Paused) return;
        const id = this.Site(task);
        const config = this.Policy.sites[id]?.chapterWait ?? defaultChapterWait;
        const previous = this.chapterWaits.get(id);
        const delay = chapterDelay(config, previous?.config === config ? previous.delay : undefined);
        const until = Math.max(previous?.until ?? 0, Date.now() + delay);
        this.chapterWaits.set(id, { until, delay, config, scheduled: false });
    }

    private Eligible(task: DownloadTask) {
        const id = this.Site(task);
        const site = this.Policy.sites[id];
        if (task.Status.Value !== Status.Queued || this.scan?.sites.has(id) || site?.paused || site?.limitedUntil > Date.now()) return false;
        if (this.clearing.has(downloadKey(task.Media))) return false;
        const wait = this.chapterWaits.get(id);
        if (wait && wait.config !== (site?.chapterWait ?? defaultChapterWait)) this.chapterWaits.delete(id);
        else if (wait && task.Media instanceof Chapter) {
            const remaining = wait.until - Date.now();
            if (remaining > 0) {
                // The normal two-second queue poll is too coarse for short waits.
                if (!wait.scheduled) {
                    wait.scheduled = true;
                    void SetTimeout(() => { wait.scheduled = false; this.Process(); }, remaining);
                }
                return false;
            }
        }
        const { start, end } = this.Policy.settings;
        if (!task.Manual && (!this.Policy.CanStart(id, 'media') || !inWindow(new Date().getHours(), start, end))) return false;
        if (this.Policy.Status(id) === 'testing' && !this.Policy.CanStart(id, 'media')) return false;
        if (!task.Manual && task.Media instanceof Chapter && (task.Media.Parent.Refreshing || this.Restriction(task.Media)
            || task.Recovery && task.Media.Access !== 'viewable'
            || this.Policy.series[seriesKey(task.Media.Parent)]?.cadence === 'suspended')) return false;
        const active = [...this.active].filter(item => this.Site(item) === id);
        if (task.Recovery && (active.length || this.paceUntil.get(id) > Date.now())) return false;
        if (active.some(item => item.Recovery)) return false;
        return active.length < (site?.parallel || 1) && !active.some(item => item.Media.IsSameAs(task.Media));
    }

    private PauseStorage(error: Error) {
        this.Policy.settings.paused = true;
        this.Policy.storagePause = this.Policy.warning = `Downloads paused: ${error.message}`;
        void this.Policy.Save();
        for (const task of this.active) task.Pause();
    }

    // A permit covers directory creation, all pages and the completion record.
    // Waiting chapters keep their download slots to bound the temporary backlog.
    private readonly SaveOutput = async (store: () => Promise<void>) => {
        const turn = Promise.withResolvers<void>();
        this.pendingWrites.push(turn.resolve);
        this.Process();
        await turn.promise;
        try {
            await store();
        } catch (error) {
            // Stop waiting saves before handing the permit to the next task.
            const result = classify(error, true);
            if (result === 'disk' || result === 'storage') this.PauseStorage(error instanceof Error ? error : new Error(String(error)));
            throw error;
        } finally {
            this.writers--;
            this.StartWrites();
        }
    };

    private StartWrites() {
        while (this.pendingWrites.length && this.writers < this.Policy.settings.writes) {
            this.writers++;
            this.pendingWrites.shift()();
        }
    }

    private NextDownload() {
        const backends = this.ActiveBackends();
        for (const key of this.scan?.backends() ?? []) backends.add(key);
        let best: DownloadTask;
        let score = Infinity;
        for (const task of this.queue.Value) {
            if (!this.Eligible(task)) continue;
            if (this.promoted.has(task) || task.Manual) return task;
            const keys = task.Media instanceof Chapter ? task.Media.Parent.Parent.BackendKeys : [];
            const cost = this.HasActive(this.Site(task)) ? 2 : keys?.some(key => backends.has(key)) ? 1 : 0;
            if (!cost) return task;
            if (cost < score) {
                best = task;
                score = cost;
            }
        }
        return best;
    }

    public Process() {
        this.scan?.wake();
        this.StartWrites();
        while (!this.Policy.settings.paused && !this.Policy.storagePause && this.active.size - this.writers < this.Policy.settings.parallel) {
            const task = this.NextDownload();
            if (!task || this.proxy && this.proxy.Status.Value.state !== 'ready' || globalThis.navigator?.onLine === false) {
                if (!this.waiting && this.queue.Value.some(item => item.Status.Value === Status.Queued)) {
                    this.waiting = true;
                    void SetTimeout(() => { this.waiting = false; this.Process(); }, 2000);
                }
                break;
            }
            this.active.add(task);
            this.promoted.delete(task);
            const id = this.Site(task);
            const operation = this.Policy.Begin(id);
            void this.Run(task, operation.testing).catch(error => {
                this.Policy.warning = String(error);
                this.Policy.Changed.Value++;
            }).finally(() => {
                operation.finish();
                if (task.Recovery) this.paceUntil.set(id, Date.now() + 1000);
                this.active.delete(task);
                this.ResetWaitIfIdle(id);
                this.Process();
            });
        }
    }

    private async Run(task: DownloadTask, probe: boolean) {
        const site = this.Site(task);
        const key = this.GetDownloadKey(task);
        try {
            if (this.Policy.settings.reserve && this.CheckSpace) {
                try {
                    this.FreeBytes = await this.CheckSpace();
                    if (!Number.isFinite(this.FreeBytes)) throw new Error('Free space unavailable');
                } catch (error) {
                    throw Object.assign(new Error(`Free space check failed: ${error}`, { cause: error }), { name: 'DownloadStorageError' });
                }
                if (this.FreeBytes < this.Policy.settings.reserve * 1048576) throw new Error('Disk full: minimum free space reached');
            }
            if (this.queue.Value.includes(task) && task.Status.Value === Status.Queued
                && !this.Policy.settings.paused && !this.Policy.sites[site]?.paused) {
                if (task.Media instanceof Chapter) task.Media.ApprovedOutput = task.ApprovedOutput;
                try { await task.Run(); }
                finally {
                    if (task.Media instanceof Chapter) {
                        task.Media.ApprovedOutput = undefined;
                        this.WaitAfterChapter(task);
                    }
                    task.ApprovedOutput = undefined;
                }
            }
        } catch (error) {
            task.Fail(error instanceof Error ? error : new Error(String(error)));
        }
        try {
            if (!this.queue.Value.includes(task)) {
                await task.Pages?.Clear();
                return;
            }
            const info = { site, series: task.Media.Parent?.Title, chapter: task.Media.Title,
                url: task.Media instanceof Chapter ? chapterPageUrl(task.Media) : undefined };
            if (task.Status.Value === Status.Paused && !this.pausedByUser.has(task)) {
                task.Resume();
            } else if (task.Status.Value === Status.Completed) {
                if (task.Media instanceof Chapter) this.ClearInferred(task.Media);
                this.Policy.Success(site, 'media', probe);
                let path = task.Media instanceof Chapter ? task.Media.OutputPath : '';
                if (task.Media instanceof Chapter && this.AfterDownload) {
                    try { path = await this.AfterDownload(task.Media); }
                    catch (error) { this.Policy.warning = `Post-download action failed: ${error}`; }
                }
                await this.scheduler?.MarkDownloaded(key, path, this.queue.Value.includes(task) && task.Destination ? {
                    site, series: task.Media.Parent.Identifier, title: info.series, id: task.Media.Identifier,
                    chapter: info.chapter, time: task.CompletedAt, destination: task.Destination
                } : undefined);
                await this.ClearDownloadFailure(task);
                await this.Policy.Log({ ...info, result: 'completed' });
            } else if (task.Status.Value === Status.Failed) {
                const error = task.Errors.Value[0];
                const result = classify(error, task.Saving);
                if (result === 'disk' || result === 'storage') {
                    this.PauseStorage(error);
                } else if (result === 'export') {
                    // Retain the page manifest for retry. A local export failure
                    // says nothing about the health of the source website.
                    if (!this.Policy.storagePause) this.Policy.warning = `${site} · ${info.series} · ${info.chapter}: ${error.message}`;
                } else if (result === 'offline' || result === 'cancelled') {
                    task.Resume();
                    if (result === 'cancelled' || globalThis.navigator?.onLine !== false) {
                        this.pausedByUser.add(task);
                        task.Pause();
                    }
                } else {
                    const chapter = task.Media instanceof Chapter ? task.Media : undefined;
                    // An unknown chapter tried once teaches its signature when
                    // the failure is an access result, not a source error.
                    if (chapter && !chapter.Parent.ChapterAccess.has(chapter.Identifier)
                        && ['paid', 'login required', 'region restricted', 'unreleased', 'removed'].includes(result)) {
                        this.LearnInferred(chapter, result as ChapterAccess);
                    }
                    const restricted = chapter && this.Restriction(chapter);
                    const incident = chapter && !restricted && recordOutcome(task.Assessment, chapter, result);
                    if (incident) this.Policy.Suspend(site, 'media', info.series, incident);
                    else if (!chapter || !restricted && chapter.Access === 'viewable' || result === 'rate limit') {
                        this.Policy.Failure(site, 'media', error, task.Media.Parent?.Identifier);
                    }
                    if (result === 'rate limit') task.Resume();
                    else {
                        const previous = this.Schedule(key);
                        const failure = chapter && failureRecord(chapter, result, this.Policy, (previous?.attemptCount ?? 0) + 1, previous?.failure);
                        if (probe && (!chapter || !restricted && failure.access === 'viewable')) this.Policy.Suspend(site, 'media', info.series, `Recovery failed: ${result}`);
                        if (failure && (result === 'access unknown' || isRestricted(failure.access))) {
                            this.scheduler?.Hold(key, failure);
                        } else {
                            this.scheduler?.MarkFailed(key, this.GetDownloadCooldownDays(task), failure);
                            await this.RecordDownloadFailure(task);
                        }
                        task.Assessment = undefined;
                    }
                    if (result === 'login required') this.Policy.warning = `Sign in to ${site}, then retry the download.`;
                }
                await this.Policy.Log({ ...info, result, detail: error.message });
            }
        } finally {
            await this.SaveQueue();
        }
    }
}
