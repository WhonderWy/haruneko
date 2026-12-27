import type { StorageController } from '../StorageController';
import type { MangaExporter } from './MangaExporter';
import type { OutputTrace } from './FilesystemLog';
import { ImageDirectoryExporter } from './ImageDirectoryExporter';
import { ComicBookArchiveExporter } from './ComicBookArchiveExporter';
import { ElectronicPublicationExporter } from './ElectronicPublicationExporter';
import { PortableDocumentFormatExporter } from './PortableDocumentFormatExporter';

export enum MangaExportFormat {
    /**
     * Save images from website in a folder
     */
    RAWs = 'image/*',
    /**
     * Save images from website in a folder, convert non-PNG to PNG
     */
    PNGs = 'image/png',
    /**
     * Save images from website in a folder, convert non-JPEG to JPEG
     */
    JPEGs = 'image/jpeg',
    /**
     * Save images from website in a folder, convert non-WEBP to WEBP
     */
    WEBPs = 'image/webp',
    /**
     * Save images from website in a zip-archive
     */
    CBZ = 'application/x-cbz',
    /**
     * Save images from website in a EPUB file
     */
    EPUB = 'application/epub+zip',
    /**
     * Save images from website in a document, non-compliant images will be converted to JPEG with q=95%
     */
    PDF = 'application/pdf',
}

export function CreateChapterExportRegistry(storageController: StorageController, trace?: OutputTrace): Record<string, MangaExporter> {
    return {
        [MangaExportFormat.RAWs]: new ImageDirectoryExporter(storageController, trace),
        [MangaExportFormat.CBZ]: new ComicBookArchiveExporter(storageController, trace),
        [MangaExportFormat.PDF]: new PortableDocumentFormatExporter(storageController, trace),
        [MangaExportFormat.EPUB]: new ElectronicPublicationExporter(storageController, trace),
    };
}
