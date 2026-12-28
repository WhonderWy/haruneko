import { Observable } from './Observable';
import type { Directory, DirectoryPath } from './SettingsManager';
import type { IRemoteProcedureCallContract } from './platform/RemoteProcedureCallContract';

// The browser handle owns write access. A path from an earlier session or
// supplied by a user is only a hint until both APIs see the same marker.
export class MediaFolder {
    public readonly Path = new Observable('');
    private generation = 0;

    constructor(public readonly Directory: Directory, private hint: DirectoryPath,
        private desktop: Pick<IRemoteProcedureCallContract, 'VerifyFolder' | 'ShowItemInFolder'>) {
        Directory.Subscribe(() => {
            this.hint.Value = '';
            void this.Verify();
        });
    }

    public async OpenFolders(folders: string[][], confirm: (count: number) => boolean) {
        const root = await this.Resolve();
        if (!root) throw new Error('Verify the desktop download folder in Settings first.');
        if (folders.length > 5 && !confirm(folders.length)) return;
        const errors: string[] = [];
        for (const parts of folders) {
            try { await this.desktop.ShowItemInFolder(root, ...parts); }
            catch (error) { errors.push(`${parts.join('/')}: ${error}`); }
        }
        if (errors.length) throw new Error(`Could not open ${errors.length} folders:\n${errors.slice(0, 5).join('\n')}`);
    }

    public async Verify(candidate = this.hint.Value) {
        const generation = ++this.generation;
        this.Path.Value = '';
        const handle = this.Directory.Value as FileSystemDirectoryHandle & { path?: string };
        if (!handle) return false;
        try {
            if (await handle.queryPermission({ mode: 'readwrite' }) !== 'granted') return false;
            const name = `haruneko-${crypto.randomUUID()}.tmp`;
            const marker = await handle.getFileHandle(name, { create: true });
            let root = handle.path || candidate;
            try {
                const file = await marker.getFile() as File & { path?: string };
                const path = file.path || globalThis.ipcRenderer?.pathForFile?.(file);
                if (path?.endsWith(name)) root = path.slice(0, -name.length);
                root = await this.desktop.VerifyFolder(root || '', name);
                if (!root || typeof root !== 'string') return false;
            } finally {
                if (await marker.isSameEntry(await handle.getFileHandle(name))) await handle.removeEntry(name);
            }
            if (generation !== this.generation || handle !== this.Directory.Value) return false;
            this.hint.Value = this.Path.Value = root;
            return true;
        } catch {
            return false;
        }
    }

    public async Resolve() {
        const handle = this.Directory.Value;
        const generation = this.generation;
        if (!handle || !this.Path.Value) return '';
        const permission = await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
        if (generation !== this.generation || handle !== this.Directory.Value) return '';
        if (permission !== 'granted') this.Path.Value = '';
        return this.Path.Value;
    }
}
