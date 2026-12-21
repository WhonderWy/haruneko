<script lang="ts">
    // TODO: text-overflow not working
    import { Button, ProgressBar } from 'carbon-components-svelte';
    import TrashCan from 'carbon-icons-svelte/lib/TrashCan.svelte';
    import WarningHexFilled from 'carbon-icons-svelte/lib/WarningHexFilled.svelte';

    import { onMount, onDestroy } from 'svelte';

    import type { DownloadTask } from '../../../engine/DownloadTask';
    import { Status } from '../../../engine/DownloadTask';
    import { Chapter } from '../../../engine/providers/MangaPlugin';
    import { accessLabels } from '../../../engine/ChapterIndicators';

    interface Props {
        job: DownloadTask;
        taskerror: DownloadTask;
        onUpdate: () => void;
    };
    let { job, taskerror = $bindable(), onUpdate }: Props  = $props();
    let status = $state(Status.Queued);
    let progress = $state(0);
    let restriction = $state('');
    $effect(() => {
        if (status !== Status.Queued || !(job.Media instanceof Chapter)) return;
        const chapter = job.Media;
        const manager = HakuNeko.DownloadManager;
        const refresh = () => {
            const access = !job.Manual && manager.Restriction(chapter);
            restriction = access ? accessLabels[access] : '';
        };
        refresh();
        manager.Policy.Changed.Subscribe(refresh);
        return () => manager.Policy.Changed.Unsubscribe(refresh);
    });


    async function OnJobChangedCallback(
        _progress: number,
        changedJob: DownloadTask,
    ) {
        progress = changedJob.Progress.Value;
        status = changedJob.Status.Value;
    }

    async function OnJobStatusChangedCallback(
        _status: Status,
        changedJob: DownloadTask,
    ) {
        OnJobChangedCallback(changedJob.Progress.Value, changedJob);
        onUpdate();
    }

    onMount(() => {
        OnJobChangedCallback(job.Progress.Value, job);
        job.Status.Subscribe(OnJobStatusChangedCallback);
        job.Progress.Subscribe(OnJobChangedCallback);
    });
    onDestroy(() => {
        job.Status.Unsubscribe(OnJobStatusChangedCallback);
        job.Progress.Unsubscribe(OnJobChangedCallback);
    });

    const StatusIcons: Record<Status, 'active' | 'finished' | 'error'> = {
        [Status.Queued]: undefined,
        [Status.Paused]: undefined,
        [Status.Downloading]: 'active',
        [Status.Processing]: 'active',
        [Status.Failed]: 'error',
        [Status.Completed]: 'finished',
    };
</script>

<div class="task">
    <div class="progress">
        <ProgressBar
            status={StatusIcons[status]}
            size="sm"
            value={status === Status.Processing
                ? 100
                : progress * 100}
        >
            {#snippet labelChildren()}
                <div class="label">
                    {job.Media.Title} · {status}
                    {#if status === Status.Queued && restriction} · Waiting for access: {restriction}{/if}
                    {#if status === Status.Failed && job.Errors.Value.length > 0}
                        <Button
                            kind="danger-ghost"
                            size="small"
                            icon={WarningHexFilled}
                            iconDescription={job.Errors.Value[0]?.message || 'error message missing'}
                            on:click={(e) => {
                                taskerror = job;
                                e.stopPropagation();
                            }}
                        />
                    {/if}
                </div>
            {/snippet}
        </ProgressBar>
    </div>
    <div class="action">
        {#if status === Status.Queued}
            <button onclick={() => HakuNeko.DownloadManager.Control('first', job)}>Move first</button>
        {/if}
        {#if status === Status.Queued || status === Status.Downloading}
            <button onclick={() => HakuNeko.DownloadManager.Control('pause', job)}>Pause</button>
        {:else if status === Status.Paused}
            <button onclick={() => HakuNeko.DownloadManager.Control('resume', job)}>Resume</button>
        {:else if status === Status.Failed}
            <button onclick={() => HakuNeko.DownloadManager.Control('retry', job)}>Retry</button>
        {/if}
        <Button
            kind="ghost"
            size="small"
            icon={TrashCan}
            iconDescription="Delete"
            on:click={(e) => {
                window.HakuNeko.DownloadManager.Dequeue(job);
                e.stopPropagation();
            }}
        />
    </div>
</div>

<style>
    .task {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 1em;
        width: 100%;
        padding-left: 4em;
    }
    .progress {
        min-width: 0;
    }
    .progress :global(.bx--progress-bar__label-text) {
        min-width: 0;
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .label {
        display: inline;
    }
    .label :global(button) {
        min-height: unset;
    }
</style>
