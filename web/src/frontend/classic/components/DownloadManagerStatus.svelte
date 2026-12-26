<script lang="ts">
    import { onDestroy, tick } from 'svelte';
    import {
        ClickableTile,
        Modal,
        ProgressBar,
    } from 'carbon-components-svelte';
    import Clean from 'carbon-icons-svelte/lib/Clean.svelte';
    import CloudDownload from 'carbon-icons-svelte/lib/CloudDownload.svelte';
    import CopyLink from 'carbon-icons-svelte/lib/CopyLink.svelte';
    import DocumentImport from 'carbon-icons-svelte/lib/DocumentImport.svelte';
    import RetryFailed from 'carbon-icons-svelte/lib/RetryFailed.svelte';
    import TrashCan from 'carbon-icons-svelte/lib/TrashCan.svelte';
    import { Status } from '../../../engine/DownloadTask';
    import { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { UiState } from '../stores/UiState.svelte';
    import DownloadAll from './DownloadAll.svelte';
    import DownloadManager from './DownloadManager.svelte';
    import MultiURLImportModal from './MultiURLImportModal.svelte';

    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const auto = HakuNeko.AutoDownloadScheduler;
    const queue = new DownloadQueue();
    onDestroy(() => queue.Destroy());
    let paused = $state(policy.settings.paused);
    let report = $state.raw(auto.Report.Value);
    let addMediaOpen = $state(false);
    let isMultiURLModalOpen = $state(false);
    $effect(() => {
        const refresh = () => {
            paused = policy.settings.paused;
            report = auto.Report.Value;
        };
        policy.Changed.Subscribe(refresh);
        auto.Report.Subscribe(refresh);
        return () => {
            policy.Changed.Unsubscribe(refresh);
            auto.Report.Unsubscribe(refresh);
        };
    });
    const currentDownload = $derived(queue.current);
    const { completed, failed, queued, downloading, processing } = $derived(queue.counts);
    const active = $derived(downloading + processing);
    let progress = $state(0);
    let isModalOpen = $state(false);
    // Apply the persisted modal size once the DOM is committed. Carbon's
    // `on:open` fires from a reactive statement before the dialog is in the
    // DOM, so sizing there silently did nothing and the modal fell back to
    // content-driven height. Height now comes from CSS variables only, so
    // switching tabs can scroll the content but never resize the box.
    $effect(() => {
        if (!isModalOpen) return;
        let disposed = false;
        let observer: ResizeObserver | undefined;
        let dialog: HTMLElement | undefined;
        let userResizing = false;
        const onPointerDown = (event: PointerEvent) => {
            if (!dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX > rect.right - 12 && event.clientY > rect.bottom - 12) userResizing = true;
        };
        const saveSize = () => {
            if (!userResizing || !dialog?.offsetWidth || !dialog.offsetHeight) return;
            // Carbon sizes the border box. Storing contentRect loses both
            // borders each time the saved dimensions are reapplied.
            UiState.SetDownloadModal({ width: dialog.offsetWidth, height: dialog.offsetHeight });
        };
        const onPointerUp = () => {
            saveSize();
            userResizing = false;
        };
        void tick().then(() => {
            if (disposed) return;
            // Carbon's dialog box is `.bx--modal-container` itself; the Modal
            // `id` only feeds derived label/heading/body ids, so locate it
            // through the body id.
            dialog = document.querySelector<HTMLElement>('.bx--modal-container:has(#bx--modal-body--downloadModal)') ?? undefined;
            if (!dialog) return;
            dialog.style.setProperty('--dm-modal-width', `${UiState.downloadModal.width}px`);
            dialog.style.setProperty('--dm-modal-height', `${UiState.downloadModal.height}px`);
            dialog.addEventListener('pointerdown', onPointerDown);
            window.addEventListener('pointerup', onPointerUp);
            observer = new ResizeObserver(saveSize);
            observer.observe(dialog);
        });
        return () => {
            disposed = true;
            observer?.disconnect();
            dialog?.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('pointerup', onPointerUp);
        };
    });
    $effect(() => {
        const job = currentDownload;
        if (!job) return;
        let frame: number;
        const refresh = () => {
            progress = job.Status.Value === Status.Processing ? 1 : job.Progress.Value;
            frame = undefined;
        };
        const schedule = () => frame ??= requestAnimationFrame(refresh);
        refresh();
        job.Progress.Subscribe(schedule);
        job.Status.Subscribe(schedule);
        return () => {
            cancelAnimationFrame(frame);
            job.Progress.Unsubscribe(schedule);
            job.Status.Unsubscribe(schedule);
        };
    });

    async function clearTasks() {
        if (queue.total && confirm('Delete all tasks and discard their unfinished pages?')) {
            await manager.Dequeue(...manager.Queue.Value);
        }
    }

    async function deleteTasks(status: Status) {
        await manager.Dequeue(...manager.Queue.Value.filter(task => task.Status.Value === status));
    }

    function retryTasks() {
        return HakuNeko.DownloadManager.Control('retry');
    }

</script>

{#if isModalOpen}
    <Modal id="downloadModal" bind:open={isModalOpen} size="lg" passiveModal hasScrollingContent
        ><DownloadManager {queue} />
        <div slot="heading" class="headingrow">
            <span class="headingtitle">Download Tasks</span>
            <div class="menuwrap">
                <button class="dm-btn primary" title="Add a series directly from a link — no browsing the site list required." aria-haspopup="menu" aria-expanded={addMediaOpen} onclick={() => addMediaOpen = !addMediaOpen}>Add media</button>
                {#if addMediaOpen}
                    <div class="menu" role="menu">
                        <button role="menuitem" title="Paste a copied manga URL — the series opens straight away." onclick={() => { addMediaOpen = false; document.dispatchEvent(new Event('media-paste-url')); }}><CopyLink size={16} /> Paste media link</button>
                        <button role="menuitem" title="Import many URLs at once — one paste instead of one-by-one entry." onclick={() => { addMediaOpen = false; isMultiURLModalOpen = true; }}><DocumentImport size={16} /> Import multiple URLs</button>
                    </div>
                {/if}
            </div>
            <div class="actions">
            <DownloadAll inline />
            <button class="dm-btn" title="Pauses or resumes the whole queue at once." onclick={() => manager.Control(paused ? 'resume' : 'pause')}>{paused ? 'Resume all' : 'Pause all'}</button>
            <span class="divider" aria-hidden="true"></span>
            <button class="dm-btn icon" title="Clear finished tasks from the queue" aria-label="Clear finished tasks" onclick={() => deleteTasks(Status.Completed)}><Clean size={16} /></button>
            <button class="dm-btn icon" title="Retry all failed tasks" aria-label="Retry failed tasks" onclick={retryTasks}><RetryFailed size={16} /></button>
            <span class="divider" aria-hidden="true"></span>
            <button class="dm-btn icon danger" title="Delete all tasks and discard their unfinished pages" aria-label="Delete all tasks" onclick={() => clearTasks()}><TrashCan size={16} /></button>
            <span class="divider" aria-hidden="true"></span>
            <button class="dm-btn" disabled={!!report && !report.finished} title="Refresh chapter lists only — queues nothing" onclick={() => auto.Run('check')}>Check for updates</button>
            </div>
        </div>
    </Modal>
{/if}
<MultiURLImportModal bind:isModalOpen={isMultiURLModalOpen} />
<ClickableTile on:click={() => (isModalOpen = true)}>
    <div id="tasksstatus">
        <div class="label">
            <CloudDownload size={32}></CloudDownload>
            <div class="count">
                Downloads ({queued + active})
            </div>
        </div>
        <div class="downloads">
            {#if queue.total > 0}
                <div class="progress">
                    {#if currentDownload}
                        <ProgressBar
                            value={progress * 100}
                            status="active"
                            labelText="[{currentDownload.Media.Parent
                                .Title}] {currentDownload.Media.Title}"
                        ></ProgressBar>
                    {:else}
                        <ProgressBar size="sm" value={100 * completed / queue.total} labelText="{completed} completed · {failed} failed"
                        ></ProgressBar>
                    {/if}
                </div>
                <div class="total">
                    <div
                        class="bar val-processing"
                        style:flex-basis="{(active / queue.total) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-completed"
                        style:flex-basis="{(completed / queue.total) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-failed"
                        style:flex-basis="{(failed / queue.total) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-pending"
                        style:flex-basis="{((queue.total -
                            completed -
                            failed -
                            active) /
                            queue.total) *
                            100}%"
                    ></div>
                </div>
            {/if}
        </div>
    </div>
</ClickableTile>

<style>
    #tasksstatus {
        display: grid;
        grid-template-columns: fit-content(10em) minmax(0, 1fr);
    }
    #tasksstatus .label {
        text-align: center;
        margin-right: 2em;
    }
    #tasksstatus .label .count {
        top: 12em;
    }
    #tasksstatus .downloads .progress {
        margin-bottom: 0.5em;
    }

    #tasksstatus .downloads .total {
        border-radius: 0.5em;
        overflow: hidden;
        height: 1em;
        display: flex;
        align-items: stretch;
        justify-content: flex-start;
    }

    #tasksstatus .total .bar {
        display: flex;
        justify-content: center;
        align-items: center;
        transition: width 1s ease-in-out;
    }

    #tasksstatus .val-completed {
        background: var(--cds-support-success);
    }
    #tasksstatus .val-failed {
        background: var(--cds-support-error);
    }
    #tasksstatus .val-processing {
        background: var(--cds-support-info-inverse);
    }
    #tasksstatus .val-pending {
        background: var(--cds-background-active);
    }

    .headingrow, .actions { display: flex; align-items: center; flex-wrap: nowrap; white-space: nowrap; gap: .5rem; min-width: 0; }
    .actions { overflow-x: auto; }
    .actions > * { flex: none; }
    .headingtitle { font-size: inherit; font-weight: inherit; }
    .dm-btn { height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
        color: inherit; background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); cursor: pointer; }
    .dm-btn.icon { width: 2.25rem; padding: 0; }
    .dm-btn.primary { background: var(--cds-button-primary, #0f62fe); border-color: var(--cds-button-primary, #0f62fe); color: var(--cds-text-on-color, #fff); }
    .dm-btn.primary:hover:enabled { background: var(--cds-button-primary-hover, #0050e6); }
    .dm-btn.danger { background: var(--cds-button-danger-primary, #da1e28); border-color: var(--cds-button-danger-primary, #da1e28); color: var(--cds-text-on-color, #fff); }
    .dm-btn.danger:hover:enabled { background: var(--cds-button-danger-hover, #b81921); }
    .dm-btn:hover:enabled { background: var(--cds-layer-hover, #555); }
    .dm-btn.primary:hover:enabled, .dm-btn.danger:hover:enabled { background: var(--cds-button-primary-hover, #0050e6); }
    .dm-btn.danger:hover:enabled { background: var(--cds-button-danger-hover, #b81921); }
    .dm-btn:disabled { opacity: .55; cursor: default; }
    .headingrow :global(.inline > button) { height: 2.25rem; padding: 0 .75rem; }
    .menuwrap { position: relative; display: inline-flex; }
    .menu { position: absolute; top: calc(100% + .25rem); left: 0; z-index: 10; display: flex; flex-direction: column; min-width: 14rem;
        background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); }
    .menu button { display: flex; align-items: center; gap: .5rem; height: 2.25rem; padding: 0 .75rem; color: inherit; background: transparent; border: none; cursor: pointer; text-align: left; }
    .menu button:hover { background: var(--cds-layer-hover, #555); }
    .divider { align-self: stretch; width: 1px; margin: .25rem 0; background: var(--cds-border-strong, #888); }

    :global(.bx--modal-container:has(#bx--modal-body--downloadModal)) {
        top: 2rem;
        width: var(--dm-modal-width, 1100px);
        height: var(--dm-modal-height, 720px);
        resize: both;
        overflow: hidden;
        min-width: 40rem;
        min-height: 24rem;
        max-width: calc(100vw - 2rem);
        max-height: calc(100vh - 4rem);
        grid-template-rows: auto minmax(0, 1fr) auto;
    }
    :global(#bx--modal-body--downloadModal) {
        display: flex;
        flex-direction: column;
        min-height: 0;
    }
</style>
