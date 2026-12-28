<script lang="ts">
    import { ComboBox } from 'carbon-components-svelte';
    import { defaultChapterWait, maxChapterWait, type ChapterWait, type WebsitePolicy } from '../../../engine/DownloadPolicy';
    import DownloadPages from './DownloadPages.svelte';
    import UpdateScheduleEditor from './UpdateScheduleEditor.svelte';

    function shouldFilterItem(item: { text: string }, value: string) {
        return !value || item.text.toLowerCase().includes(value.toLowerCase());
    }
    import { needsAttention, states, websiteStates } from './WebsiteHealth';

    let { active, now, revision }: { active: boolean; now: number; revision: number } = $props();
    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const format = (time: number) => new Date(time).toLocaleString();
    const attention = 'Needs attention';
    const columns = ['Website', 'Status', 'Reason', 'Next action'] as const;
    let filter = $state(attention);
    let search = $state('');
    let sort = $state(1);
    let descending = $state(false);
    let page = $state(0);
    let logPage = $state(0);
    let logOpen = $state(false);
    let expanded = $state('');
    const titles = $derived(new Map(HakuNeko.PluginController.WebsitePlugins.map(plugin => [plugin.Identifier, plugin.Title])));
    const incidents = $derived(active && revision >= 0 ? policy.history.filter(row => row.result.endsWith(' suspended')) : []);
    const rows = $derived.by(() => {
        if (!active) return [];
        const query = search.trim().toLowerCase();
        const ids = new Set([...titles.keys(), ...Object.keys(policy.sites)]);
        const results = [];
        for (const id of ids) {
            const site: WebsitePolicy = policy.sites[id] ?? {};
            const status = websiteStates(site, now);
            if (filter === attention ? !needsAttention(status) : filter !== 'All websites' && !status.some(s => s === filter)) continue;
            const title = titles.get(id) || id;
            const reasons = [
                site.manual && 'Manual suspension', site.paused && 'Paused by user',
                site.limitedUntil > now && 'HTTP 429', site.list?.reason && `Chapter list: ${site.list.reason}`,
                site.media?.reason && `Media: ${site.media.reason}`
            ].filter(Boolean).join(' · ');
            if (query && !`${title} ${id} ${reasons}`.toLowerCase().includes(query)) continue;
            const until = Math.max(site.limitedUntil || 0, site.list?.until || 0, site.media?.until || 0);
            const next = site.manual || site.paused ? 'Manual' : until > now ? `Eligible ${format(until)}`
                : status.includes('Testing') ? 'Next eligible check' : status.includes('Degraded') ? 'Monitoring' : '—';
            results.push({ id, title, site: { ...site }, wait: site.chapterWait ?? defaultChapterWait, status, reasons, next, until, revision });
        }
        return results.sort((a, b) => {
            const order = sort === 1 ? states.indexOf(a.status[0]) - states.indexOf(b.status[0])
                : sort === 2 ? collator.compare(a.reasons, b.reasons)
                    : sort === 3 ? a.until - b.until || collator.compare(a.next, b.next) : 0;
            return (order || collator.compare(a.title, b.title)) * (descending ? -1 : 1);
        });
    });
    function save(id: string, values: WebsitePolicy) {
        Object.assign(policy.Site(id), values);
        void policy.Save();
        manager.Process();
    }
    function reactivate(id: string) {
        const site = policy.Site(id);
        const changes: WebsitePolicy = { manual: false };
        for (const channel of ['list', 'media'] as const) {
            if (site[channel]?.until) changes[channel] = { success: site[channel].success };
        }
        save(id, changes);
    }
</script>

{#if active}
    <div class="tools">
        <label title="Filters websites by health status — find suspended or degraded sites first.">Show
            <ComboBox id="website-status" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                bind:selectedId={filter} on:select={() => page = 0}
                items={[attention, ...states, 'All websites'].map(option => ({ id: option, text: option }))} />
        </label>
        <label title="Searches websites by name or failure reason — jumps straight to the problem.">Search websites or reasons
            <input type="search" bind:value={search} oninput={() => page = 0} />
        </label>
        <span role="status">{rows.length} websites · {columns[sort]} {descending ? 'descending' : 'ascending'}</span>
    </div>
    <DownloadPages count={rows.length} size={25} bind:page label="Websites" />
    <div class="table">
        <table aria-label="Website health and limits">
            <colgroup>
                <col style="width: 28%" /><col style="width: 14%" /><col style="width: 24%" /><col style="width: 22%" /><col style="width: 12%" />
            </colgroup>
            <thead><tr>
                {#each columns as column, index}
                    <th scope="col" aria-sort={sort === index ? descending ? 'descending' : 'ascending' : undefined}>
                        <button onclick={() => {
                            descending = sort === index && !descending;
                            sort = index;
                            page = 0;
                        }}>{column} {sort === index ? descending ? '↓' : '↑' : ''}</button>
                    </th>
                {/each}
                <th scope="col">Controls</th>
            </tr></thead>
            <tbody>
                {#each rows.slice(page * 25, (page + 1) * 25) as row (row.id)}
                    {@const { id, title, status, site, wait } = row}
                    <tr data-site={id}>
                        <th scope="row">{title}<small>{id}</small></th>
                        <td>{#each status as state}<span class="badge" data-status={state}>{state}</span>{/each}</td>
                        <td>{row.reasons || '—'}</td>
                        <td>{row.next}
                            {#if site.limitedUntil > now}<small>Rate limit until {format(site.limitedUntil)}</small>{/if}
                        </td>
                        <td>
                            <button title="Details — failure history and per-site limits for this website." aria-expanded={expanded === id} onclick={() => expanded = expanded === id ? '' : id}>Details</button>
                            <button title="Pauses or resumes just this website — other sites keep downloading." onclick={() => manager.Control(site.paused ? 'resume' : 'pause', undefined, id)}>{site.paused ? 'Resume' : 'Pause'}</button>
                            {#if status.includes('Suspended')}
                                <button title="Reactivates a suspended website — batch downloads resume for this site only." onclick={() => reactivate(id)}>Reactivate</button>
                            {/if}
                        </td>
                    </tr>
                    {#if expanded === id}
                        <tr><td colspan="5" class="detail">
                            {#each ['list', 'media'] as channel}
                                {@const health = site[channel]}
                                <p><b>{channel === 'list' ? 'Chapter list' : 'Media'}</b>: {health?.failures || 0} failures · Last success: {health?.success ? format(health.success) : 'none'}
                                    {health?.suspendedAt ? ` · Suspended ${format(health.suspendedAt)}` : ''}
                                    {health?.until ? ` · Test eligible ${format(health.until)}` : ''}
                                </p>
                            {/each}
                            <UpdateScheduleEditor value={site.update} {now} save={update => {
                                policy.Site(id).update = update;
                                HakuNeko.AutoDownloadScheduler.Reschedule();
                            }} />
                            <div class="tools chapter-wait">
                                <label>Wait between chapters (ms)
                                    <select value={wait.mode} onchange={e => save(id, { chapterWait: { ...wait, mode: e.currentTarget.value as ChapterWait['mode'] } })}>
                                        <option value="flat">Flat</option>
                                        <option value="random">Random</option>
                                        <option value="progressive">Progressive</option>
                                    </select>
                                </label>
                                <label>{wait.mode === 'flat' ? 'Delay (ms)' : 'Minimum (ms)'}
                                    <input type="number" min="0" max={wait.mode === 'flat' ? maxChapterWait : wait.max} required value={wait.min}
                                        onchange={e => {
                                            const min = e.currentTarget.valueAsNumber;
                                            if (e.currentTarget.reportValidity()) save(id, { chapterWait: { ...wait, min, max: Math.max(min, wait.max) } });
                                            else e.currentTarget.valueAsNumber = wait.min;
                                        }} />
                                </label>
                                {#if wait.mode !== 'flat'}
                                    <label>Maximum (ms)
                                        <input type="number" min={wait.min} max={maxChapterWait} required value={wait.max}
                                            onchange={e => {
                                                if (e.currentTarget.reportValidity()) save(id, { chapterWait: { ...wait, max: e.currentTarget.valueAsNumber } });
                                                else e.currentTarget.valueAsNumber = wait.max;
                                            }} />
                                    </label>
                                {/if}
                            </div>
                            {#if wait.mode === 'progressive'}
                                <small>The wait doubles after each chapter up to the maximum and resets when this website’s queue empties.</small>
                            {/if}
                            <div class="tools">
                                <label title="Concurrent chapters for this site — fewer parallel requests keep slow sites from collapsing.">Concurrent chapters<input type="number" min="1" max="8" required value={site.parallel || 1}
                                    onchange={e => e.currentTarget.reportValidity() && save(id, { parallel: e.currentTarget.valueAsNumber })} /></label>
                                <label title="Per-site cooldown — retries wait longer than the global rule after this site fails.">Cooldown days (0 uses global)<input type="number" min="0" max="365" required value={site.cooldown || 0}
                                    onchange={e => e.currentTarget.reportValidity() && save(id, { cooldown: e.currentTarget.valueAsNumber })} /></label>
                                <label title="Sequential page loads — one page at a time for sites that break under parallel loads."><input type="checkbox" checked={site.sequential} onchange={e => save(id, { sequential: e.currentTarget.checked })} /> Download pages sequentially</label>
                            </div>
                            {#if !site.manual}<button title="Suspends batch downloads for this website only — manual downloads still work." onclick={() => save(id, { manual: true })}>Suspend batch downloads</button>{/if}
                            <button title="Retries only this site's failed chapters — healthy chapters are untouched." onclick={() => manager.Control('retry', undefined, id)}>Retry failed chapters</button>
                            {#each incidents.filter(event => event.site === id).slice(0, 5) as event}
                                <p>{format(event.time)} · {event.series} · {event.result} · {event.detail || ''}</p>
                            {/each}
                        </td></tr>
                    {/if}
                {:else}
                    <tr><td colspan="5">No matching websites. <button onclick={() => { search = ''; filter = 'All websites'; page = 0; }}>Show all websites</button></td></tr>
                {/each}
            </tbody>
        </table>
    </div>
    <details bind:open={logOpen}>
        <summary>Website suspension log ({incidents.length})</summary>
        {#if logOpen}
            <DownloadPages count={incidents.length} bind:page={logPage} label="Suspensions" />
            <ol>{#each incidents.slice(logPage * 50, (logPage + 1) * 50) as event}
                <li>{format(event.time)} · {event.site} · {event.series} · {event.result} · {event.detail || ''}</li>
            {/each}</ol>
        {/if}
    </details>
{/if}

<style>
    .tools { display: flex; align-items: end; flex-wrap: wrap; gap: .75rem; margin-block: .75rem; }
    .tools label { flex: 1 1 11rem; }
    .chapter-wait { flex-wrap: nowrap; }
    select, input:not([type=checkbox]) { display: block; width: 100%; margin-top: .35rem; }
    select, button, input { color: inherit; border: 1px solid var(--cds-border-strong, #888); padding: .4rem; background: var(--cds-layer, #333); }
    button { margin: .125rem; height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem; }
    button:hover { background: var(--cds-layer-hover, #555); }
    .table { overflow-x: auto; }
    table { width: 100%; min-width: 42rem; table-layout: fixed; line-height: 1.4; }
    th, td { padding: .5rem; vertical-align: top; text-align: left; border-bottom: 1px solid var(--cds-border-subtle, #888); }
    th { font-weight: 600; }
    th button { background: transparent; border: 0; padding: 0; font-weight: inherit; height: auto; margin: 0; }
    th:last-child { text-align: left; vertical-align: middle; }
    thead th, .detail { background: var(--cds-layer-accent, #444); }
    small { display: block; font-size: .75rem; font-weight: normal; color: var(--cds-text-secondary); }
    .badge { display: block; width: fit-content; padding: .1rem .4rem; margin-bottom: .2rem; border-left: 3px solid var(--cds-border-strong); }
    [data-status=Suspended] { border-color: var(--cds-support-error, #fa4d56); }
    [data-status=Paused], [data-status=Testing] { border-color: var(--cds-link-primary, #78a9ff); }
    [data-status="Rate limited"], [data-status=Degraded] { border-color: var(--cds-support-warning, #f1c21b); }
    summary { cursor: pointer; font-weight: 600; padding-block: 1rem; }
    li, p { font-size: .875rem; line-height: 1.5; margin-top: .4rem; }
</style>
