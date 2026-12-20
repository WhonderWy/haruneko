import { MangaExporter } from './MangaExporter';
import { SanitizeFileName } from '../StorageController';
import { writeOutput } from './VerifiedOutput';
import { TaskPool, Priority } from '../taskpool/TaskPool';

export class ImageDirectoryExporter extends MangaExporter {

    public override async Export(sourceFileList: Map<number, string>, targetDirectory: FileSystemDirectoryHandle, chapterTitle: string, _mangaTitle?: string): Promise<void> {
        const taskPool = new TaskPool(8);
        const digits = sourceFileList.size.toString().length;
        const directory = await targetDirectory.getDirectoryHandle(SanitizeFileName(chapterTitle), { create: true });

        // TODO: delete all existing entries?
        const promises = [...sourceFileList].map(([ index, tempfile ]) => taskPool.Add(async () => {
            const { name, data } = await super.ReadTempImageData(tempfile, index, digits);
            await writeOutput(directory, name, data);
        }, Priority.Normal));

        const failed = (await Promise.allSettled(promises)).find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    }
}
