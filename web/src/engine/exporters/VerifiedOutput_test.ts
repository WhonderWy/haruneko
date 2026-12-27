import { describe, expect, it, vi } from 'vitest';
import { withDestination, writeOutput } from './VerifiedOutput';
import { ImageDirectoryExporter } from './ImageDirectoryExporter';
import { FilesystemLog, OutputTrace } from './FilesystemLog';
import type { StorageController } from '../StorageController';

function mount() {
    const data = new Blob(['page']);
    const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => {}) };
    const file = { getFile: vi.fn(async () => data), createWritable: vi.fn(async () => stream) };
    const open = vi.fn(async () => file);
    const directory = { name: 'chapter', getFileHandle: open } as unknown as FileSystemDirectoryHandle;
    return { data, stream, file, open, directory };
}

describe('network directory exports', () => {
    const changed = new DOMException('state had changed since it was read from disk', 'InvalidStateError');

    it('reopens after a transient error and avoids rewriting a successfully committed image', async () => {
        const { stream, data, open, directory, file } = mount();
        stream.write.mockRejectedValueOnce(changed);
        stream.close.mockRejectedValueOnce(changed);
        const log = new FilesystemLog();
        const trace = new OutputTrace(log, '/mnt/manga/', ['第1話', '01.png']);
        await writeOutput(directory, '01.png', data, trace);
        const rows = log.Recent();
        expect(rows.map(row => row.event)).toEqual(['SAVED', 'WRITE', 'RETRY', 'WRITE', 'RETRY', 'WRITE']);
        expect(rows[0]).toMatchObject({ path: '/mnt/manga/第1話/01.png', relative: false, componentBytes: [3, 5, 7, 6],
            operation: 'verify after close', attempt: 3, size: data.size });
        expect(rows[2].error).toContain('InvalidStateError');
        expect(open).toHaveBeenCalledTimes(3);
        expect(stream.write).toHaveBeenCalledTimes(2);
        expect(file.getFile).toHaveBeenCalledOnce();
    });

    it('rechecks a short read after an uncertain close before declaring success', async () => {
        const { stream, data, directory, file } = mount();
        stream.close.mockRejectedValueOnce(changed);
        const short = new Blob(['page']);
        vi.spyOn(short, 'slice').mockReturnValue(new Blob(['pa']));
        file.getFile.mockResolvedValueOnce(short);
        await writeOutput(directory, '01.png', data);
        expect(file.getFile).toHaveBeenCalledTimes(2);
        expect(stream.write).toHaveBeenCalledOnce();
    });

    it('rewrites a mismatched commit even when the existing file has the same size', async () => {
        const { stream, data, directory, file } = mount();
        stream.close.mockRejectedValueOnce(changed);
        file.getFile.mockResolvedValueOnce(new Blob(['oops']));
        await writeOutput(directory, '01.png', data);
        expect(stream.write).toHaveBeenCalledTimes(2);
    });

    it('bounds retries and reports the failed operation and filename', async () => {
        const { data, directory, file } = mount();
        file.createWritable.mockRejectedValue(changed);
        const log = new FilesystemLog();
        const trace = new OutputTrace(log, '', ['chapter', '01.png']);
        await expect(writeOutput(directory, '01.png', data, trace)).rejects.toThrow(/chapter\/01.png · createWritable · attempt 4 · InvalidStateError/);
        expect(log.Recent()[0]).toMatchObject({ path: 'chapter/01.png', relative: true, event: 'ERROR', attempt: 4 });
        expect(file.createWritable).toHaveBeenCalledTimes(4);
    });

    it('keeps only recent session events and preserves Windows path separators', () => {
        const log = new FilesystemLog();
        const trace = new OutputTrace(log, '\\\\server\\media').Child('series').Child('chapter.cbz');
        for (let i = 1; i <= 2001; i++) trace.Record('WRITE', 'write', i);
        const rows = log.Recent();
        expect(rows).toHaveLength(2000);
        expect(rows[0]).toMatchObject({ attempt: 2001, path: '\\\\server\\media\\series\\chapter.cbz' });
        expect(rows.at(-1).attempt).toBe(2);
    });

    it('keeps each image directory within one write slot, including while closing files', async () => {
        const gate = Promise.withResolvers<void>();
        const { directory, data, stream, open } = mount();
        stream.close.mockReturnValueOnce(gate.promise);
        const load = vi.fn(async () => data);
        const exporter = new ImageDirectoryExporter({ LoadTemporary: load } as unknown as StorageController);
        const parent = { getDirectoryHandle: async () => directory } as unknown as FileSystemDirectoryHandle;
        const saving = exporter.Export(new Map(Array.from({ length: 5 }, (_, i) => [i, String(i)])), parent, 'chapter');
        await vi.waitFor(() => expect(stream.close).toHaveBeenCalledOnce());
        expect(open).toHaveBeenCalledOnce();
        expect(load).toHaveBeenCalledTimes(4);
        gate.resolve();
        await saving;
        expect(open.mock.calls).toEqual([1, 2, 3, 4, 5].map(n => [`${n}.bin`, { create: true }]));
        expect(stream.close).toHaveBeenCalledTimes(5);
    });

    it('refreshes stale directory handles without replaying earlier pages', async () => {
        const first = mount();
        const fresh = mount();
        first.open.mockResolvedValueOnce(first.file).mockRejectedValueOnce(changed);
        const open = vi.fn().mockRejectedValueOnce(changed).mockResolvedValueOnce(first.directory).mockResolvedValue(fresh.directory);
        const load = vi.fn(async () => first.data).mockRejectedValueOnce(changed);
        const exporter = new ImageDirectoryExporter({ LoadTemporary: load } as unknown as StorageController);
        await exporter.Export(new Map([[0, 'a'], [1, 'b'], [2, 'c']]), { getDirectoryHandle: open } as unknown as FileSystemDirectoryHandle, 'chapter');
        expect(first.stream.close).toHaveBeenCalledOnce();
        expect(fresh.open.mock.calls).toEqual([['2.bin', { create: true }], ['3.bin', { create: true }]]);
        expect(open).toHaveBeenCalledTimes(3);
    });

    it('serializes identical destinations and releases them after failure', async () => {
        const gate = Promise.withResolvers<void>();
        const next = vi.fn(async () => {});
        const first = withDestination('a', () => gate.promise);
        const second = withDestination('a', next);
        await withDestination('b', async () => {});
        expect(next).not.toHaveBeenCalled();
        gate.reject(new Error('write failed'));
        await expect(first).rejects.toThrow('write failed');
        await second;
        expect(next).toHaveBeenCalledOnce();
    });
});
