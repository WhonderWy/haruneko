import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParseProxyConfig, ProxyURL, type ProxyConfig } from '../../../app/src/ProxyConfig';
import { ProxyManager } from './ProxyManager';
import { Initialize, Key } from './SettingsGlobal';
import { SettingsManager } from './SettingsManager';
import type { StorageController } from './StorageController';

const endpoint = { enabled: true, type: 'socks5', host: '127.0.0.1', port: 1080 } as const;

async function Fixture(enabled = true) {
    const storage = {
        LoadPersistent: vi.fn().mockResolvedValue({ [Key.ProxyEnabled]: enabled }),
        SavePersistent: vi.fn()
    };
    const settings = new SettingsManager(storage as unknown as StorageController);
    await Initialize(settings, []);
    const scope = settings.OpenScope();
    const configure = vi.fn<(config: ProxyConfig) => Promise<void>>().mockResolvedValue(undefined);
    const manager = new ProxyManager(scope, configure);
    return { scope, manager, configure };
}

describe('Proxy configuration', () => {
    it.each(['::1', '[::1]', '0:0:0:0:0:0:0:1'])('normalizes %s for both runtimes', host => {
        const config = ParseProxyConfig({ ...endpoint, host });
        expect(config).toEqual({ ...endpoint, host: '::1' });
        expect(config.enabled && ProxyURL(config)).toBe('socks5://[::1]:1080');
    });

    it.each(['', ' ', 'http://host', 'x@test', 'host:80', 'host/dir', 'host;direct://', '999.1.2.3', 'host..test', '[::1]:80', '0x7f000001'])('rejects invalid host "%s"', host => {
        expect(() => ParseProxyConfig({ ...endpoint, host })).toThrow();
    });

    it.each([0, 65536, 1.5, NaN, '1080'])('rejects invalid port %s', port => {
        expect(() => ParseProxyConfig({ ...endpoint, port })).toThrow();
    });

    it.each(['http', 'https', 'socks5'])('accepts %s and normalizes host casing', type => {
        expect(ParseProxyConfig({ ...endpoint, type, host: ' Proxy.Example ' })).toEqual({ ...endpoint, type, host: 'proxy.example' });
    });
});

describe('ProxyManager', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('applies stored settings before releasing requests and coalesces live changes', async () => {
        vi.useFakeTimers();
        const { scope, manager, configure } = await Fixture(false);
        await manager.Initialize();
        expect(configure).toHaveBeenCalledWith({ enabled: false });
        scope.Get(Key.ProxyEnabled).Value = true;
        scope.Get(Key.ProxyHost).Value = 'localhost';
        scope.Get(Key.ProxyPort).Value = 9000;
        const ready = vi.fn();
        const request = manager.EnsureReady().then(ready);
        await vi.advanceTimersByTimeAsync(200);
        expect(ready).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(100);
        await request;
        expect(configure).toHaveBeenCalledTimes(2);
        expect(configure).toHaveBeenLastCalledWith({ ...endpoint, host: 'localhost', port: 9000 });
        scope.Get(Key.ProxyEnabled).Value = false;
        await vi.advanceTimersByTimeAsync(300);
        expect(configure).toHaveBeenLastCalledWith({ enabled: false });
    });

    it('serializes slow updates and ignores superseded errors', async () => {
        vi.useFakeTimers();
        const { scope, manager, configure } = await Fixture();
        const first = Promise.withResolvers<void>();
        configure.mockReturnValueOnce(first.promise);
        const initialization = manager.Initialize();
        await vi.advanceTimersByTimeAsync(0);
        scope.Get(Key.ProxyType).Value = 'https';
        await vi.advanceTimersByTimeAsync(300);
        expect(configure).toHaveBeenCalledTimes(1);
        first.reject(new Error('stale'));
        await initialization;
        await manager.EnsureReady();
        expect(manager.Status.Value).toEqual({ state: 'ready', config: { ...endpoint, type: 'https' } });
    });

    it('keeps settings accessible and blocks downloads on failure until retry succeeds', async () => {
        const { manager, configure } = await Fixture();
        configure.mockRejectedValueOnce(new Error('permission denied'));
        await manager.Initialize();
        const run = vi.fn();
        await manager.RunDownload(run);
        expect(run).not.toHaveBeenCalled();
        await expect(manager.EnsureReady()).rejects.toThrow('permission denied');
        await manager.Apply();
        await manager.RunDownload(run);
        expect(run).toHaveBeenCalledOnce();
    });

    it('rejects invalid saved ports instead of clamping them to a different endpoint', async () => {
        const { manager, scope, configure } = await Fixture();
        scope.Get(Key.ProxyPort).Value = 65536;
        await manager.Initialize();
        expect(configure).not.toHaveBeenCalled();
        await expect(manager.EnsureReady()).rejects.toThrow('port');
    });

    it('waits for active downloads and pauses new work before switching routes', async () => {
        vi.useFakeTimers();
        const { manager, scope, configure } = await Fixture();
        await manager.Initialize();
        const active = Promise.withResolvers<void>();
        const task = manager.RunDownload(() => active.promise);
        scope.Get(Key.ProxyHost).Value = 'vpn.example';
        await vi.advanceTimersByTimeAsync(500);
        expect(configure).toHaveBeenCalledTimes(1);
        expect(manager.Status.Value).toEqual({ state: 'waiting', config: endpoint });
        const next = vi.fn();
        await manager.RunDownload(next);
        expect(next).not.toHaveBeenCalled();
        active.resolve();
        await task;
        await vi.advanceTimersByTimeAsync(300);
        expect(configure).toHaveBeenLastCalledWith({ ...endpoint, host: 'vpn.example' });
        await manager.RunDownload(next);
        expect(next).toHaveBeenCalledOnce();
    });

    it('only probes an enabled route and reports HTTP errors', async () => {
        const { manager, scope } = await Fixture(false);
        const probe = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, status: 503 });
        vi.stubGlobal('fetch', probe);
        await manager.Initialize();
        await expect(manager.Test()).rejects.toThrow();
        expect(probe).not.toHaveBeenCalled();
        scope.Get(Key.ProxyEnabled).Value = true;
        await manager.Apply();
        expect(await manager.Test()).toBeGreaterThanOrEqual(0);
        expect(probe).toHaveBeenCalledWith('https://app.hakuneko.download/', expect.objectContaining({
            method: 'HEAD', credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal)
        }));
        await expect(manager.Test()).rejects.toThrow('503');
    });
});
