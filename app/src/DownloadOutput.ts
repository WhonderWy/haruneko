import { realpath, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

export function outputPath(root: string, segments: string[]) {
    if (!path.isAbsolute(root) || !Array.isArray(segments) || segments.some(s => typeof s !== 'string' || !s || s === '.' || s === '..' || /[\\/:\0]/.test(s))) {
        throw new Error('Invalid download path');
    }
    return path.join(root, ...segments);
}

export async function downloadOutput(root: string, command: string, segments: string[]) {
    const output = outputPath(root, segments);
    if (command) {
        // The desktop user supplies the only permitted executable outside the web renderer.
        const executable = process.env.HARUNEKO_POST_DOWNLOAD;
        if (!executable || !path.isAbsolute(executable) || command !== executable || !segments.length) {
            throw new Error('Post Command must match the absolute path in HARUNEKO_POST_DOWNLOAD');
        }
        const relative = path.relative(await realpath(root), await realpath(output));
        if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') throw new Error('Output is outside the download directory');
        await promisify(execFile)(executable, [output], { timeout: 60000, shell: false });
    }
    const { bavail, bsize } = await statfs(root);
    return bavail * bsize;
}
