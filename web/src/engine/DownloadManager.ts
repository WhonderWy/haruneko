import { DownloadTask, Status } from './DownloadTask';
import { ObservableArray, type IObservable } from './Observable';
import { Chapter, Manga, MangaPlugin } from './providers/MangaPlugin';
import type { StoreableMediaContainer, MediaItem } from './providers/MediaPlugin';
import { Store } from './StorageController';
import type { StorageController } from './StorageController';
import { Key, Scope } from './SettingsGlobal';
import { Numeric, type SettingsManager } from './SettingsManager';
import { Delay, SetTimeout } from './BackgroundTimers';
import type { DownloadScheduler } from './DownloadScheduler';
import type { ProxyManager } from './ProxyManager';

export class DownloadManager {

    private processing = false;
    private queue = new ObservableArray<DownloadTask, DownloadManager>([], this);
    private queueTransactionLock = false;
    // keeps track of the last failed download per (website, series, chapter) key
    // -> used to prevent retrying failed chapter downloads within the cooldown window
    private failedDownloads: Record<string, number> = {};

    private downloadScheduler: DownloadScheduler | null = null;

    constructor(private readonly storageController: StorageController, private readonly settingsManager?: SettingsManager, private readonly proxy?: ProxyManager) {
        this._loadFailedDownloads();
    }

    /**
     * Set the download scheduler for smart scheduling.
     */
    public setDownloadScheduler(scheduler: DownloadScheduler): void {
        this.downloadScheduler = scheduler;
    }

    public get Queue(): IObservable<DownloadTask[], DownloadManager> {
        return this.queue;
    }

    /**
     * Load the persisted failed download timestamps from the storage.
     */
    private async _loadFailedDownloads(): Promise<void> {
        try {
            const data = await this.storageController.LoadPersistent<Record<string, number>>(Store.DownloadFailures);
            if( data && typeof data === 'object' ) {
                this.failedDownloads = { ...data };
            }
        } catch( error ) {
            // ignore loading errors and start with an empty failure list
        }
    }

    /**
     * Build a unique key for the (website, series, chapter) combination of the given task.
     */
    public getDownloadKey(task: DownloadTask): string {
        const media: any = task.Media;
        const manga: any = media instanceof Chapter ? media.Parent : media instanceof Manga ? media : undefined;
        const chapter: any = media instanceof Chapter ? media : media instanceof Manga ? media : undefined;
        const connector: any = manga ? manga.Parent : undefined;
        const websiteIdentifier = connector ? connector.Identifier : 'unknown';
        const seriesIdentifier = manga ? manga.Identifier : 'unknown';
        const chapterIdentifier = chapter ? chapter.Identifier : seriesIdentifier;
        return `${websiteIdentifier}::${seriesIdentifier}::${chapterIdentifier}`;
    }

    /**
     * Resolve the retry cooldown in days for the supplied task.
     * Precedence: website (connector) override -> global default (7 days).
     */
    public getDownloadCooldownDays(task: DownloadTask): number {
        let cooldownDays = 7; // default safeguard

        const media: any = task.Media;
        const manga: any = media instanceof Chapter ? media.Parent : media instanceof Manga ? media : undefined;
        const connector: any = manga ? manga.Parent : undefined;
        const websiteSettings = connector ? connector.Settings : undefined;
        if( websiteSettings ) {
            for( const setting of websiteSettings ) {
                if( setting.ID === 'retryCooldownDays' && setting.Value ) {
                    const websiteCooldownDays = Number(setting.Value);
                    if( !isNaN(websiteCooldownDays) && websiteCooldownDays > 0 ) {
                        cooldownDays = websiteCooldownDays;
                    }
                }
            }
        }

        const globalSetting = this.settingsManager ? this.settingsManager.OpenScope(Scope).Get<Numeric>(Key.RetryCooldownDays) : undefined;
        const globalCooldownDays = globalSetting ? Number(globalSetting.Value) : NaN;
        if( !isNaN(globalCooldownDays) && globalCooldownDays > 0 ) {
            cooldownDays = globalCooldownDays;
        }

        return cooldownDays;
    }

    /**
     * Check if a chapter download failed recently and shall not be retried again before the cooldown has passed.
     */
    public hasRecentFailure(task: DownloadTask, cooldownDays?: number): boolean {
        const resolvedCooldownDays = cooldownDays ? cooldownDays : this.getDownloadCooldownDays(task);
        const failedDownloads = this.failedDownloads;
        const downloadKey = this.getDownloadKey(task);
        const failedAt = failedDownloads[downloadKey];
        if( failedAt === undefined ) {
            return false;
        }
        const elapsedMilliseconds = Date.now() - failedAt;
        const cooldownMilliseconds = resolvedCooldownDays * 24 * 60 * 60 * 1000;
        return elapsedMilliseconds < cooldownMilliseconds;
    }

    /**
     * Record a failed download attempt for the (website, series, chapter) combination.
     */
    public async recordDownloadFailure(task: DownloadTask): Promise<void> {
        const downloadKey = this.getDownloadKey(task);
        this.failedDownloads[downloadKey] = Date.now();
        try {
            await this.storageController.SavePersistent(this.failedDownloads, Store.DownloadFailures);
        } catch( error ) {
            // ignore persistence errors and keep the in-memory failure state
        }
    }

    /**
     * Clear the recorded failure for the (website, series, chapter) combination.
     */
    public async clearDownloadFailure(task: DownloadTask): Promise<void> {
        const downloadKey = this.getDownloadKey(task);
        delete this.failedDownloads[downloadKey];
        try {
            await this.storageController.SavePersistent(this.failedDownloads, Store.DownloadFailures);
        } catch( error ) {
            // ignore persistence errors and keep the in-memory failure state
        }
    }

    /**
     * Perform an (almost) thread/concurrency safe operation on {@link queue}
     */
    private async InvokeQueueTransaction<R>(transaction: () => R): Promise<R> {
        try {
            while(this.queueTransactionLock) await Delay(5);
            this.queueTransactionLock = true;
            return transaction();
        } finally {
            this.queueTransactionLock = false;
        }
    }

    /**
     * Add the given {@link containers} to the download queue.
     * Only containers that are not present in the download queue will be added.
     * Failed chapter downloads that are still within the retry cooldown window will be skipped (batch downloads).
     * @param manualOverride If true, bypass smart scheduling (for manual downloads)
     */
    public async Enqueue(...containers: StoreableMediaContainer<MediaItem>[]): Promise<void> {
        await this.EnqueueWithOptions(containers, { manualOverride: false });
    }

    /**
     * Add containers to queue with options.
     */
    public async EnqueueWithOptions(containers: StoreableMediaContainer<MediaItem>[], options: { manualOverride?: boolean } = {}): Promise<void> {
        const manualOverride = options.manualOverride ?? false;
        await this.InvokeQueueTransaction(() => {
            const tasks = containers.distinct()
                .filter(container => this.queue.Value.none(task => task.Media.IsSameAs(container)))
                .map(container => new DownloadTask(container, this.storageController, this.proxy));
            const approvedTasks: DownloadTask[] = [];
            for( const task of tasks ) {
                const downloadKey = this.getDownloadKey(task);

                // Check smart scheduler
                if (this.downloadScheduler && !manualOverride) {
                    if (!this.downloadScheduler.shouldDownload(downloadKey)) {
                        // Skip chapters that are not due for download yet
                        continue;
                    }
                }

                if( this.hasRecentFailure(task) ) {
                    // skip failed chapter downloads that are still within the retry cooldown window
                    continue;
                }

                // Mark as downloading in scheduler
                if (this.downloadScheduler) {
                    if (manualOverride) {
                        this.downloadScheduler.setManualOverride(downloadKey, true);
                    }
                }

                approvedTasks.push( task );
            }
            this.queue.Push( ...approvedTasks );
        });
        this.Process();
    }

    /**
     * Remove the given {@link tasks} from the download queue.
     * Only tasks that are present in the download queue will be removed.
     */
    public async Dequeue(...tasks: DownloadTask[]): Promise<void> {
        await this.InvokeQueueTransaction(() => {
            this.queue.Value = this.queue.Value.filter(task => {
                if(tasks.includes(task)) {
                    task.Abort();
                    return false;
                } else {
                    return true;
                }
            });
        });
    }

    private async Process() {
        if(this.processing) {
            return;
        }
        this.processing = true;

        while(this) {
            try {
                const task = await this.InvokeQueueTransaction(() => this.queue.Value.find(task => task.Status.Value === Status.Queued));
                if(task && (!this.proxy || this.proxy.Status.Value.state === 'ready')) {
                    await task.Run();
                } else {
                    await new Promise<void>(resolve => SetTimeout(resolve, 750));
                }
            } catch { /* IGNORE */ }
        }

        this.processing = false;
    }
}
