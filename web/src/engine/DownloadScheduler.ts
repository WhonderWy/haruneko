import type { StorageController } from './StorageController';
import { Store } from './StorageController';
import type { Failure } from './DownloadRecovery';

export interface DownloadScheduleEntry {
    key: string;
    lastAttempted: number;
    nextAttempt: number;
    attemptCount: number;
    status: 'pending' | 'downloading' | 'downloaded' | 'failed' | 'skipped';
    manualOverride: boolean;
    failure?: Failure;
}

export class DownloadScheduler {
    public readonly Ready: Promise<unknown>;
    private schedule: Record<string, DownloadScheduleEntry> = {};
    private downloaded: Record<string, { downloadedAt: number; path: string }> = {};

    constructor(private readonly storageController: StorageController) {
        this.Ready = Promise.all([this.LoadSchedule(), this.LoadDownloaded()]);
    }

    private async LoadSchedule(): Promise<void> {
        try {
            const data = await this.storageController.LoadPersistent<Record<string, DownloadScheduleEntry>>(Store.DownloadSchedule);
            if (data && typeof data === 'object') {
                this.schedule = { ...data, ...this.schedule };
            }
        } catch (error) {
            console.warn('Unable to load download schedule', error);
        }
    }

    private async LoadDownloaded(): Promise<void> {
        try {
            const data = await this.storageController.LoadPersistent<Record<string, { downloadedAt: number; path: string }>>(Store.DownloadedChapters);
            if (data && typeof data === 'object') {
                this.downloaded = { ...data, ...this.downloaded };
            }
        } catch (error) {
            console.warn('Unable to load downloaded chapters', error);
        }
    }

    private async SaveSchedule(key: string): Promise<void> {
        try {
            await this.storageController.SavePersistent(this.schedule[key], Store.DownloadSchedule, key);
        } catch (error) {
            console.warn('Unable to save download schedule', error);
        }
    }

    private async SaveDownloaded(key: string): Promise<void> {
        try {
            await this.storageController.SavePersistent(this.downloaded[key], Store.DownloadedChapters, key);
        } catch (error) {
            console.warn('Unable to save downloaded chapter', error);
        }
    }

    /**
     * Check if a chapter should be downloaded based on schedule.
     * @param key - Download key (website::manga::chapter)
     * @param manualOverride - If true, bypass schedule check
     * @returns true if download should proceed
     */
    public ShouldDownload(key: string, manualOverride = false): boolean {
        // If already downloaded, skip (unless manual override)
        if (this.downloaded[key] && !manualOverride) {
            return false;
        }

        const entry = this.schedule[key];
        if (!entry) {
            return true; // No schedule entry, allow download
        }

        if (entry.status === 'downloaded' && !manualOverride) {
            return false;
        }

        if (manualOverride) {
            return true;
        }
        if (entry.failure?.hold) return false;

        // Check if next attempt time has passed
        return Date.now() >= entry.nextAttempt;
    }

    /**
     * Schedule a download for a chapter.
     * @param key - Download key
     * @param intervalDays - Days until next attempt (default: 7)
     */
    public ScheduleDownload(key: string, intervalDays = 7): void {
        const now = Date.now();
        const entry = this.schedule[key];

        if (entry) {
            entry.lastAttempted = now;
            entry.nextAttempt = now + intervalDays * 24 * 60 * 60 * 1000;
            entry.attemptCount = entry.attemptCount + 1;
            entry.status = 'pending';
        } else {
            this.schedule[key] = {
                key,
                lastAttempted: now,
                nextAttempt: now + intervalDays * 24 * 60 * 60 * 1000,
                attemptCount: 1,
                status: 'pending',
                manualOverride: false,
            };
        }

        this.SaveSchedule(key);
    }

    /**
     * Mark a chapter as downloaded.
     */
    public MarkDownloaded(key: string, path = ''): void {
        const now = Date.now();

        if (this.schedule[key]) {
            this.schedule[key].status = 'downloaded';
            delete this.schedule[key].failure;
            this.schedule[key].attemptCount = 0;
            this.schedule[key].lastAttempted = now;
        } else {
            this.schedule[key] = {
                key,
                lastAttempted: now,
                nextAttempt: now,
                attemptCount: 0,
                status: 'downloaded',
                manualOverride: false,
            };
        }

        this.downloaded[key] = { downloadedAt: now, path };
        this.SaveSchedule(key);
        this.SaveDownloaded(key);
    }

    /**
     * Mark a download as failed with exponential backoff.
     */
    public MarkFailed(key: string, cooldownDays = 7, failure?: Failure): void {
        const now = Date.now();
        const entry = this.schedule[key];

        if (entry) {
            entry.attemptCount = entry.attemptCount + 1;
            entry.lastAttempted = now;
            entry.status = 'failed';
            const backoffDays = cooldownDays * Math.min(2 ** (entry.attemptCount - 1), 4);
            entry.nextAttempt = now + backoffDays * 24 * 60 * 60 * 1000;
        } else {
            this.schedule[key] = {
                key,
                lastAttempted: now,
                nextAttempt: now + cooldownDays * 24 * 60 * 60 * 1000,
                attemptCount: 1,
                status: 'failed',
                manualOverride: false,
            };
        }

        this.schedule[key].failure = failure;
        this.SaveSchedule(key);
    }

    public SaveReview(key: string) {
        return this.SaveSchedule(key);
    }

    public Hold(key: string, failure: Failure) {
        this.schedule[key] = {
            key, failure, lastAttempted: Date.now(), nextAttempt: 0, status: 'failed',
            manualOverride: false, attemptCount: this.schedule[key]?.attemptCount ?? 0
        };
        void this.SaveSchedule(key);
    }

    /**
     * Set manual override for a chapter (bypass schedule).
     */
    public SetManualOverride(key: string, override = true): void {
        if (this.schedule[key]) {
            this.schedule[key].manualOverride = override;
        } else {
            const now = Date.now();
            this.schedule[key] = {
                key,
                lastAttempted: now,
                nextAttempt: now,
                attemptCount: 0,
                status: 'pending',
                manualOverride: override,
            };
        }
        this.SaveSchedule(key);
    }

    /**
     * Get the schedule entry for a chapter.
     */
    public GetSchedule(key: string): DownloadScheduleEntry | null { return this.schedule[key] || null; }

    /**
     * Get the next download time for a chapter.
     */
    public GetNextDownloadTime(key: string): number { return this.schedule[key]?.nextAttempt || 0; }

    /**
     * Check if a chapter is marked as downloaded.
     */
    public IsDownloaded(key: string): boolean { return !!this.downloaded[key]; }

    /**
     * Get all schedule entries.
     */
    public GetAllScheduled(): DownloadScheduleEntry[] { return Object.values(this.schedule); }

    /**
     * Get all downloaded chapter keys.
     */
    public GetAllDownloaded(): string[] { return Object.keys(this.downloaded); }

    /**
     * Clear schedule for a chapter.
     */
    public ClearSchedule(key: string): void {
        delete this.schedule[key];
        void this.storageController.RemovePersistent(Store.DownloadSchedule, key).catch(console.warn);
    }

    /**
     * Clear downloaded status for a chapter.
     */
    public ClearDownloaded(key: string): void {
        delete this.downloaded[key];
        void this.storageController.RemovePersistent(Store.DownloadedChapters, key).catch(console.warn);
    }

    // Backward-compatible names for scripts using window.HakuNeko.DownloadScheduler.
    public readonly shouldDownload = this.ShouldDownload;
    public readonly scheduleDownload = this.ScheduleDownload;
    public readonly markDownloaded = this.MarkDownloaded;
    public readonly markFailed = this.MarkFailed;
    public readonly setManualOverride = this.SetManualOverride;
    public readonly getSchedule = this.GetSchedule;
    public readonly getNextDownloadTime = this.GetNextDownloadTime;
    public readonly isDownloaded = this.IsDownloaded;
    public readonly getAllScheduled = this.GetAllScheduled;
    public readonly getAllDownloaded = this.GetAllDownloaded;
    public readonly clearSchedule = this.ClearSchedule;
    public readonly clearDownloaded = this.ClearDownloaded;
}
