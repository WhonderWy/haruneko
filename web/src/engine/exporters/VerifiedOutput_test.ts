import { describe, expect, it, vi } from 'vitest';
import { withDestination, writeImage, writeOutput } from './VerifiedOutput';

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
        await writeOutput(directory, '01.png', data);
        expect(open).toHaveBeenCalledTimes(3);
        expect(stream.write).toHaveBeenCalledTimes(2);
        expect(file.getFile).toHaveBeenCalledOnce();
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
        await expect(writeOutput(directory, '01.png', data)).rejects.toThrow(/chapter\/01.png · createWritable · attempt 4 · InvalidStateError/);
        expect(file.createWritable).toHaveBeenCalledTimes(4);
    });

    it('shares four write slots across image directories', async () => {
        const gate = Promise.withResolvers<void>();
        const folders = [mount(), mount()];
        let active = 0;
        let peak = 0;
        const jobs = Array.from({ length: 12 }, (_, i) => {
            const { directory, data } = folders[i % 2];
            return writeImage(directory, async () => {
                peak = Math.max(peak, ++active);
                await gate.promise;
                active--;
                return { name: `${i}.png`, data };
            });
        });
        try { await vi.waitFor(() => expect(peak).toBe(4)); }
        finally { gate.resolve(); await Promise.all(jobs); }
        expect(peak).toBe(4);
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
