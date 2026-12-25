<script lang="ts">
    import { onDestroy } from 'svelte';
    import {
        ClickableTile,
        Modal,
        ProgressBar,
    } from 'carbon-components-svelte';
    import CloudDownload from 'carbon-icons-svelte/lib/CloudDownload.svelte';
    import { Status } from '../../../engine/DownloadTask';
    import { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { UiState } from '../stores/UiState.svelte';
    import DownloadManager from './DownloadManager.svelte';

    const manager = HakuNeko.DownloadManager;
    const queue = new DownloadQueue();
    onDestroy(() => queue.Destroy());
    const currentDownload = $derived(queue.current);
    const { completed, failed, queued, downloading, processing } = $derived(queue.counts);
    const active = $derived(downloading + processing);
    let progress = $state(0);
    let isModalOpen = $state(false);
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
        on:open={() => {
            const dialog = document.querySelector<HTMLElement>('#downloadModal .bx--modal');
            if (!dialog) return;
            dialog.style.width = `${UiState.downloadModal.width}px`;
            dialog.style.height = `${UiState.downloadModal.height}px`;
            // Only user-initiated resizes are persisted: layout changes from
            // switching tabs must not shrink the modal or re-anchor it.
            let userResizing = false;
            const onPointerDown = (event: PointerEvent) => {
                const rect = dialog.getBoundingClientRect();
                if (event.clientX > rect.right - 12 && event.clientY > rect.bottom - 12) userResizing = true;
            };
            const onPointerUp = () => { userResizing = false; };
            dialog.addEventListener('pointerdown', onPointerDown);
            window.addEventListener('pointerup', onPointerUp);
            const observer = new ResizeObserver(entries => {
                if (!userResizing) return;
                const rect = entries[0].contentRect;
                if (rect.width && rect.height) UiState.setDownloadModal({ width: Math.round(rect.width), height: Math.round(rect.height) });
            });
            observer.observe(dialog);
            const cleanup = new MutationObserver(() => {
                if (!document.body.contains(dialog)) {
                    observer.disconnect();
                    dialog.removeEventListener('pointerdown', onPointerDown);
                    window.removeEventListener('pointerup', onPointerUp);
                    cleanup.disconnect();
                }
            });
            cleanup.observe(document.body, { childList: true, subtree: true });
        }}
        ><DownloadManager {queue} onClearFinished={() => deleteTasks(Status.Completed)} onRetryFailed={retryTasks} onDeleteAll={clearTasks} />
        <div slot="heading">
            Download Tasks
        </div>
    </Modal>
{/if}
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

    :global(#downloadModal .bx--modal-container) {
        align-items: flex-start;
        padding-top: 2rem;
    }
    :global(#downloadModal .bx--modal) {
        resize: both;
        overflow: auto;
        min-width: 40rem;
        min-height: 24rem;
        max-width: calc(100vw - 2rem);
        max-height: calc(100vh - 4rem);
    }
    :global(#downloadModal .bx--modal-content) {
        display: flex;
        flex-direction: column;
        min-height: 0;
    }
</style>
