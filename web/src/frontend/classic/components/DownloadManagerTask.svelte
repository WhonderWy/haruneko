<script lang="ts">
    // TODO: text-overflow not working
    import { Button, ProgressBar } from 'carbon-components-svelte';
    import TrashCan from 'carbon-icons-svelte/lib/TrashCan.svelte';
    import WarningHexFilled from 'carbon-icons-svelte/lib/WarningHexFilled.svelte';

    import type { DownloadTask } from '../../../engine/DownloadTask';
    import { Status } from '../../../engine/DownloadTask';
    import { Chapter } from '../../../engine/providers/MangaPlugin';
    import { accessLabels } from '../../../engine/ChapterIndicators';

    interface Props {
        job: DownloadTask;
        taskerror: DownloadTask;
    };
    let { job, taskerror = $bindable() }: Props = $props();
    let status = $state(Status.Queued);
    let waitingToSave = $state(false);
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


    $effect(() => {
        const task = job;
        let frame: number;
        const update = () => {
            progress = task.Progress.Value;
            status = task.Status.Value;
            waitingToSave = task.WaitingToSave.Value;
        };
        const schedule = () => frame ??= requestAnimationFrame(() => {
            frame = undefined;
            update();
        });
        update();
        task.Status.Subscribe(update);
        task.WaitingToSave.Subscribe(update);
        task.Progress.Subscribe(schedule);
        return () => {
            cancelAnimationFrame(frame);
            task.Status.Unsubscribe(update);
            task.WaitingToSave.Unsubscribe(update);
            task.Progress.Unsubscribe(schedule);
        };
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
                    {job.Media.Title} · {status === Status.Processing ? waitingToSave ? 'Waiting to save' : 'Saving'
                        : status === Status.Downloading ? 'Downloading' : status}
                    {#if status === Status.Queued && restriction} · Waiting for access: {restriction}{/if}
                    {#if status === Status.Failed && job.Errors.Value.length > 0}
                        <Button
                            kind="danger-ghost"
                            size="small"
                            icon={WarningHexFilled}
                            iconDescription={job.Errors.Value[0]?.message || 'error message missing'}
                            title="Shows the full error messages for this chapter."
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
            <button title="Moves this chapter to the front of the queue." onclick={() => HakuNeko.DownloadManager.Control('first', job)}>Move first</button>
        {/if}
        {#if status === Status.Queued || status === Status.Downloading}
            <button title="Pauses just this chapter — other downloads keep going." onclick={() => HakuNeko.DownloadManager.Control('pause', job)}>Pause</button>
        {:else if status === Status.Paused}
            <button title="Resumes this paused chapter." onclick={() => HakuNeko.DownloadManager.Control('resume', job)}>Resume</button>
        {:else if status === Status.Failed}
            <button title="Retries only this chapter — the rest of the queue is untouched." onclick={() => HakuNeko.DownloadManager.Control('retry', job)}>Retry</button>
        {/if}
        <Button
            kind="ghost"
            size="small"
            icon={TrashCan}
            iconDescription="Delete"
            title="Deletes just this task — the rest of the queue is untouched."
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
    .action { display: flex; align-items: center; gap: .5rem; }
    .action button, .action :global(.bx--btn) {
        height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
        color: inherit; background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); cursor: pointer;
    }
    .action :global(.bx--btn--ghost) { width: 2.25rem; padding: 0; }
</style>
