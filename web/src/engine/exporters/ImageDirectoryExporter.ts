import { MangaExporter } from './MangaExporter';
import { SanitizeFileName } from '../StorageController';
import { retryOutput, writeOutput } from './VerifiedOutput';

export class ImageDirectoryExporter extends MangaExporter {

    public override async Export(sourceFileList: Map<number, string>, targetDirectory: FileSystemDirectoryHandle, chapterTitle: string, _mangaTitle?: string): Promise<void> {
        const digits = sourceFileList.size.toString().length;
        const folder = SanitizeFileName(chapterTitle);
        const open = (attempt = 1) => {
            this.trace?.Record('OPEN', 'open chapter directory', attempt);
            return targetDirectory.getDirectoryHandle(folder, { create: true });
        };
        let directory = await retryOutput('open chapter directory', open, this.trace);
        const reopen = async (attempt: number) => directory = await open(attempt);

        // Batch local reads while keeping only one open SMB stream per writer.
        const entries = [...sourceFileList];
        const batchSize = 4;
        for (let i = 0; i < entries.length; i += batchSize) {
            const batch = await Promise.all(entries.slice(i, i + batchSize).map(([index, tempfile]) =>
                retryOutput(`read temporary page ${index + 1}`, () => this.ReadTempImageData(tempfile, index, digits), this.trace)));
            for (const { name, data } of batch) await writeOutput(directory, name, data, this.trace?.Child(name), reopen);
        }
    }
}
