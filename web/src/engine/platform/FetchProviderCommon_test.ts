import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FetchProvider } from './FetchProviderCommon';
import { FetchConcealedRequest } from './FetchConcealedRequest';
import { Observable } from '../Observable';
import type { FeatureFlags } from '../FeatureFlags';
import type { ProxyConfig } from '../../../../app/src/ProxyConfig';

const state = vi.hoisted(() => ({ window: null as ReturnType<typeof CreateMockWindow> | null }));

vi.mock('./RemoteBrowserWindow', () => ({
    CreateRemoteBrowserWindow: () => state.window
}));

function CreateMockWindow() {
    return {
        DOMReady: new Observable<void, unknown>(undefined),
        BeforeWindowNavigate: new Observable<URL, unknown>(undefined),
        BeforeFrameNavigate: new Observable<URL, unknown>(undefined),
        Open: vi.fn().mockRejectedValue(new Error('load failed')),
        Close: vi.fn().mockResolvedValue(undefined),
        Show: vi.fn().mockResolvedValue(undefined),
        Hide: vi.fn().mockResolvedValue(undefined),
        ExecuteScript: vi.fn(),
        SendDebugCommand: vi.fn(),
    };
}

class TestProvider extends FetchProvider {
    public async ConfigureProxy(_config: ProxyConfig): Promise<void> { /* unused */ }
    public async Fetch(_request: Request): Promise<Response> { throw new Error('unused'); }
    public async FetchConcealedForTest(url: string): Promise<Response> {
        return super.FetchConcealed(new FetchConcealedRequest(url), []);
    }
}

const featureFlags = { VerboseFetchWindow: { Value: false } } as unknown as FeatureFlags;

describe('FetchProvider window failure handling', () => {
    beforeEach(() => {
        state.window = CreateMockWindow();
    });

    it('rejects and closes the window when FetchWindowPreloadScript cannot open it', async () => {
        const provider = new TestProvider();
        provider.Initialize(featureFlags);
        await expect(provider.FetchWindowPreloadScript(new Request('https://comic-walker.com/'), '', '', 0, 1000))
            .rejects.toThrow('load failed');
        expect(state.window.Close).toHaveBeenCalledOnce();
    });

    it('rejects and closes the window when FetchWindowScreenshot cannot open it', async () => {
        const provider = new TestProvider();
        provider.Initialize(featureFlags);
        await expect(provider.FetchWindowScreenshot(new Request('https://comic-walker.com/'), 'chapter', 0, 1000))
            .rejects.toThrow('load failed');
        expect(state.window.Close).toHaveBeenCalledOnce();
    });
});

describe('FetchProvider response validation', () => {
    afterEach(() => vi.restoreAllMocks());

    it('rejects AWS WAF challenge responses', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', {
            status: 202,
            headers: { 'x-amzn-waf-action': 'challenge', 'content-type': 'text/html; charset=UTF-8' },
        }));
        const provider = new TestProvider();
        await expect(provider.FetchConcealedForTest('https://www.alphapolis.co.jp/manga/official/573000610'))
            .rejects.toMatchObject({ name: 'Exception<FetchProvider_Fetch_AWSWAFChallenge>' });
    });

    it('passes normal responses through validation', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
        const provider = new TestProvider();
        await expect(provider.FetchConcealedForTest('https://example.com/')).resolves.toMatchObject({ status: 200 });
    });

    it('still rejects Cloudflare challenge responses', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', {
            status: 403,
            headers: { 'CF-Mitigated': 'challenge' },
        }));
        const provider = new TestProvider();
        await expect(provider.FetchConcealedForTest('https://example.com/'))
            .rejects.toMatchObject({ name: 'Exception<FetchProvider_Fetch_CloudFlareChallenge>' });
    });

    it('still rejects forbidden responses with their status', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('denied', { status: 403 }));
        const provider = new TestProvider();
        await expect(provider.FetchConcealedForTest('https://example.com/'))
            .rejects.toMatchObject({ name: 'Exception<FetchProvider_Fetch_Forbidden>', status: 403 });
    });
});
