import JSZip from 'jszip';
import { validateImage } from '../DownloadPages';

const destinations = new Map<string, Promise<void>>();

export async function withDestination(path: string, exportChapter: () => Promise<void>) {
    const previous = destinations.get(path);
    const turn = Promise.withResolvers<void>();
    destinations.set(path, turn.promise);
    try {
        await previous;
        await exportChapter();
    } finally {
        turn.resolve();
        if (destinations.get(path) === turn.promise) destinations.delete(path);
    }
}

export async function verifyArchive(blob: Blob, count?: number, decode = false) {
    const archive = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
    const pages = Object.values(archive.files).filter(entry => !entry.dir && /\.(png|jpe?g|gif|webp|avif|bmp|bin)$/i.test(entry.name));
    const info = await archive.file('ComicInfo.xml')?.async('text');
    const expected = Number(info?.match(/<PageCount>(\d+)<\/PageCount>/)?.[1]) || count;
    if (!pages.length || expected && pages.length !== expected || count && pages.length !== count) throw new Error('Incomplete archive');
    if (decode) for (const page of pages) await validateImage(await page.async('blob'));
}

// File System Access writable streams commit their temporary file only on close.
async function matches(file: FileSystemFileHandle, blob: Blob) {
    const current = await file.getFile();
    if (current.size !== blob.size) return false;
    const chunk = 1024 * 1024;
    for (let i = 0; i < blob.size; i += chunk) {
        const bytes = new Uint8Array(await current.slice(i, i + chunk).arrayBuffer());
        const expected = new Uint8Array(await blob.slice(i, i + chunk).arrayBuffer());
        if (!bytes.every((byte, index) => byte === expected[index])) return false;
    }
    return true;
}

export async function writeOutput(directory: FileSystemDirectoryHandle, name: string, blob: Blob) {
    if (!blob.size) throw new Error('Empty output');
    let uncertain = false;
    for (let attempt = 1; ; attempt++) {
        let operation = 'getFileHandle';
        let stream: FileSystemWritableFileStream;
        try {
            const file = await directory.getFileHandle(name, { create: true });
            if (uncertain) {
                operation = 'verify after close';
                if (await matches(file, blob)) return;
                uncertain = false;
            }
            operation = 'createWritable';
            stream = await file.createWritable();
            operation = 'write';
            await stream.write(blob);
            operation = 'close';
            uncertain = true;
            await stream.close();
            return;
        } catch (error) {
            await stream?.abort().catch(() => {});
            const transient = ['InvalidStateError', 'NotReadableError', 'InvalidModificationError'].includes(error.name)
                || /state had changed since it was read from disk/i.test(error.message);
            if (!transient || attempt >= 4) {
                throw new Error(`${directory.name}/${name} · ${operation} · attempt ${attempt} · ${error}`, { cause: error });
            }
            await new Promise(resolve => setTimeout(resolve, 150 * 2 ** (attempt - 1)));
        }
    }
}
