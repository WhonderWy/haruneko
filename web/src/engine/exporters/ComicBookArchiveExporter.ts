import JSZip from 'jszip';
import { MangaExporter } from './MangaExporter';
import { verifyArchive, writeOutput } from './VerifiedOutput';
import { SanitizeFileName } from '../StorageController';

export class ComicBookArchiveExporter extends MangaExporter {

    private readonly xmlParser = new DOMParser();
    private readonly xmlSerializer = new XMLSerializer();

    private CreateComicInfo(title: string, series: string, count: number, metadata: Record<string, string>) {
        const xml = this.xmlParser.parseFromString(`<?xml version="1.0" encoding="UTF-8"?>
            <ComicInfo>
                <Title></Title>
                <Series></Series>
            </ComicInfo>
        `, 'text/xml');

        xml.querySelector('Title').textContent = title;
        xml.querySelector('Series').textContent = series;
        for (const [key, value] of Object.entries({ ...metadata, PageCount: String(count) })) {
            if (!value) continue;
            const element = xml.createElement(key);
            element.textContent = value;
            xml.documentElement.append(element);
        }

        return this.xmlSerializer.serializeToString(xml);
    }

    public override async Export(sourceFileList: Map<number, string>, targetDirectory: FileSystemDirectoryHandle, chapterTitle: string, mangaTitle?: string, metadata = {}): Promise<void> {
        const zip = new JSZip();
        const digits = sourceFileList.size.toString().length;

        zip.file('ComicInfo.xml', this.CreateComicInfo(chapterTitle, mangaTitle ?? chapterTitle, sourceFileList.size, metadata), { compression: 'DEFLATE' });

        for(const [ index, tempfile ] of sourceFileList) {
            const { name, data } = await super.ReadTempImageData(tempfile, index, digits);
            zip.file(name, data, { compression: 'STORE' });
        }

        const blob = await zip.generateAsync({ type: 'blob' });
        await verifyArchive(blob, sourceFileList.size);
        await writeOutput(targetDirectory, SanitizeFileName(chapterTitle + '.cbz'), blob, this.trace);
    }
}
