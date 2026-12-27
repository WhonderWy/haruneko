import { lstat, realpath, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

export function outputPath(root: string, segments: string[]) {
    if (!path.isAbsolute(root) || !Array.isArray(segments) || segments.some(s => typeof s !== 'string' || !s || s === '.' || s === '..' || /[\\/:\0]/.test(s))) {
        throw new Error('Invalid download path');
    }
    return path.join(root, ...segments);
}

// Only hand directories to the desktop opener. In particular, opening an
// archive should never launch the associated application or execute a file.
export async function outputFolder(root: string, segments: string[]) {
    const output = outputPath(root, segments);
    const info = await lstat(output);
    if (!info.isDirectory() && !info.isFile()) throw new Error('Invalid download target');
    const folder = await realpath(info.isDirectory() ? output : path.dirname(output));
    const relative = path.relative(await realpath(root), folder);
    if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..' || !(await lstat(folder)).isDirectory()) {
        throw new Error('Invalid download folder');
    }
    return folder;
}

// Verify the transient, randomly named file created through the user's
// directory handle. Never accept arbitrary filenames or follow symlinks.
export async function verifyFolder(root: string, marker: string) {
    if (!root || typeof marker !== 'string' || !/^haruneko-[0-9a-f-]{36}\.tmp$/.test(marker)) return '';
    const info = await lstat(outputPath(root, [marker])).catch(() => undefined);
    return info?.isFile() && info.size === 0 ? root : '';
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
