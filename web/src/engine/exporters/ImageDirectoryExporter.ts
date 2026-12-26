import { MangaExporter } from './MangaExporter';
import { SanitizeFileName } from '../StorageController';
import { writeOutput } from './VerifiedOutput';

export class ImageDirectoryExporter extends MangaExporter {

    public override async Export(sourceFileList: Map<number, string>, targetDirectory: FileSystemDirectoryHandle, chapterTitle: string, _mangaTitle?: string): Promise<void> {
        const digits = sourceFileList.size.toString().length;
        const directory = await targetDirectory.getDirectoryHandle(SanitizeFileName(chapterTitle), { create: true });

        // One file at a time per manager write slot, including transient retries.
        for (const [index, tempfile] of sourceFileList) {
            const { name, data } = await this.ReadTempImageData(tempfile, index, digits);
            await writeOutput(directory, name, data);
        }
    }
}
