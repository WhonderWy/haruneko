import type { StorageController } from './StorageController';
import type { SettingsManager } from './SettingsManager';
import { Scope, Key } from './SettingsGlobal';
import type { Directory } from './SettingsManager';
import { DownloadScheduler } from './DownloadScheduler';

export class DownloadDirectoryScanner {
    private scanned = false;

    constructor(
        private readonly storageController: StorageController,
        private readonly settingsManager: SettingsManager,
        private readonly scheduler: DownloadScheduler
    ) {}

    /**
     * Scan the download directory and populate the downloaded chapters database.
     * This should be called on first "Download All" execution.
     */
    public async scan(): Promise<void> {
        if (this.scanned) {
            return;
        }

        try {
            const mediaDirectorySetting = this.settingsManager.OpenScope(Scope).Get<Directory>(Key.MediaDirectory);
            if (!mediaDirectorySetting?.Value) {
                console.warn('DownloadDirectoryScanner: No media directory configured');
                return;
            }

            const directory = mediaDirectorySetting.Value;
            await this._scanDirectory(directory, '');
            this.scanned = true;
            console.log('DownloadDirectoryScanner: Scan complete');
        } catch (error) {
            console.error('DownloadDirectoryScanner: Error scanning directory', error);
        }
    }

    private async _scanDirectory(directory: FileSystemDirectoryHandle, prefix: string): Promise<void> {
        try {
            for await (const entry of directory.values()) {
                if (entry.kind === 'directory') {
                    const subPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
                    await this._scanDirectory(entry, subPrefix);
                } else if (entry.kind === 'file') {
                    // Found a file - this is a downloaded chapter
                    // Try to infer the download key from the path
                    const filePath = prefix ? `${prefix}/${entry.name}` : entry.name;
                    const downloadKey = this._inferDownloadKey(filePath);
                    if (downloadKey) {
                        this.scheduler.markDownloaded(downloadKey, filePath);
                    }
                }
            }
        } catch (error) {
            console.error('DownloadDirectoryScanner: Error scanning subdirectory', prefix, error);
        }
    }

    /**
     * Infer the download key from a file path.
     * This is a best-effort approach based on the directory structure.
     */
    private _inferDownloadKey(filePath: string): string | null {
        // Expected structure: {MangaTitle}/{ChapterTitle}/{page}.png or {MangaTitle}/{ChapterTitle}.cbz
        // We can't reliably infer the website from the path alone, so we return null
        // for now. A more sophisticated approach would require additional metadata.
        return null;
    }

    public get isScanned(): boolean {
        return this.scanned;
    }
}