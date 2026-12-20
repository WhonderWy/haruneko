import { afterEach, expect, it, vi } from 'vitest';
import { Channels, IPC } from './InterProcessCommunication';

afterEach(() => vi.unstubAllGlobals());

it('keeps the extension response channel open and restricts disk access to the app tab', async () => {
    const addListener = vi.fn();
    const getFrame = vi.fn(async () => ({ documentId: 'app' }));
    vi.stubGlobal('chrome', { runtime: { onMessage: { addListener } }, webNavigation: { getFrame } });
    const ipc = new IPC();
    const origin = 'https://localhost:5000';
    ipc.SetTabId(12, origin);
    const channel = Channels.RemoteProcedureCallContract.Output;
    const handler = vi.fn(async () => 1024);
    ipc.Handle(channel, handler);
    const listener = addListener.mock.calls[0][0];
    const message = { channel, parameters: ['/downloads', '', []] };
    const invoke = (sender: chrome.runtime.MessageSender) => new Promise(resolve => {
        expect(listener(message, { origin, frameId: 0, ...sender }, resolve)).toBe(true);
    });
    for (const sender of [{ frameId: 1 }, { documentId: 'other' }, { documentId: 'app', origin: 'https://example.org' }, {}]) {
        expect(await invoke(sender)).toEqual({ error: expect.stringContaining('main application window') });
    }
    expect(handler).not.toHaveBeenCalled();
    expect(await invoke({ tab: { id: 12 } as chrome.tabs.Tab })).toBe(1024);
    expect(await invoke({ documentId: 'app' })).toBe(1024);
    expect(getFrame).toHaveBeenCalledWith({ tabId: 12, frameId: 0 });
});
