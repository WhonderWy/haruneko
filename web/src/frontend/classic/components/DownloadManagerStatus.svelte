<script lang="ts">
    import { onDestroy } from 'svelte';
    import {
        Button,
        ClickableTile,
        Modal,
        ProgressBar,
    } from 'carbon-components-svelte';
    import Clean from 'carbon-icons-svelte/lib/Clean.svelte';
    import CloudDownload from 'carbon-icons-svelte/lib/CloudDownload.svelte';
    import RetryFailed from 'carbon-icons-svelte/lib/RetryFailed.svelte';
    import TrashCan from 'carbon-icons-svelte/lib/TrashCan.svelte';
    import { DownloadTask, Status } from '../../../engine/DownloadTask';
    import DownloadManager from './DownloadManager.svelte';

    let previousTasks = new Set<DownloadTask>();
    let currentDownload: DownloadTask;
    let completed = 0;
    let failed = 0;
    let processing = 0;
    let outstanding = 0;
    let progress: number;
    let status: Status;
    let isModalOpen = false;
    let downloadTasks: DownloadTask[] = HakuNeko.DownloadManager.Queue.Value;

    function refreshCounts() {
        outstanding = downloadTasks.filter(job => [Status.Queued, Status.Downloading, Status.Processing].includes(job.Status.Value)).length;
        completed = downloadTasks.filter(
            (job) => job.Status.Value === Status.Completed,
        ).length;
        failed = downloadTasks.filter(
            (job) => job.Status.Value === Status.Failed,
        ).length;
        processing = downloadTasks.filter((job) =>
            [Status.Downloading, Status.Processing].includes(job.Status.Value),
        ).length;
    }

    function refreshProgress() {
        status = currentDownload.Status.Value;
        switch (status) {
            case Status.Downloading:
                progress = currentDownload.Progress.Value;
                break;
            case Status.Completed:
                progress = 1;
                break;
            case Status.Processing:
                progress = 1;
                break;
            default:
                progress = 0;
                break;
        }
    }

    function queueChanged(tasks: DownloadTask[]) {
        const current = new Set(tasks);
        for (const job of previousTasks) if (!current.has(job)) job.Status.Unsubscribe(refreshStatus);
        for (const job of current) if (!previousTasks.has(job)) job.Status.Subscribe(refreshStatus);
        previousTasks = current;
        downloadTasks = tasks;
        refreshStatus();
    }
    HakuNeko.DownloadManager.Queue.Subscribe(queueChanged);
    queueChanged(downloadTasks);

    async function refreshStatus() {
        const nowDownloading = downloadTasks.find((job) =>
            [Status.Downloading, Status.Processing].includes(job.Status.Value),
        );
        if (nowDownloading !== currentDownload) {
            currentDownload?.Status.Unsubscribe(refreshProgress);
            currentDownload?.Progress.Unsubscribe(refreshProgress);
            currentDownload = nowDownloading;
            currentDownload?.Progress.Subscribe(refreshProgress);
            currentDownload?.Status.Subscribe(refreshProgress);
            if (currentDownload) refreshProgress();
        }
        refreshCounts();
    }

    onDestroy(() => {
        HakuNeko.DownloadManager.Queue.Unsubscribe(queueChanged);
        currentDownload?.Progress.Unsubscribe(refreshProgress);
        currentDownload?.Status.Unsubscribe(refreshProgress);
        downloadTasks.forEach((job) => job.Status.Unsubscribe(refreshStatus));
    });

    const statusmap: Record<Status, 'active' | 'finished' | 'error'> = {
        [Status.Paused]: 'active',
        [Status.Queued]: 'active',
        [Status.Downloading]: 'active',
        [Status.Processing]: 'active',
        [Status.Completed]: 'finished',
        [Status.Failed]: 'error',
    };

    async function clearTasks() {
        await window.HakuNeko.DownloadManager.Dequeue(...downloadTasks);
        refreshStatus();
    }

    async function deleteTasks(status: Status) {
        await window.HakuNeko.DownloadManager.Dequeue(...downloadTasks.filter(task => task.Status.Value === status));
        refreshStatus();
    }

    function retryTasks() {
        return HakuNeko.DownloadManager.Control('retry');
    }

</script>

{#if isModalOpen}
    <Modal bind:open={isModalOpen} size="lg" passiveModal hasScrollingContent
        ><DownloadManager />
        <div slot="heading">
            Download Tasks
            <Button
                kind="secondary"
                size="small"
                icon={Clean}
                iconDescription="Clear finished tasks"
                on:click={() => deleteTasks(Status.Completed)}
            />
            <Button
                size="small"
                icon={RetryFailed}
                iconDescription="Retry failed tasks"
                on:click={retryTasks}
            />
            <Button
                kind="danger-tertiary"
                size="small"
                icon={TrashCan}
                iconDescription="Delete all tasks"
                on:click={() => clearTasks()}
            />
        </div>
    </Modal>
{/if}
<ClickableTile on:click={() => (isModalOpen = true)}>
    <div id="tasksstatus">
        <div class="label">
            <CloudDownload size={32}></CloudDownload>
            <div class="count">
                Downloads ({outstanding})
            </div>
        </div>
        <div class="downloads">
            {#if downloadTasks.length > 0}
                <div class="progress">
                    {#if currentDownload}
                        <ProgressBar
                            value={progress * 100}
                            status={statusmap[status]}
                            labelText="[{currentDownload.Media.Parent
                                .Title}] {currentDownload.Media.Title}"
                        ></ProgressBar>
                    {:else}
                        <ProgressBar size="sm" value={100 * completed / downloadTasks.length} labelText="{completed} completed · {failed} failed"
                        ></ProgressBar>
                    {/if}
                </div>
                <div class="total">
                    <div
                        class="bar val-processing"
                        style:flex-basis="{(processing / downloadTasks.length) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-completed"
                        style:flex-basis="{(completed / downloadTasks.length) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-failed"
                        style:flex-basis="{(failed / downloadTasks.length) *
                            100}%"
                    ></div>
                    <div
                        class="bar val-pending"
                        style:flex-basis="{((downloadTasks.length -
                            completed -
                            failed -
                            processing) /
                            downloadTasks.length) *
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
</style>
