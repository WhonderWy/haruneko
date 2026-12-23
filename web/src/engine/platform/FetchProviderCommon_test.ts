import { vi, describe, it, expect, beforeEach } from 'vitest';
import { FetchProvider } from './FetchProviderCommon';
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
