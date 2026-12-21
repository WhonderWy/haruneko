import { afterEach, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { downloadOutput, outputPath, verifyFolder } from '../../src/DownloadOutput';

afterEach(() => vi.unstubAllEnvs());

it('verifies only empty marker files in the selected desktop folder', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'haruneko-folder-'));
    const marker = `haruneko-${crypto.randomUUID()}.tmp`;
    try {
        await writeFile(path.join(root, marker), '');
        expect(await verifyFolder(root, marker)).toBe(root);
        expect(await verifyFolder(root, '../' + marker)).toBe('');
        expect(await verifyFolder(tmpdir(), marker)).toBe('');
        expect(await verifyFolder('', marker)).toBe('');
        await writeFile(path.join(root, marker), 'unrelated');
        expect(await verifyFolder(root, marker)).toBe('');
    } finally {
        await rm(root, { recursive: true });
    }
});

it('checks real free space and preserves individual filename segments', async () => {
    expect(await downloadOutput(tmpdir(), '', [])).toBeGreaterThanOrEqual(0);
    expect(outputPath(tmpdir(), ['Series', 'Ch 1.cbz'])).toBe(path.join(tmpdir(), 'Series', 'Ch 1.cbz'));
    expect(() => outputPath('.', [])).toThrow();
    for (const part of ['..', '', 'a/b', 'a\\b', 'a:b']) expect(() => outputPath(tmpdir(), [part])).toThrow();
});

it('rejects commands outside the desktop configuration', async () => {
    const allowed = path.join(tmpdir(), 'allowed');
    vi.stubEnv('HARUNEKO_POST_DOWNLOAD', allowed);
    await expect(downloadOutput(tmpdir(), 'untrusted', ['chapter'])).rejects.toThrow('HARUNEKO_POST_DOWNLOAD');
    await expect(downloadOutput(tmpdir(), allowed, [])).rejects.toThrow('HARUNEKO_POST_DOWNLOAD');
});
