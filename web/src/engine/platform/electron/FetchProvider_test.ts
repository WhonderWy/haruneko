import { vi, describe, it, expect, afterEach } from 'vitest';
import { Channels } from '../../../../../app/electron/src/ipc/InterProcessCommunicationChannels';
import type { FeatureFlags } from '../../FeatureFlags';
import FetchProvider from './FetchProvider';

class TestFixture {

    public readonly MockIpcRenderer = {
        supportsProxyConfig: true,
        invoke: vi.fn(),
    };

    constructor(sessionCookies: CookieList = []) {
        globalThis.Request = null;
        globalThis.ipcRenderer = this.MockIpcRenderer as unknown as Electron.IpcRenderer;
        this.MockIpcRenderer.invoke.mockImplementation((channel, _) => channel === Channels.FetchProvider.GetSessionCookies ? Promise.resolve(sessionCookies) : Promise.resolve());
    }

    public CreateTestee() {
        return new FetchProvider();
    }
}

describe('FetchProvider', () => {
    it('preserves the HTTP status before trying to parse error pages', async () => {
        const provider = new TestFixture().CreateTestee();
        vi.spyOn(provider, 'Fetch').mockResolvedValue(new Response('Missing', { status: 404 }));
        await expect(provider.FetchHTML(null)).rejects.toMatchObject({ status: 404 });
        await expect(provider.FetchJSON(null)).rejects.toMatchObject({ status: 404 });
    });

    describe('ConfigureProxy', () => {
        it('sends a typed route over IPC', async () => {
            const fixture = new TestFixture();
            const config = { enabled: true, type: 'socks5', host: 'localhost', port: 1080 } as const;
            await fixture.CreateTestee().ConfigureProxy(config);
            expect(fixture.MockIpcRenderer.invoke).toHaveBeenCalledWith(Channels.RemoteBrowserWindowController.SetProxy, config);
        });

        it('allows older clients to run with the proxy off and reports unsupported proxy settings', async () => {
            const fixture = new TestFixture();
            const provider = fixture.CreateTestee();
            fixture.MockIpcRenderer.supportsProxyConfig = false;
            await provider.ConfigureProxy({ enabled: false });
            await expect(provider.ConfigureProxy({ enabled: true, type: 'socks5', host: 'localhost', port: 1080 })).rejects.toThrow('Update');
            expect(fixture.MockIpcRenderer.invoke).not.toHaveBeenCalled();
            fixture.MockIpcRenderer.supportsProxyConfig = true;
            fixture.MockIpcRenderer.invoke.mockRejectedValue(new Error('reset failed'));
            await expect(provider.ConfigureProxy({ enabled: false })).rejects.toThrow('reset failed');
        });
    });

    describe('Initialize', () => {

        it('Should invoke initialize via IPC', () => {
            const fixture = new TestFixture();
            const testee = fixture.CreateTestee();
            testee.Initialize({} as FeatureFlags);
            expect(fixture.MockIpcRenderer.invoke).toHaveBeenCalledTimes(1);
            expect(fixture.MockIpcRenderer.invoke).toHaveBeenCalledWith(Channels.FetchProvider.Initialize, 'X-FetchAPI-');
        });

        it('Should replace the global Request type', () => {
            const testee = new TestFixture().CreateTestee();
            expect(globalThis.Request).toBeNull();
            testee.Initialize({} as FeatureFlags);
            expect(globalThis.Request.name).toBe('FetchConcealedRequest');
        });
    });

    describe('Request', () => {

        it('Should only expose explicit HTTP(S) referrers', () => {
            new TestFixture().CreateTestee().Initialize({} as FeatureFlags);
            expect(new Request('https://comic-walker.com/').referrer).toBeUndefined();
            expect(new Request('https://comic-walker.com/', { referrer: 'about:client' }).referrer).toBeUndefined();
            expect(new Request('https://comic-walker.com/', { referrer: 'https://example.com/page' }).referrer).toBe('https://example.com/page');
        });

        it('Should add prefix for unsupported fetch API headers', async () => {
            new TestFixture().CreateTestee().Initialize({} as FeatureFlags);
            const request = new Request('http://hakuneko.app/', {
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'UserAgent',
                    'Referer': 'protocol://domain',
                    'Cookie': 'user=abc; pass=123',
                    'Origin': 'protocol://origin',
                    'Host': 'domain'
                }
            });

            expect(request.headers.get('Content-Type')).toBe('application/json');
            expect(request.headers.has('X-FetchAPI-Content-Type')).toBeFalsy();
            expect(request.headers.has('User-Agent')).toBeFalsy();
            expect(request.headers.get('X-FetchAPI-User-Agent')).toBe('UserAgent');
            expect(request.headers.has('Referer')).toBeFalsy();
            expect(request.headers.get('X-FetchAPI-Referer')).toBe('protocol://domain');
            expect(request.headers.has('Cookie')).toBeFalsy();
            expect(request.headers.get('X-FetchAPI-Cookie')).toBe('user=abc; pass=123');
            expect(request.headers.has('Origin')).toBeFalsy();
            expect(request.headers.get('X-FetchAPI-Origin')).toBe('protocol://origin');
            expect(request.headers.has('Host')).toBeFalsy();
            expect(request.headers.get('X-FetchAPI-Host')).toBe('domain');
        });
    });

    describe('Fetch', () => {
        afterEach(() => vi.restoreAllMocks());

        it('preserves the HTTP status and Retry-After for download scheduling', async () => {
            const provider = new TestFixture().CreateTestee();
            provider.Initialize({} as FeatureFlags);
            vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
            await expect(provider.Fetch(new Request('https://example.org/chapter'))).rejects.toMatchObject({ status: 429, retryAfter: '120' });
        });

        it('Should passthru GET to native fetch', async () => {
            const fixture = new TestFixture();
            const testee = fixture.CreateTestee();
            testee.Initialize({} as FeatureFlags);
            const request = new Request('https://postman-echo.com/get', {
                headers: {
                    'User-Agent': 'HakuNeko',
                    'Referer': 'http://hakuneko.app/'
                }
            });

            const response = new Response('GET');
            const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
            expect(await testee.Fetch(request)).toBe(response);
            expect(fetch).toHaveBeenCalledExactlyOnceWith(request);
        });

        it('Should passthru POST to native fetch', async () => {
            const fixture = new TestFixture();
            const testee = fixture.CreateTestee();
            testee.Initialize({} as FeatureFlags);
            const request = new Request('https://postman-echo.com/post', {
                method: 'POST',
                body: JSON.stringify({ a: 1, b: 2 }),
                headers: {
                    'User-Agent': 'HakuNeko',
                    'Referer': 'http://hakuneko.app/',
                    'Content-Type': 'application/json'
                }
            });

            const response = new Response('POST');
            const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
            expect(await testee.Fetch(request)).toBe(response);
            expect(fetch).toHaveBeenCalledExactlyOnceWith(request);
        });
    });
});
