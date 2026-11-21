import { FetchProvider } from '../FetchProviderCommon';
import { FetchConcealedRequest, FetchApiSupportedPrefix } from '../FetchConcealedRequest';
import type { FeatureFlags } from '../../FeatureFlags';
import { GetIPC } from './InterProcessCommunication';
import { Channels } from '../../../../../app/electron/src/ipc/InterProcessCommunicationChannels';
import { Scope, Key } from '../../SettingsGlobal';

export default class FetchProviderElectron extends FetchProvider {

    #initialized = false;
    private readonly ipc = GetIPC();

    public Initialize(featureFlags: FeatureFlags): void {

        if (this.#initialized) {
            return;
        } else {
            this.#initialized = true;
        }

        super.Initialize(featureFlags);

        if (globalThis.Request !== FetchConcealedRequest) {
            // NOTE: Monkey patching of the browser's native functionality to allow forbidden headers
            globalThis.Request = FetchConcealedRequest;
        }

        this.ipc.Invoke(Channels.FetchProvider.Initialize, FetchApiSupportedPrefix);
    }

    public async ConfigureProxy(): Promise<void> {
        try {
            const settings = HakuNeko.SettingsManager.OpenScope(Scope);
            const proxyEnabled = settings.Get(Key.ProxyEnabled).Value;
            console.log('[Proxy] Configuring proxy, enabled:', proxyEnabled);
            if (proxyEnabled) {
                const proxyType = settings.Get(Key.ProxyType).Value;
                const proxyHost = settings.Get(Key.ProxyHost).Value;
                const proxyPort = settings.Get(Key.ProxyPort).Value;
                console.log('[Proxy] Setting proxy:', proxyType, proxyHost, proxyPort);
                await this.ipc.Invoke(Channels.RemoteBrowserWindowController.SetProxy, JSON.stringify({
                    enabled: true,
                    type: proxyType,
                    host: proxyHost,
                    port: proxyPort
                }));
                console.log('[Proxy] Proxy configured successfully');
            } else {
                await this.ipc.Invoke(Channels.RemoteBrowserWindowController.SetProxy, JSON.stringify({ enabled: false }));
                console.log('[Proxy] Proxy disabled');
            }
        } catch (error) {
            console.error('Failed to configure proxy:', error);
            throw error;
        }
    }

    async Fetch(request: Request): Promise<Response> {
        // TODO: Older Electron desktop clients do not support `Channels.FetchProvider.GetSessionCookies`
        try {
            // TODO: When filter by URL partioned cookies may not be found (e.g., cf_clearance)
            const cookies = await this.ipc.Invoke(Channels.FetchProvider.GetSessionCookies, { url: new URL(request.url).origin, /* partitionKey: {} */ });
            return super.FetchConcealed(request, cookies);
        } catch {
            return super.FetchConcealed(request, []);
        }
    }
}