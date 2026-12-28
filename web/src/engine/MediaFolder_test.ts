import { expect, it, vi } from 'vitest';
import { MediaFolder } from './MediaFolder';
import { Directory, DirectoryPath } from './SettingsManager';

function fixture(path?: string) {
    const marker = { getFile: vi.fn(async () => ({})), isSameEntry: vi.fn(async () => true) };
    const handle = {
        path, queryPermission: vi.fn(async () => 'granted'),
        getFileHandle: vi.fn(async () => marker), removeEntry: vi.fn()
    };
    const directory = new Directory('test', null, null, handle as unknown as FileSystemDirectoryHandle);
    const hint = new DirectoryPath('hint', null, null, '/old');
    const desktop = { VerifyFolder: vi.fn(async (root: string): Promise<string> => root === '/new' ? root : ''),
        ShowItemInFolder: vi.fn(async () => {}) };
    const folder = new MediaFolder(directory, hint, desktop);
    return { handle, folder, hint, desktop, directory };
}

it('opens five folders immediately and requires confirmation before opening six', async () => {
    const { folder, desktop } = fixture('/new');
    await folder.Verify();
    const confirm = vi.fn(() => false);
    const parts = Array.from({ length: 6 }, (_, i) => ['Website', `Series ${i}`]);
    await folder.OpenFolders(parts.slice(0, 5), confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect(desktop.ShowItemInFolder).toHaveBeenCalledTimes(5);
    desktop.ShowItemInFolder.mockClear();
    await folder.OpenFolders(parts, confirm);
    expect(confirm).toHaveBeenCalledWith(6);
    expect(desktop.ShowItemInFolder).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await folder.OpenFolders(parts, confirm);
    expect(desktop.ShowItemInFolder).toHaveBeenCalledTimes(6);
    expect(desktop.ShowItemInFolder).toHaveBeenLastCalledWith('/new', 'Website', 'Series 5');
});

it('rejects stale directory hints, cleans up the marker and invalidates verified paths on permission loss', async () => {
    const { handle, folder, hint, desktop } = fixture();
    expect(await folder.Verify()).toBe(false);
    expect(await folder.Resolve()).toBe('');
    expect(handle.removeEntry).toHaveBeenCalledWith(desktop.VerifyFolder.mock.calls[0].at(-1));
    expect(await folder.Verify('/new')).toBe(true);
    expect(hint.Value).toBe('/new');
    expect(await folder.Resolve()).toBe('/new');
    handle.queryPermission.mockResolvedValue('denied');
    expect(await folder.Resolve()).toBe('');
    expect(await folder.Verify()).toBe(false);
    expect(handle.removeEntry).toHaveBeenCalledTimes(2);
});

it('uses a native path when available and drops the mapping when the folder changes', async () => {
    const { folder, hint, directory } = fixture('/new');
    expect(await folder.Verify()).toBe(true);
    expect(await folder.Resolve()).toBe('/new');
    directory.Value = null;
    expect(hint.Value).toBe('');
    expect(await folder.Resolve()).toBe('');
});

it('ignores verification that finishes after the user selects another folder', async () => {
    const { folder, directory, hint, desktop } = fixture('/new');
    const pending = Promise.withResolvers<string>();
    desktop.VerifyFolder.mockReturnValueOnce(pending.promise);
    const first = folder.Verify();
    await vi.waitFor(() => expect(desktop.VerifyFolder).toHaveBeenCalledTimes(1));
    directory.Value = null;
    pending.resolve('/new');
    expect(await first).toBe(false);
    expect(hint.Value).toBe('');
    expect(await folder.Resolve()).toBe('');
});

it('uses a desktop-discovered folder only after marker verification', async () => {
    const { folder, hint, desktop, handle } = fixture();
    hint.Value = '';
    desktop.VerifyFolder.mockResolvedValueOnce('/discovered');
    expect(await folder.Verify()).toBe(true);
    expect(await folder.Resolve()).toBe('/discovered');
    expect(handle.removeEntry).toHaveBeenCalledTimes(1);
    expect(hint.Value).toBe('/discovered');
});
