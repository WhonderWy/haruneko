import { ParseProxyConfig, type ProxyConfig } from '../../../app/src/ProxyConfig';
import { Observable, type IObservable } from './Observable';
import { Key } from './SettingsGlobal';
import type { ISettings } from './SettingsManager';

export type ProxyStatus =
    | { state: 'applying' }
    | { state: 'waiting' | 'ready'; config: ProxyConfig }
    | { state: 'error'; message: string };

export class ProxyManager {
    private readonly status = new Observable<ProxyStatus>({ state: 'applying' });
    private timer: ReturnType<typeof setTimeout>;
    private updates = Promise.resolve();
    private downloads = 0;

    constructor(private readonly settings: ISettings, private readonly configure: (config: ProxyConfig) => Promise<void>) {}

    public get Status(): IObservable<ProxyStatus, null> {
        return this.status;
    }

    public async Initialize(): Promise<void> {
        for (const key of [Key.ProxyEnabled, Key.ProxyType, Key.ProxyHost, Key.ProxyPort]) {
            this.settings.Get(key).Subscribe(() => this.Schedule());
        }
        await this.Apply();
    }

    private Schedule(): void {
        const current = this.status.Value;
        if (this.downloads && (current.state === 'ready' || current.state === 'waiting')) {
            // Switching the Electron connection pool would interrupt the current chapter.
            this.status.Value = { state: 'waiting', config: current.config };
            return;
        }
        this.status.Value = { state: 'applying' };
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.Apply(), 250);
    }

    public Apply(): Promise<void> {
        clearTimeout(this.timer);
        if (this.downloads) return this.updates;
        const pending = { state: 'applying' } as const;
        this.status.Value = pending;
        this.updates = this.updates.then(async () => {
            // An edit can supersede a queued change or an in-flight platform call.
            if (this.status.Value !== pending) return;
            try {
                const config = ParseProxyConfig({
                    enabled: this.settings.Get(Key.ProxyEnabled).Value,
                    type: this.settings.Get(Key.ProxyType).Value,
                    host: this.settings.Get(Key.ProxyHost).Value,
                    port: this.settings.Get(Key.ProxyPort).Value
                });
                await this.configure(config);
                if (this.status.Value === pending) this.status.Value = { state: 'ready', config };
            } catch (error) {
                if (this.status.Value === pending) {
                    this.status.Value = { state: 'error', message: error instanceof Error ? error.message : String(error) };
                }
            }
        });
        return this.updates;
    }

    public async EnsureReady(): Promise<void> {
        while (this.status.Value.state === 'applying') {
            await new Promise<void>(resolve => {
                const changed = () => {
                    this.status.Unsubscribe(changed);
                    resolve();
                };
                this.status.Subscribe(changed);
            });
        }
        const current = this.status.Value;
        if (current.state === 'error') throw new Error(`Check Settings → Network: ${current.message}`);
    }

    public async RunDownload(run: () => Promise<void>): Promise<void> {
        if (this.status.Value.state !== 'ready') return;
        this.downloads++;
        try {
            await run();
        } finally {
            this.downloads--;
            if (!this.downloads && this.Status.Value.state === 'waiting') this.Schedule();
        }
    }

    public async Test(): Promise<number> {
        const status = this.status.Value;
        if (status.state !== 'ready' || !status.config.enabled) throw new Error('Enable the proxy first.');
        const start = performance.now();
        const response = await fetch('https://app.hakuneko.download/', {
            method: 'HEAD', credentials: 'omit', cache: 'no-store', redirect: 'error',
            referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000)
        });
        if (this.status.Value !== status) throw new Error('Proxy settings changed during the test.');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return Math.round(performance.now() - start);
    }
}
