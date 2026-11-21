import type { DownloadManager } from './DownloadManager';
import type { DownloadScheduler } from './DownloadScheduler';
import type { BookmarkPlugin } from './providers/BookmarkPlugin';
import type { SettingsManager } from './SettingsManager';
import { Scope, Key } from './SettingsGlobal';
import type { Check, Numeric } from './SettingsManager';
import { SetInterval, ClearInterval } from './BackgroundTimers';

export class AutoDownloadScheduler {
    private intervalID: number | null = null;
    private running = false;

    constructor(
        private readonly downloadManager: DownloadManager,
        private readonly downloadScheduler: DownloadScheduler,
        private readonly bookmarkPlugin: BookmarkPlugin,
        private readonly settingsManager: SettingsManager
    ) {}

    /**
     * Start the automatic download scheduler.
     * Checks for new content and downloads it at the configured interval.
     */
    public async start(): Promise<void> {
        if (this.running) {
            return;
        }

        const checkNewContent = this.settingsManager.OpenScope(Scope).Get<Check>(Key.CheckNewContent);
        if (!checkNewContent?.Value) {
            return;
        }

        // Use CheckNewContentPeriod setting if available, otherwise default to 1 hour
        let intervalMs = 60 * 60 * 1000; // 1 hour default
        // Note: CheckNewContentPeriod setting exists but is not fully implemented in the app
        // We'll use a reasonable default for now

        this.intervalID = await SetInterval(async () => {
            try {
                await this.checkAndDownload();
            } catch (error) {
                console.error('AutoDownloadScheduler: Error checking for new content', error);
            }
        }, intervalMs);

        this.running = true;
        console.log('AutoDownloadScheduler: Started');
    }

    /**
     * Stop the automatic download scheduler.
     */
    public stop(): void {
        if (this.intervalID !== null) {
            ClearInterval(this.intervalID);
            this.intervalID = null;
        }
        this.running = false;
        console.log('AutoDownloadScheduler: Stopped');
    }

    /**
     * Check for new content and download it using smart scheduling.
     */
    public async checkAndDownload(): Promise<void> {
        console.log('AutoDownloadScheduler: Checking for new content...');

        // Refresh bookmark flags to detect new content
        await this.bookmarkPlugin.RefreshAllFlags();

        let downloadedCount = 0;

        // For each bookmark, check for unflagged (new) content
        for (const bookmark of this.bookmarkPlugin.Entries.Value) {
            try {
                const unflagged = await bookmark.GetUnflaggedContent();
                if (unflagged.length > 0) {
                    console.log(`AutoDownloadScheduler: Found ${unflagged.length} new chapters in ${bookmark.Title}`);

                    // Use smart scheduling to download new chapters
                    // Smart scheduler will skip chapters that are not due yet
                    await this.downloadManager.EnqueueWithOptions(unflagged, { manualOverride: false });
                    downloadedCount += unflagged.length;
                }
            } catch (error) {
                console.error(`AutoDownloadScheduler: Error processing bookmark ${bookmark.Title}`, error);
            }
        }

        if (downloadedCount > 0) {
            console.log(`AutoDownloadScheduler: Queued ${downloadedCount} new chapters for download`);
        } else {
            console.log('AutoDownloadScheduler: No new content found');
        }
    }

    public get isRunning(): boolean {
        return this.running;
    }
}