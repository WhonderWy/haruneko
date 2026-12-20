import { DownloadTask, Status } from './DownloadTask';
import { DownloadPages } from './DownloadPages';
import { classify, Day, DownloadPolicy, inWindow } from './DownloadPolicy';
import { ObservableArray, type IObservable } from './Observable';
import { Chapter, MangaPlugin } from './providers/MangaPlugin';
import type { StoreableMediaContainer, MediaItem } from './providers/MediaPlugin';
import { Store, type StorageController } from './StorageController';
import { Key } from './SettingsGlobal';
import type { Numeric, SettingsManager } from './SettingsManager';
import { SetTimeout } from './BackgroundTimers';
import type { DownloadScheduler } from './DownloadScheduler';
import type { ProxyManager } from './ProxyManager';
import type { PluginController } from './PluginController';

type Media = StoreableMediaContainer<MediaItem>;
type SavedTask = {
    site: string; series: string; title: string; id: string; chapter: string;
    paused: boolean; manual: boolean; error?: string;
};
export type QueueResult = { accepted: number; skipped: Record<string, number> };

export function downloadKey(media: Media) {
    return `${media.Parent?.Parent?.Identifier}::${media.Parent?.Identifier}::${media.Identifier}`;
}

export class DownloadManager {
    public readonly Policy: DownloadPolicy;
    public readonly Ready: Promise<void>;
    private readonly queue = new ObservableArray<DownloadTask, DownloadManager>([], this);
    private readonly active = new Set<DownloadTask>();
    private readonly clearing = new Set<string>();
    private readonly pausedByUser = new Set<DownloadTask>();
    private failedDownloads: Record<string, number> = {};
    private scheduler?: DownloadScheduler;
    private writing = Promise.resolve();
    private waiting = false;
    private missing: SavedTask[] = [];
    public FreeBytes?: number;
    public CheckSpace?: () => Promise<number>;
    public AfterDownload?: (chapter: Chapter) => Promise<string>;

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
        this.Policy.history = this.Policy.history.filter(item => item.result === 'completed');
        await this.Policy.Save();
    }

    private Create(media: Media, manual: boolean) {
        const pages = media instanceof Chapter
            ? new DownloadPages(this.storage, 'pages:' + downloadKey(media), this.Policy, media.Parent.Parent.Identifier)
            : undefined;
        const task = new DownloadTask(media, this.storage, this.proxy, pages);
        task.Manual = manual;
        return task;
    }

    private SaveQueue() {
        this.writing = this.writing.then(() => {
            const entries = this.queue.Value.filter(task => task.Media instanceof Chapter && task.Status.Value !== Status.Completed)
                .map(task => ({
                    site: this.Site(task), series: task.Media.Parent.Identifier, title: task.Media.Parent.Title,
                    id: task.Media.Identifier, chapter: task.Media.Title, paused: this.pausedByUser.has(task),
                    manual: task.Manual, error: task.Status.Value === Status.Failed ? task.Errors.Value[0]?.message || 'Failed' : undefined
                }));
            return this.storage.SavePersistent?.([...entries, ...this.missing], Store.Downloads, 'queue');
        }).catch(error => {
            this.Policy.warning = `Could not save queue: ${error}`;
            this.Policy.Changed.Value++;
        });
        return this.writing;
    }

    public async Restore(plugins: PluginController) {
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
            const task = this.Create(chapter, entry.manual);
            if (entry.error) task.Fail(new Error(entry.error));
            if (entry.paused) {
                task.Pause();
                this.pausedByUser.add(task);
            }
            restored.push(task);
        }
        if (this.missing.length) this.Policy.warning = `${this.missing.length} tasks require missing websites.`;
        this.queue.Value = restored;
        this.Process();
    }

    public async Enqueue(...containers: Media[]) {
        await this.EnqueueWithOptions(containers, { manualOverride: containers.length === 1 });
    }

    public async EnqueueWithOptions(containers: Media[], options: { manualOverride?: boolean } = {}): Promise<QueueResult> {
        await Promise.all([this.Ready, this.scheduler?.Ready]);
        const manual = options.manualOverride ?? false;
        const result: QueueResult = { accepted: 0, skipped: {} };
        const tasks = this.queue.Value.slice();
        const byKey = new Map(tasks.map(task => [downloadKey(task.Media), task]));
        for (const media of containers) {
            const key = downloadKey(media);
            const existing = media instanceof Chapter ? byKey.get(key) : tasks.find(task => task.Media.IsSameAs(media));
            const task = existing ?? this.Create(media, manual);
            const site = this.Site(task);
            let reason: string;
            if (existing && (this.active.has(task) || ![Status.Failed, Status.Completed].includes(task.Status.Value))) reason = 'in queue';
            else if (!manual && this.Policy.Blocked(site)) reason = this.Policy.Status(site);
            else if (!manual && this.HasRecentFailure(task)) reason = 'cooldown';
            else if (!manual && this.scheduler && !this.scheduler.ShouldDownload(key)) reason = this.scheduler.IsDownloaded(key) ? 'downloaded' : 'not due';
            else if (!manual && existing?.Status.Value === Status.Completed && !this.scheduler) reason = 'downloaded';
            if (reason) {
                result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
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
            result.accepted++;
        }
        if (result.accepted) {
            this.queue.Value = tasks;
            await this.SaveQueue();
            this.Process();
        }
        return result;
    }

    public async Dequeue(...tasks: DownloadTask[]) {
        const removed = new Set(tasks);
        this.queue.Value = this.queue.Value.filter(task => !removed.has(task));
        const cleanup = tasks.filter(task => task.Pages && !this.active.has(task) && task.Status.Value !== Status.Completed);
        for (const task of cleanup) this.clearing.add(downloadKey(task.Media));
        for (const task of tasks) {
            this.pausedByUser.delete(task);
            task.Abort();
        }
        await this.SaveQueue();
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
        if (action === 'first') this.queue.Value = [task, ...this.queue.Value.filter(item => item !== task)];
        if (!task && (action === 'pause' || action === 'resume')) {
            const prefs = site ? this.Policy.Site(site) : this.Policy.settings;
            prefs.paused = action === 'pause';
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
                target.Manual = true;
                target.Resume();
            }
        }
        this.Policy.Changed.Value++;
        await this.SaveQueue();
        this.Process();
    }

    private Eligible(task: DownloadTask) {
        const id = this.Site(task);
        const site = this.Policy.sites[id];
        if (task.Status.Value !== Status.Queued || site?.paused || site?.limitedUntil > Date.now()) return false;
        if (this.clearing.has(downloadKey(task.Media))) return false;
        const { start, end } = this.Policy.settings;
        if (!task.Manual && (this.Policy.Blocked(id) || !inWindow(new Date().getHours(), start, end))) return false;
        const active = [...this.active].filter(item => this.Site(item) === id);
        return active.length < (site?.parallel || 1) && !active.some(item => item.Media.IsSameAs(task.Media));
    }

    public Process() {
        if (this.Policy.settings.paused) return;
        while (this.active.size < this.Policy.settings.parallel) {
            const task = this.queue.Value.find(item => this.Eligible(item));
            if (!task || this.proxy && this.proxy.Status.Value.state !== 'ready' || globalThis.navigator?.onLine === false) {
                if (!this.waiting && this.queue.Value.some(item => item.Status.Value === Status.Queued)) {
                    this.waiting = true;
                    void SetTimeout(() => { this.waiting = false; this.Process(); }, 2000);
                }
                break;
            }
            this.active.add(task);
            void this.Run(task).catch(error => {
                this.Policy.warning = String(error);
                this.Policy.Changed.Value++;
            }).finally(() => {
                this.active.delete(task);
                this.Process();
            });
        }
    }

    private async Run(task: DownloadTask) {
        const site = this.Site(task);
        const key = this.GetDownloadKey(task);
        try {
            if (this.Policy.settings.reserve && this.CheckSpace) {
                try {
                    this.FreeBytes = await this.CheckSpace();
                    if (!Number.isFinite(this.FreeBytes)) throw new Error('Free space unavailable');
                } catch (error) {
                    task.Saving = true;
                    throw error;
                }
                if (this.FreeBytes < this.Policy.settings.reserve * 1048576) throw new Error('Disk full: minimum free space reached');
            }
            if (this.queue.Value.includes(task) && task.Status.Value === Status.Queued
                && !this.Policy.settings.paused && !this.Policy.sites[site]?.paused) await task.Run();
        } catch (error) {
            task.Fail(error instanceof Error ? error : new Error(String(error)));
        }
        try {
            if (!this.queue.Value.includes(task)) {
                await task.Pages?.Clear();
                return;
            }
            const info = { site, series: task.Media.Parent?.Title, chapter: task.Media.Title };
            if (task.Status.Value === Status.Paused && !this.pausedByUser.has(task)) {
                task.Resume();
            } else if (task.Status.Value === Status.Completed) {
                this.Policy.Success(site, 'media');
                let path = task.Media instanceof Chapter ? task.Media.OutputPath : '';
                if (task.Media instanceof Chapter && this.AfterDownload) {
                    try { path = await this.AfterDownload(task.Media); }
                    catch (error) { this.Policy.warning = `Post-download action failed: ${error}`; }
                }
                this.scheduler?.MarkDownloaded(key, path);
                await this.ClearDownloadFailure(task);
                await this.Policy.Log({ ...info, result: 'completed' });
            } else if (task.Status.Value === Status.Failed) {
                const error = task.Errors.Value[0];
                const result = classify(error, task.Saving);
                if (result === 'disk' || result === 'storage') {
                    this.Policy.settings.paused = true;
                    this.Policy.warning = `Downloads paused: ${error.message}`;
                } else if (result === 'offline' || result === 'cancelled') {
                    task.Resume();
                    if (result === 'cancelled' || globalThis.navigator?.onLine !== false) {
                        this.pausedByUser.add(task);
                        task.Pause();
                    }
                } else {
                    this.Policy.Failure(site, 'media', error);
                    if (result === 'rate limit') task.Resume();
                    else if (result !== 'login required') {
                        this.scheduler?.MarkFailed(key, this.GetDownloadCooldownDays(task));
                        await this.RecordDownloadFailure(task);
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
