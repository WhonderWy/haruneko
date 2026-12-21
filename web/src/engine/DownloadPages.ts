import { classify, type DownloadPolicy } from './DownloadPolicy';
import { Store, type StorageController } from './StorageController';
import type { MediaItem } from './providers/MediaPlugin';
import { Priority } from './taskpool/DeferredTask';

type Manifest = { revision: string; files: Record<number, string> };

function localError(error: unknown): never {
    throw Object.assign(new Error(`Could not store partial pages: ${error}`, { cause: error }), { name: 'DownloadStorageError' });
}

export async function validateImage(data: Blob) {
    if (!data?.size || /^text\//i.test(data.type)) throw new Error('Invalid image: empty or text response');
    try {
        const bitmap = await createImageBitmap(data);
        bitmap.close();
    } catch {
        throw new Error('Invalid image: unable to decode page');
    }
}

export class DownloadPages {
    private manifest: Manifest;
    private writing = Promise.resolve();
    constructor(private storage: StorageController, private key: string, private policy: DownloadPolicy, private site: string) {}

    async Clear() {
        await this.writing.catch(() => {});
        const data = this.manifest ?? await this.storage.LoadPersistent<Manifest>(Store.Downloads, this.key);
        if (!data) return;
        const keys = Object.values(data.files);
        if (keys.length) await this.storage.RemoveTemporary(...keys);
        await this.storage.RemovePersistent(Store.Downloads, this.key);
        this.manifest = undefined;
    }

    async Fetch(items: readonly MediaItem[], signal: AbortSignal, resources: Map<number, string>, progress: () => void) {
        const links = items.map(item => 'Link' in item ? String(item.Link) : null);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(links)));
        const revision = Array.from(new Uint8Array(digest)).join('.');
        this.manifest = await this.storage.LoadPersistent<Manifest>(Store.Downloads, this.key).catch(localError);
        if (this.manifest && (links.includes(null) || this.manifest.revision !== revision)) await this.Clear().catch(localError);
        this.manifest ??= { revision, files: {} };
        this.writing = Promise.resolve();
        const site = this.policy.Site(this.site);
        const workers = site.sequential ? 1 : Math.min(4, items.length);
        let cursor = 0;
        let failure: unknown;
        const work = async () => {
            while (cursor < items.length && !failure && !signal.aborted) {
                const index = cursor++;
                try {
                    const saved = this.manifest.files[index];
                    if (saved && (await this.storage.LoadTemporary<Blob>(saved).catch(localError))?.size) {
                        resources.set(index, saved);
                    } else {
                        const data = await this.Page(items[index], signal);
                        signal.throwIfAborted();
                        const file = await this.storage.SaveTemporary(data).catch(localError);
                        this.manifest.files[index] = file;
                        this.writing = this.writing.then(() => this.storage.SavePersistent(this.manifest, Store.Downloads, this.key));
                        await this.writing.catch(localError);
                        resources.set(index, file);
                        await this.policy.Throttle(data.size, signal);
                    }
                    progress();
                } catch (error) {
                    // Local failures or a rate limit take precedence over an
                    // ordinary page failure from another concurrent worker.
                    if (!failure || ['disk', 'storage', 'rate limit'].includes(classify(error))) failure = error;
                }
            }
        };
        await Promise.all(Array.from({ length: workers }, work));
        signal.throwIfAborted();
        if (failure) throw failure;
        if (resources.size !== items.length) throw new Error('Incomplete chapter');
    }

    private async Page(item: MediaItem, signal: AbortSignal) {
        for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            try {
                const data = await item.Fetch(Priority.Low, signal);
                await validateImage(data);
                return data;
            } catch (error) {
                if (attempt >= 2 || !['server', 'invalid image'].includes(classify(error))) throw error;
                await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
            }
        }
    }
}
