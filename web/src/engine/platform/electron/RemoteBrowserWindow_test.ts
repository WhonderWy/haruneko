import { vi, describe, it, expect, beforeEach } from 'vitest';
import { Channels } from '../../../../../app/electron/src/ipc/InterProcessCommunicationChannels';
import RemoteBrowserWindow from './RemoteBrowserWindow';

const invoke = vi.fn();

function LoadOptions() {
    const call = invoke.mock.calls.find(([channel]) => channel === Channels.RemoteBrowserWindowController.LoadURL);
    return JSON.parse(call![3]) as Record<string, unknown>;
}

describe('RemoteBrowserWindow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        globalThis.ipcRenderer = {
            on: vi.fn(),
            invoke,
        } as unknown as Electron.IpcRenderer;
        invoke.mockImplementation((channel: string) => {
            if (channel === Channels.RemoteBrowserWindowController.OpenWindow) return Promise.resolve(42);
            return Promise.resolve();
        });
    });

    it('does not forward the default about:client referrer', async () => {
        const request = new Request('https://comic-walker.com/');
        expect(request.referrer).toBe('about:client');
        await new RemoteBrowserWindow().Open(request);
        expect(LoadOptions()).not.toHaveProperty('httpReferrer');
    });

    it('forwards a valid explicit referrer', async () => {
        const request = new Request('https://comic-walker.com/', { referrer: 'https://example.com/page' });
        await new RemoteBrowserWindow().Open(request);
        expect(LoadOptions().httpReferrer).toBe('https://example.com/page');
    });

    it('only sends CloseWindow once', async () => {
        const window = new RemoteBrowserWindow();
        await window.Open(new Request('https://comic-walker.com/'));
        await window.Close();
        await window.Close();
        expect(invoke).toHaveBeenCalledTimes(3);
        expect(invoke).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.CloseWindow, 42);
    });

    it('closes the window and rejects when loading fails', async () => {
        invoke.mockImplementation((channel: string) => {
            if (channel === Channels.RemoteBrowserWindowController.OpenWindow) return Promise.resolve(42);
            if (channel === Channels.RemoteBrowserWindowController.LoadURL) return Promise.reject(new Error('load failed'));
            return Promise.resolve();
        });
        const window = new RemoteBrowserWindow();
        await expect(window.Open(new Request('https://comic-walker.com/'))).rejects.toThrow('load failed');
        expect(invoke).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.CloseWindow, 42);
    });
});
