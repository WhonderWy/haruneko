<script lang="ts">
    let { count, size = 50, page = $bindable(), label }: {
        count: number; size?: number; page: number; label: string;
    } = $props();
    const last = $derived(Math.max(0, Math.ceil(count / size) - 1));
    $effect(() => {
        if (page > last) page = last;
    });
</script>

{#if last}
    <nav aria-label={label}>
        <button disabled={!page} onclick={() => page--}>Previous</button>
        <span>{page * size + 1}–{Math.min(count, (page + 1) * size)} of {count}</span>
        <button disabled={page >= last} onclick={() => page++}>Next</button>
    </nav>
{/if}

<style>
    nav { display: flex; align-items: center; justify-content: end; gap: .75rem; font-size: .875rem; margin-block: .5rem; }
</style>
