import JSZip from 'jszip';
import { validateImage } from '../DownloadPages';

export async function verifyArchive(blob: Blob, count?: number, decode = false) {
    const archive = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
    const pages = Object.values(archive.files).filter(entry => !entry.dir && /\.(png|jpe?g|gif|webp|avif|bmp|bin)$/i.test(entry.name));
    const info = await archive.file('ComicInfo.xml')?.async('text');
    const expected = Number(info?.match(/<PageCount>(\d+)<\/PageCount>/)?.[1]) || count;
    if (!pages.length || expected && pages.length !== expected || count && pages.length !== count) throw new Error('Incomplete archive');
    if (decode) for (const page of pages) await validateImage(await page.async('blob'));
}

// File System Access writable streams commit their temporary file only on close.
export async function writeOutput(directory: FileSystemDirectoryHandle, name: string, blob: Blob) {
    if (!blob.size) throw new Error('Empty output');
    const file = await directory.getFileHandle(name, { create: true });
    const stream = await file.createWritable();
    try {
        await stream.write(blob);
        await stream.close();
    } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
    }
}
