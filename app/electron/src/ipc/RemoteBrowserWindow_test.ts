import { vi, describe, it, expect } from 'vitest';
import type { IPC } from './InterProcessCommunication';
import { Channels } from './InterProcessCommunicationChannels';
import { RemoteBrowserWindowController } from './RemoteBrowserWindow';
import { BrowserWindow, session } from 'electron';

vi.mock('electron', () => ({
    session: { defaultSession: { setProxy: vi.fn(), closeAllConnections: vi.fn() } },
    BrowserWindow: { fromId: vi.fn() }
}));

class TestFixture {

    public readonly mockIPC = {
        Handle: vi.fn(),
    } as unknown as IPC;

    public CreatTestee(): RemoteBrowserWindowController {
        return new RemoteBrowserWindowController(this.mockIPC);
    }
}

describe('RemoteBrowserWindowController', () => {
    describe('LoadURL', () => {
        function Handler() {
            const Handle = vi.fn();
            new RemoteBrowserWindowController({ Handle } as unknown as IPC);
            return Handle.mock.calls.find(([channel]) => channel === Channels.RemoteBrowserWindowController.LoadURL)![1] as (windowID: number, url: string, options: string) => Promise<void>;
        }

        function MockWindow() {
            const loadURL = vi.fn().mockResolvedValue(undefined);
            vi.mocked(BrowserWindow.fromId).mockReturnValue({ loadURL } as unknown as BrowserWindow);
            return loadURL;
        }

        it('removes synthetic and invalid referrers before loading', async () => {
            const loadURL = MockWindow();
            const load = Handler();
            for (const httpReferrer of [undefined, '', 'about:client', 'about:blank', '/relative', 'javascript:alert(1)']) {
                await load(1, 'https://comic-walker.com/', JSON.stringify({ userAgent: 'Test', httpReferrer }));
                const options = loadURL.mock.lastCall![1];
                expect(options).toEqual({ userAgent: 'Test' });
                expect(options).not.toHaveProperty('httpReferrer');
            }
        });

        it('forwards valid HTTP(S) referrers', async () => {
            const loadURL = MockWindow();
            const load = Handler();
            await load(1, 'https://comic-walker.com/', JSON.stringify({ httpReferrer: 'https://example.com/page' }));
            expect(loadURL).toHaveBeenLastCalledWith('https://comic-walker.com/', { httpReferrer: 'https://example.com/page' });
            await load(1, 'http://example.com/', JSON.stringify({ httpReferrer: 'http://example.org' }));
            expect(loadURL).toHaveBeenLastCalledWith('http://example.com/', { httpReferrer: 'http://example.org/' });
        });
    });

    describe('SetProxy', () => {
        function Handler() {
            vi.clearAllMocks();
            const Handle = vi.fn();
            new RemoteBrowserWindowController({ Handle } as unknown as IPC);
            return Handle.mock.calls.find(([channel]) => channel === Channels.RemoteBrowserWindowController.SetProxy)![1] as (input: unknown) => Promise<void>;
        }

        it('preserves system settings at startup and drains connections only on route changes', async () => {
            const set = Handler();
            const client = session.defaultSession;
            await set({ enabled: false });
            expect(client.setProxy).not.toHaveBeenCalled();
            const config = { enabled: true, type: 'socks5', host: '::1', port: 1080 };
            await set(config);
            await set(config);
            expect(client.setProxy).toHaveBeenCalledExactlyOnceWith({ mode: 'fixed_servers', proxyRules: 'socks5://[::1]:1080' });
            expect(client.closeAllConnections).toHaveBeenCalledOnce();
            await set({ enabled: false });
            expect(client.setProxy).toHaveBeenLastCalledWith({ mode: 'system' });
            expect(client.closeAllConnections).toHaveBeenCalledTimes(2);
        });

        it('rejects malformed configuration before touching the session', async () => {
            const set = Handler();
            const config = { enabled: true, type: 'socks5', host: 'localhost', port: 1080 };
            for (const invalid of [null, {}, { enabled: 'false' }, { ...config, type: 'file' }, { ...config, host: 'bad/path' }, { ...config, port: 0 }]) {
                await expect(set(invalid)).rejects.toThrow();
            }
            expect(session.defaultSession.setProxy).not.toHaveBeenCalled();
        });
    });

    describe('CloseWindow', () => {
        function Handler() {
            vi.clearAllMocks();
            const Handle = vi.fn();
            new RemoteBrowserWindowController({ Handle } as unknown as IPC);
            return Handle.mock.calls.find(([channel]) => channel === Channels.RemoteBrowserWindowController.CloseWindow)![1] as (windowID: number) => Promise<void>;
        }

        function MockWindow(destroyed = false) {
            const detach = vi.fn();
            const removeAllListeners = vi.fn();
            const destroy = vi.fn();
            vi.mocked(BrowserWindow.fromId).mockReturnValue({
                isDestroyed: () => destroyed,
                webContents: { debugger: { isAttached: () => !destroyed, detach } },
                removeAllListeners,
                destroy,
            } as unknown as BrowserWindow);
            return { detach, removeAllListeners, destroy };
        }

        it('resolves when the window is already gone', async () => {
            vi.mocked(BrowserWindow.fromId).mockReturnValue(undefined as unknown as BrowserWindow);
            await expect(Handler()(400)).resolves.toBeUndefined();
        });

        it('destaches and destroys a live window', async () => {
            const { detach, removeAllListeners, destroy } = MockWindow();
            await Handler()(400);
            expect(detach).toHaveBeenCalledOnce();
            expect(removeAllListeners).toHaveBeenCalledOnce();
            expect(destroy).toHaveBeenCalledOnce();
        });

        it('does nothing for an already destroyed window', async () => {
            const { detach, removeAllListeners, destroy } = MockWindow(true);
            await Handler()(400);
            expect(detach).not.toHaveBeenCalled();
            expect(removeAllListeners).not.toHaveBeenCalled();
            expect(destroy).not.toHaveBeenCalled();
        });
    });

    describe('Constructor', () => {

        it('Should subscribe to IPC events', () => {
            const fixture = new TestFixture();
            const testee = fixture.CreatTestee();
            expect(testee).toBeDefined();
            expect(fixture.mockIPC.Handle).toHaveBeenCalledTimes(7);
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.OpenWindow, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.CloseWindow, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.SetVisibility, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.ExecuteScript, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.SendDebugCommand, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.LoadURL, expect.anything());
            expect(fixture.mockIPC.Handle).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.SetProxy, expect.anything());
        });
    });
});
