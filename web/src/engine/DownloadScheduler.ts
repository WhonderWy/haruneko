import type { StorageController } from './StorageController';
import { Store } from './StorageController';

export interface DownloadScheduleEntry {
    key: string;
    lastAttempted: number;
    nextAttempt: number;
    attemptCount: number;
    status: 'pending' | 'downloading' | 'downloaded' | 'failed' | 'skipped';
    manualOverride: boolean;
}

export class DownloadScheduler {
    private schedule: Record<string, DownloadScheduleEntry> = {};
    private downloaded: Record<string, { downloadedAt: number; path: string }> = {};

    constructor(private readonly storageController: StorageController) {
        this._loadSchedule();
        this._loadDownloaded();
    }

    private async _loadSchedule(): Promise<void> {
        try {
            const data = await this.storageController.LoadPersistent<Record<string, DownloadScheduleEntry>>(Store.DownloadSchedule);
            if (data && typeof data === 'object') {
                this.schedule = { ...data };
            }
        } catch (error) {
            // ignore loading errors
        }
    }

    private async _loadDownloaded(): Promise<void> {
        try {
            const data = await this.storageController.LoadPersistent<Record<string, { downloadedAt: number; path: string }>>(Store.DownloadedChapters);
            if (data && typeof data === 'object') {
                this.downloaded = { ...data };
            }
        } catch (error) {
            // ignore loading errors
        }
    }

    private async _saveSchedule(): Promise<void> {
        try {
            await this.storageController.SavePersistent(this.schedule, Store.DownloadSchedule);
        } catch (error) {
            // ignore persistence errors
        }
    }

    private async _saveDownloaded(): Promise<void> {
        try {
            await this.storageController.SavePersistent(this.downloaded, Store.DownloadedChapters);
        } catch (error) {
            // ignore persistence errors
        }
    }

    /**
     * Check if a chapter should be downloaded based on schedule.
     * @param key Download key (website::manga::chapter)
     * @param manualOverride If true, bypass schedule check
     * @returns true if download should proceed
     */
    public shouldDownload(key: string, manualOverride = false): boolean {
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

        // Check if next attempt time has passed
        return Date.now() >= entry.nextAttempt;
    }

    /**
     * Schedule a download for a chapter.
     * @param key Download key
     * @param intervalDays Days until next attempt (default: 7)
     */
    public scheduleDownload(key: string, intervalDays = 7): void {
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

        this._saveSchedule();
    }

    /**
     * Mark a chapter as downloaded.
     */
    public markDownloaded(key: string, path = ''): void {
        const now = Date.now();

        if (this.schedule[key]) {
            this.schedule[key].status = 'downloaded';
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
        this._saveSchedule();
        this._saveDownloaded();
    }

    /**
     * Mark a download as failed with exponential backoff.
     */
    public markFailed(key: string): void {
        const now = Date.now();
        const entry = this.schedule[key];

        if (entry) {
            entry.attemptCount = entry.attemptCount + 1;
            entry.lastAttempted = now;
            entry.status = 'failed';
            // Exponential backoff: 7d, 14d, 21d, 28d... (capped at 28d)
            const backoffDays = Math.min(7 * entry.attemptCount, 28);
            entry.nextAttempt = now + backoffDays * 24 * 60 * 60 * 1000;
        } else {
            this.schedule[key] = {
                key,
                lastAttempted: now,
                nextAttempt: now + 7 * 24 * 60 * 60 * 1000,
                attemptCount: 1,
                status: 'failed',
                manualOverride: false,
            };
        }

        this._saveSchedule();
    }

    /**
     * Set manual override for a chapter (bypass schedule).
     */
    public setManualOverride(key: string, override = true): void {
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
        this._saveSchedule();
    }

    /**
     * Get the schedule entry for a chapter.
     */
    public getSchedule(key: string): DownloadScheduleEntry | null {
        return this.schedule[key] || null;
    }

    /**
     * Get the next download time for a chapter.
     */
    public getNextDownloadTime(key: string): number {
        return this.schedule[key]?.nextAttempt || 0;
    }

    /**
     * Check if a chapter is marked as downloaded.
     */
    public isDownloaded(key: string): boolean {
        return !!this.downloaded[key];
    }

    /**
     * Get all schedule entries.
     */
    public getAllScheduled(): DownloadScheduleEntry[] {
        return Object.values(this.schedule);
    }

    /**
     * Get all downloaded chapter keys.
     */
    public getAllDownloaded(): string[] {
        return Object.keys(this.downloaded);
    }

    /**
     * Clear schedule for a chapter.
     */
    public clearSchedule(key: string): void {
        delete this.schedule[key];
        this._saveSchedule();
    }

    /**
     * Clear downloaded status for a chapter.
     */
    public clearDownloaded(key: string): void {
        delete this.downloaded[key];
        this._saveDownloaded();
    }
}