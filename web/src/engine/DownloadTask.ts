import type { DownloadDestination, StoreableMediaContainer, MediaItem } from './providers/MediaPlugin';
import { Priority } from './taskpool/DeferredTask';
import type { StorageController } from './StorageController';
import type { ProxyManager } from './ProxyManager';
import type { DownloadPages } from './DownloadPages';
import type { Assessment } from './DownloadRecovery';
import { type IObservable, Observable, ObservableArray } from './Observable';

export const enum Status {
    Paused = 'paused',
    Queued = 'queued',
    Downloading = 'downloading',
    Processing = 'processing',
    Completed = 'completed',
    Failed = 'failed',
}

export class DownloadTask {

    public readonly ID = Symbol();
    public readonly Created = new Date();

    public Saving = false;
    public CompletedAt?: number;
    public Restored = false;
    public Destination?: DownloadDestination;
    public readonly WaitingToSave = new Observable(false);
    public Manual = false;
    public ApprovedOutput?: FileSystemHandle;
    public Assessment?: Assessment;
    public Recovery = false;
    constructor(public readonly Media: StoreableMediaContainer<MediaItem>, private readonly storageController: StorageController,
        private readonly proxy?: ProxyManager, public readonly Pages?: DownloadPages,
        private readonly save: (store: () => Promise<void>) => Promise<void> = store => store()) {}

    public Pause() {
        if (this.status.Value === Status.Downloading || this.WaitingToSave.Value) this.Abort();
        if (this.status.Value === Status.Queued) this.status.Value = Status.Paused;
    }

    public RestoreCompletion(time: number, destination: DownloadDestination) {
        this.Restored = true;
        this.CompletedAt = time;
        this.Destination = destination;
        this.progress.Value = 1;
        this.status.Value = Status.Completed;
    }

    public Resume() {
        if ([Status.Paused, Status.Failed, Status.Completed].includes(this.status.Value)) {
            this.errors.Value = [];
            this.Saving = false;
            this.CompletedAt = undefined;
            this.Restored = false;
            this.Destination = undefined;
            this.status.Value = Status.Queued;
        }
    }

    public Fail(error: Error) {
        this.errors.Push(error);
        this.status.Value = Status.Failed;
    }

    private errors = new ObservableArray<Error, typeof this>([], this);
    public get Errors(): IObservable<Error[], typeof this> {
        return this.errors;
    }

    private readonly status = new Observable(Status.Queued, this);
    public get Status(): IObservable<Status, typeof this> {
        return this.status;
    }

    private progress = new Observable(0.0, this);
    public get Progress(): IObservable<number, typeof this> {
        return this.progress;
    }

    private UpdateProgress(processed: number) {
        this.progress.Value = this.Media.Entries.Value.length > 0 ? processed / this.Media.Entries.Value.length : 0.0;
    }

    private get IsRunning(): boolean {
        return this.status.Value === Status.Downloading || this.status.Value === Status.Processing;
    }

    /**
     * Assert that the {@link Media} entries for this download task are valid
     * @throws {@link RangeError} if the media entries are empty
     */
    private AssertMediaEntries() {
        if (!this.Media.Entries.Value.length) throw new RangeError('No pages found');
    }

    public Run(): Promise<void> {
        return this.proxy ? this.proxy.RunDownload(() => this.Download()) : this.Download();
    }

    private async Download(): Promise<void> {

        if(this.IsRunning) {
            return;
        }
        this.errors.Value = [];
        this.Saving = false;
        this.status.Value = Status.Downloading;
        this.UpdateProgress(0);

        const resourcemap = new Map<number, string>();
        const cancellator = new AbortController();
        try {
            this.Abort = cancellator.abort.bind(cancellator);
            await this.Media.Update();
            this.AssertMediaEntries();
            if (this.Pages) {
                await this.Pages.Fetch(this.Media.Entries.Value, cancellator.signal, resourcemap, () => this.UpdateProgress(resourcemap.size));
            } else {
                await Promise.allSettled(this.Media.Entries.Value.map(async (item, index: number) => {
                    try {
                        const data = await item.Fetch(Priority.Low, cancellator.signal);
                        const resource = await this.storageController.SaveTemporary(data);
                        resourcemap.set(index, resource);
                        this.UpdateProgress(resourcemap.size);
                    } catch(error) {
                        this.errors.Push(error instanceof Error ? error : new Error(error?.toString()));
                    }
                }));
            }
            cancellator.signal.throwIfAborted();
            if(this.errors.Value.length === 0) {
                this.WaitingToSave.Value = true;
                this.UpdateProgress(-1 * this.Media.Entries.Value.length);
                this.status.Value = Status.Processing;
                await this.save(() => {
                    this.WaitingToSave.Value = false;
                    cancellator.signal.throwIfAborted();
                    this.Saving = true;
                    return this.Media.Store(new Map([...resourcemap].sort(([a], [b]) => a - b)));
                });
            }
        } catch(error) {
            if (!cancellator.signal.aborted) this.errors.Push(error instanceof Error ? error : new Error(String(error)));
        } finally {
            this.WaitingToSave.Value = false;
            const paused = cancellator.signal.aborted && !this.Saving;
            try {
                if (!this.Pages && resourcemap.size) await this.storageController.RemoveTemporary(...resourcemap.values());
                if (this.Pages && !paused && !this.errors.Value.length) await this.Pages.Clear();
            } catch (error) { console.warn('Page cleanup failed', error); }
            this.UpdateProgress(resourcemap.size);
            if (!paused && !this.errors.Value.length) {
                this.CompletedAt = Date.now();
                this.Destination = this.Media.Destination;
            }
            this.status.Value = paused ? Status.Paused : this.errors.Value.length > 0 ? Status.Failed : Status.Completed;
            this.Abort = this.DisabledAbort;
        }
    }

    private DisabledAbort(/*_reason?: string*/) { /* NO-OP */ }

    public Abort = this.DisabledAbort;
}
