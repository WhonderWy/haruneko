import JSZip from 'jszip';
import { validateImage } from '../DownloadPages';
import type { OutputTrace } from './FilesystemLog';

const destinations = new Map<string, Promise<void>>();

export async function withDestination<T>(path: string, exportChapter: () => Promise<T>) {
    const previous = destinations.get(path);
    const turn = Promise.withResolvers<void>();
    destinations.set(path, turn.promise);
    try {
        await previous;
        return await exportChapter();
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
        if (bytes.length !== expected.length) throw new DOMException('Short filesystem read', 'NotReadableError');
        if (!bytes.every((byte, index) => byte === expected[index])) return false;
    }
    return true;
}

// Retry a single idempotent operation, never an entire chapter.
export async function retryOutput<T>(label: string | (() => string), run: (attempt: number) => Promise<T>, trace?: OutputTrace, size?: number): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run(attempt);
        } catch (error) {
            const transient = ['InvalidStateError', 'NotReadableError', 'InvalidModificationError'].includes(error?.name)
                || /state had changed since it was read from disk/i.test(error?.message);
            const operation = typeof label === 'string' ? label : label();
            if (!transient || attempt >= 4) {
                trace?.Record('ERROR', operation, attempt, size, error);
                throw new Error(`${operation} · attempt ${attempt} · ${error}`, { cause: error });
            }
            trace?.Record('RETRY', operation, attempt, size, error);
            await new Promise(resolve => setTimeout(resolve, 150 * 2 ** (attempt - 1)));
        }
    }
}

export async function writeOutput(directory: FileSystemDirectoryHandle, name: string, blob: Blob, trace?: OutputTrace, reopen?: (attempt: number) => Promise<FileSystemDirectoryHandle>) {
    let uncertain = false;
    let operation: string;
    await retryOutput(() => `${directory.name}/${name} · ${operation}`, async attempt => {
        let stream: FileSystemWritableFileStream;
        try {
            operation = 'validate output';
            if (!blob.size) throw new Error('Empty output');
            trace?.Record('WRITE', 'getFileHandle', attempt, blob.size);
            if (attempt > 1 && reopen) {
                operation = 'reopen chapter directory';
                directory = await reopen(attempt);
            }
            operation = 'getFileHandle';
            const file = await directory.getFileHandle(name, { create: true });
            if (uncertain) {
                operation = 'verify after close';
                if (await matches(file, blob)) {
                    trace?.Record('SAVED', operation, attempt, blob.size);
                    return;
                }
                uncertain = false;
            }
            operation = 'createWritable';
            stream = await file.createWritable();
            operation = 'write';
            await stream.write(blob);
            operation = 'close';
            uncertain = true;
            await stream.close();
            trace?.Record('SAVED', operation, attempt, blob.size);
        } catch (error) {
            await stream?.abort().catch(() => {});
            throw error;
        }
    }, trace, blob.size);
}
