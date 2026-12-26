import { MangaExporter } from './MangaExporter';
import { SanitizeFileName } from '../StorageController';
import { writeImage } from './VerifiedOutput';

export class ImageDirectoryExporter extends MangaExporter {

    public override async Export(sourceFileList: Map<number, string>, targetDirectory: FileSystemDirectoryHandle, chapterTitle: string, _mangaTitle?: string): Promise<void> {
        const digits = sourceFileList.size.toString().length;
        const directory = await targetDirectory.getDirectoryHandle(SanitizeFileName(chapterTitle), { create: true });

        const promises = [...sourceFileList].map(([index, tempfile]) =>
            writeImage(directory, () => super.ReadTempImageData(tempfile, index, digits)));

        const failed = (await Promise.allSettled(promises)).find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    }
}
