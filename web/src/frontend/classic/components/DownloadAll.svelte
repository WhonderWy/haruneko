<script lang="ts">
    import { onDestroy } from 'svelte';
    let { compact = false, inline = false } = $props();
    const scheduler = HakuNeko.AutoDownloadScheduler;
    let report = $state.raw(scheduler.Report.Value);
    const update = () => report = scheduler.Report.Value;
    scheduler.Report.Subscribe(update);
    onDestroy(() => scheduler.Report.Unsubscribe(update));
    const busy = $derived(report && !report.finished);
</script>

<div class:compact class:inline>
    <button disabled={busy} onclick={() => scheduler.CheckAndDownload()}
        title="As a user who wants everything up to date, I want to download missing chapters from all bookmarked series, including viewed chapters, so my library is complete in one go.">Download ALL series</button>
    {#if busy}
        <button class="stop" onclick={() => scheduler.Cancel()}>Stop scan</button>
        {#if !compact}
            <progress aria-label="Series checked" max={report.total || 1} value={report.checked + report.failed + report.skippedSeries}></progress>
            {report.current}
        {/if}
    {/if}
    <span role="status">
        {#if report?.finished && (!compact || report.error)}
            {report.error || `${report.cancelled ? 'Stopped · ' : ''}${report.checked}/${report.total} series checked · ${report.skippedSeries} skipped · ${report.failed} errors · ${report.found} candidates · ${report.accepted} queued`}
            {#if !compact}
                {#each Object.entries(report.skipped) as [reason, count]} · {count} {reason}{/each}
            {/if}
        {/if}
    </span>
</div>

<style>
    div { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-block: .5rem; }
    .inline { margin: 0; }
    .compact { margin: 0; font-size: .8rem; }
    button { border: none; background: var(--cds-button-primary, #0f62fe); color: white; padding: .55rem .8rem; cursor: pointer; }
    button:disabled { opacity: .6; cursor: progress; }
    .compact button { padding: .3rem .5rem; }
    .stop { background: #a2191f; }
</style>
