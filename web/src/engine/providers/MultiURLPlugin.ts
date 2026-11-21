import { MediaContainer, type MediaChild } from './MediaPlugin';
import type { Manga } from './MangaPlugin';
import type { PluginController } from '../PluginController';
import { NotImplementedError } from '../Error';

export type MultiURLImportResult = {
    total: number;
    imported: number;
    skipped: number;
    errors: number;
};

export class MultiURLPlugin extends MediaContainer<Manga> {

    constructor(private readonly plugins: PluginController) {
        super('multi-url', 'MultiURL Importer');
    }

    /**
     * Import multiple URLs, routing each to its corresponding plugin.
     * @param urls New-line separated URLs
     * @param onProgress Optional progress callback (imported, total)
     * @returns Import result summary
     */
    public async ImportURLs(urls: string[], onProgress?: (imported: number, total: number) => void): Promise<MultiURLImportResult> {
        const urlLines = urls
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line.length > 0);

        const result: MultiURLImportResult = {
            total: urlLines.length,
            imported: 0,
            skipped: 0,
            errors: 0,
        };

        const importedMangas: Manga[] = [];

        for (let i = 0; i < urlLines.length; i++) {
            const url = urlLines[i];
            try {
                const manga = await this.findMangaByURL(url);
                if (manga) {
                    // Check for duplicates
                    const isDuplicate = importedMangas.some(existing =>
                        existing.Identifier === manga.Identifier &&
                        existing.Parent?.Identifier === manga.Parent?.Identifier
                    );
                    if (!isDuplicate) {
                        importedMangas.push(manga);
                        result.imported++;
                    } else {
                        result.skipped++;
                    }
                } else {
                    result.errors++;
                    console.warn(`[MultiURL] No plugin found for URL: ${url}`);
                }
            } catch (error) {
                result.errors++;
                console.error(`[MultiURL] Error importing URL: ${url}`, error);
            }

            if (onProgress) {
                onProgress(i + 1, urlLines.length);
            }
        }

        this.entries.Value = importedMangas;
        return result;
    }

    private async findMangaByURL(url: string): Promise<Manga | null> {
        for (const plugin of this.plugins.WebsitePlugins) {
            try {
                const manga = await plugin.TryGetEntry(url);
                if (manga) {
                    return manga;
                }
            } catch (error) {
                // Try next plugin
            }
        }
        return null;
    }

    protected async PerformUpdate(): Promise<Manga[]> {
        throw new NotImplementedError();
    }

    public async Update(): Promise<void> {
        // No-op for MultiURL plugin; entries are set via ImportURLs
    }
}