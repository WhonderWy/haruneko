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
    {#if busy}
        <button class="stop" onclick={() => scheduler.Cancel()}
            title="Stops the current scan. Downloads already queued keep running.">Stop scan</button>
    {:else}
        <button disabled={busy} onclick={() => scheduler.CheckAndDownload()}
            title="Downloads missing chapters from all bookmarked series in one go, including viewed chapters.">Download ALL series</button>
    {/if}
</div>

<style>
    div { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-block: .5rem; }
    .inline { margin: 0; }
    .inline button { min-width: 12rem; white-space: nowrap; }
    .compact { margin: 0; font-size: .8rem; }
    button { height: 2.25rem; padding: 0 .75rem; border: none; background: var(--cds-button-primary, #0f62fe); color: white; cursor: pointer; }
    button:disabled { opacity: .6; cursor: progress; }
    .compact button { padding: 0 .5rem; }
    .stop { background: #a2191f; }
</style>
