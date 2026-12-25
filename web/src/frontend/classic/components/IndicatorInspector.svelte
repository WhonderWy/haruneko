<script lang="ts">
    import { ComboBox } from 'carbon-components-svelte';
    import { Chapter } from '../../../engine/providers/MangaPlugin';

    function shouldFilterItem(item: { text: string }, value: string) {
        return !value || item.text.toLowerCase().includes(value.toLowerCase());
    }
    import type { Bookmark } from '../../../engine/providers/Bookmark';
    import { indicator, inspectIndicators, normalizeLabel, validRules, type IndicatorRules } from '../../../engine/ChapterIndicators';

    let { bookmarks, active }: { bookmarks: readonly Bookmark[]; active: boolean } = $props();
    let open = $state(true);
    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const sites = $derived(Map.groupBy(bookmarks.filter(b => !b.IsOrphaned), b => b.Parent.Identifier));
    let site = $state('');
    let phrase = $state('');
    let limit = $state(30);
    let draft = $state.raw<IndicatorRules>({});
    let message = $state('');
    let chapters = $state.raw<Chapter[]>([]);
    $effect(() => {
        if (!active || !open || !site) {
            chapters = [];
            return;
        }
        const lists = (sites.get(site) ?? []).map(bookmark => bookmark.Entries);
        const refresh = () => chapters = lists.flatMap(list => list.Value.filter((item): item is Chapter => item instanceof Chapter));
        refresh();
        for (const list of lists) list.Subscribe(refresh);
        return () => {
            for (const list of lists) list.Unsubscribe(refresh);
        };
    });
    const rows = $derived(inspectIndicators(chapters, draft));
    let saved = $state.raw<IndicatorRules>({});
    const preview = $derived.by(() => {
        const skipped: string[] = [];
        const restored: string[] = [];
        if (draft === saved) return { skipped, restored };
        for (const chapter of chapters) {
            const before = indicator(chapter, saved);
            const after = indicator(chapter, draft);
            if (!!before !== !!after) (after ? skipped : restored).push(`${chapter.Parent.Title} · ${chapter.Title}`);
        }
        return { skipped, restored };
    });

    function select(id: string) {
        site = id;
        draft = saved = policy.sites[id]?.indicators ?? {};
        phrase = message = '';
        limit = 30;
    }
    function toggle(label: string, builtin: boolean, enabled: boolean, remove = false) {
        const ignore = new Set(draft.ignore);
        const disabled = new Set(draft.disabled);
        if (remove) ignore.delete(label);
        else if (!builtin) ignore.add(label);
        if (enabled || remove) disabled.delete(label);
        else disabled.add(label);
        draft = { ignore: [...ignore], disabled: [...disabled] };
        message = '';
    }
    function add() {
        const label = normalizeLabel(phrase);
        if (!label) return;
        toggle(label, rows.some(row => row.label === label && row.builtin), true);
        phrase = '';
    }
    async function apply() {
        policy.Site(site).indicators = saved = draft;
        await policy.Save();
        manager.Process();
        message = policy.warning || 'Rules applied. Refresh the chapter lists to check for changed access.';
    }
</script>

{#if active}
<section aria-label="Indicator Inspector">
    <h3>Indicator Inspector</h3>
    {#if open}
    <p>Run Check for updates to load bookmarked chapters. Japanese status labels can exclude chapters from batches. Explicit website access takes priority.</p>
    <label class="field" title="As a user tuning one site's indicators, I want to pick the website, so rules apply only where the labels appear.">Website
        <ComboBox id="indicator-site" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
            selectedId={site} on:select={event => select(event.detail.selectedId)}
            items={[...sites].map(([id, group]) => ({ id, text: `${group[0].Parent.Title} (${group.length} series)` }))} />
    </label>
    {#if sites.has(site)}
        <p>{chapters.length} loaded chapters. Check a label to skip matches. Built-in rules match standalone labels. Custom rules match literal text anywhere in the row or its labels.</p>
        <form onsubmit={event => { event.preventDefault(); add(); }}>
            <label title="As a user who sees a custom status word on this site, I want to add it as a rule, so matching chapters are skipped from batches.">Custom phrase<input id="indicator-phrase" maxlength="100" bind:value={phrase} /></label>
            <button title="As a user adding a custom rule, I want to preview which chapters it would skip, so I can check it before applying." disabled={!normalizeLabel(phrase)}>Preview phrase</button>
        </form>
        <ul>
            {#each rows.slice(0, limit) as row (row.label)}
                {@const custom = draft.ignore?.includes(row.label)}
                <li>
                    <label>
                        <input type="checkbox" checked={(row.builtin || custom) && !draft.disabled?.includes(row.label)}
                            onchange={event => toggle(row.label, row.builtin, event.currentTarget.checked)} />
                        <strong>{row.label}</strong> · {row.count} {row.builtin ? '· Built-in' : custom ? '· Custom' : ''}
                    </label>
                    {#if custom}<button title="As a user who added a rule by mistake, I want to remove it, so the label stops filtering chapters." onclick={() => toggle(row.label, false, false, true)}>Remove</button>{/if}
                    {#if row.examples.length}<p>{row.examples.join(' / ')}</p>{/if}
                </li>
            {/each}
        </ul>
        {#if rows.length > limit}<button title="As a user reviewing many labels, I want to see more at a time, so I do not have to scroll through a long list." onclick={() => limit += 30}>Show more labels</button>{/if}
        <p id="indicator-preview" aria-live="polite">Preview: {preview.skipped.length} newly skipped · {preview.restored.length} no longer filtered by text</p>
        {#each preview.skipped.slice(0, 3) as name}<p>Skip: {name}</p>{/each}
        {#each preview.restored.slice(0, 3) as name}<p>Reconsider: {name}</p>{/each}
        {#if !validRules(draft)}<p>Use up to 100 rules of 100 characters each.</p>{/if}
        <button id="indicator-apply" title="As a user who edited indicator rules, I want to apply them, so future batch downloads respect the new filtering." disabled={!validRules(draft) || JSON.stringify(saved) === JSON.stringify(draft)} onclick={apply}>Apply rules</button>
        <button title="As a user who changed their mind, I want to discard edits, so the saved rules stay as they were." onclick={() => select(site)}>Discard changes</button>
        <p role="status">{message}</p>
    {/if}
    {/if}
</section>
{/if}

<style>
    section { font-size: .875rem; }
    h3 { font-size: 1rem; font-weight: 600; padding: .35rem 0; }
    p { line-height: 1.5; font-size: .875rem; margin-block: .4rem; }
    form { display: flex; flex-wrap: wrap; gap: .5rem; align-items: end; }
    form label { flex: 1 1 12rem; min-width: 0; }
    button, form input { background: var(--cds-layer, #333); color: inherit; border: 1px solid var(--cds-border-strong, #888); padding: .4rem; }
    form input { display: block; width: 100%; margin-top: .3rem; }
    .field { display: block; }
    .field :global(.bx--combo-box) { display: block; width: 100%; margin-top: .3rem; }
    button { cursor: pointer; height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem; }
    button:disabled { opacity: .55; cursor: default; }
    ul { max-height: 16rem; overflow: auto; margin-block: .6rem; }
    li { padding: .35rem; border-bottom: 1px solid var(--cds-border-subtle, #888); }
    li p { color: var(--cds-text-secondary); margin-left: 1.3rem; }
</style>
