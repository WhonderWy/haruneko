<script lang="ts">
    import type { Bookmark } from '../../../engine/providers/Bookmark';
    import { Key } from '../../../engine/SettingsGlobal';
    import type { Check, Numeric, Text } from '../../../engine/SettingsManager';
    import type { SeriesPolicy } from '../../../engine/DownloadPolicy';
    import type { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { InteractiveFileContentProvider } from '../../../engine/InteractiveFileContentProvider';
    import { CreateRemoteProcedureCallContract } from '../../../engine/platform/RemoteProcedureCallContract';
    import { accessLabels, pageUrl } from '../../../engine/ChapterIndicators';
    import { FetchWindowScreenshot } from '../../../engine/platform/FetchProvider';
    import { ComboBox } from 'carbon-components-svelte';
    import DownloadPages from './DownloadPages.svelte';
    import IndicatorInspector from './IndicatorInspector.svelte';
    import SettingsModal from './settings/SettingsModal.svelte';
    import { UiState } from '../stores/UiState.svelte';

    function shouldFilterItem(item: { text: string }, value: string) {
        return !value || item.text.toLowerCase().includes(value.toLowerCase());
    }

    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const auto = HakuNeko.AutoDownloadScheduler;
    const library = HakuNeko.DownloadDirectoryScanner;
    const scope = HakuNeko.SettingsManager.OpenScope();
    const enabled = scope.Get<Check>(Key.CheckNewContent);
    const schedule = scope.Get<Check>(Key.DownloadScheduleEnabled);
    const defaultDays = scope.Get<Numeric>(Key.DownloadScheduleInterval);
    const { Path: path, Directory: folder } = HakuNeko.MediaFolder;
    const command = scope.Get<Text>(Key.PostCommand);
    let { tab, failures, revision, report, counts, onTab }: {
        tab: string; failures: typeof manager.Failures; revision: number;
        report: typeof auto.Report.Value; counts: DownloadQueue['counts']; onTab: (tab: string) => void;
    } = $props();
    let screenshots = $state<Record<string, string>>({});
    let capturing = $state('');
    function viewLog(site: string, series: string, chapter?: string) {
        query = [site, series, chapter].filter(Boolean).join(' ');
        showHistory = true;
        historyPage = 0;
        onTab('Settings & History');
    }
    async function capture(site: string, series: string, chapterId: string, key: string) {
        const plugin = HakuNeko.PluginController.WebsitePlugins.find(p => p.Identifier === site);
        const url = plugin ? pageUrl(plugin.URI, series) : undefined;
        if (!url) { message = 'No page URL available for this chapter.'; return; }
        capturing = key;
        try { screenshots[key] = await FetchWindowScreenshot(new Request(url), chapterId); }
        catch (error) { message = `Screenshot unavailable: ${error}`; }
        finally { capturing = ''; }
    }
    let refresh = $state(0);
    let message = $state('');
    let query = $state('');
    let term = $state('');
    let filter = $state('');
    let openSettings = $state(false);
    let skipGroup = $state('');
    let skipPage = $state(0);
    let failurePage = $state(0);
    let historyPage = $state(0);
    let findingsPage = $state(0);
    let showAll = $state(false);
    let showFailures = $state(true);
    let showLibrary = $state(true);
    let showSchedule = $state(true);
    let showHistory = $state(false);
    let failuresSection = $state(UiState.downloadSubTabs['Failures'] ?? 'failures');
    let settingsSection = $state(UiState.downloadSubTabs['Settings & History'] ?? 'schedule');
    let librarySection = $state(UiState.downloadSubTabs['Library'] ?? 'series');
    let free = $state<number>();
    let series = $state('');
    let target = $state('');
    const changed = () => refresh++;
    let bookmarks = $state.raw<Bookmark[]>([]);
    const selected = $derived(bookmarks.find(b => b.StorageKey === series));
    const controls = [
        ['parallel', 'Concurrent chapters', 1, 8], ['kib', 'Bandwidth (KiB/s, 0 unlimited)', 0, 1000000],
        ['reserve', 'Free space reserve (MiB)', 0, 10000000], ['start', 'Batch start hour', 0, 23],
        ['end', 'Batch end hour (same = all day)', 0, 23], ['threshold', 'Failures before suspension', 1, 100],
        ['recoveryHours', 'Hours before retry', 1, 720], ['retentionDays', 'Read archives: keep days (0 disables cleanup)', 0, 3650],
        ['unavailableAfter', '404s before marking unavailable', 1, 100], ['reviewAfter', 'Failures before review', 1, 100]
    ] as const;

    const busy = $derived(!!report && !report.finished);
    const settings = $derived({
        revision, refresh, ...policy.settings, automatic: enabled.Value, downloads: schedule.Value, command: command.Value
    });
    const snapshot = $derived({
        revision, refresh, report, path: path.Value, folder: folder.Value?.name, next: selected && auto.NextCheck(selected),
        pref: { ...policy.series[series] }, findings: library.findings, repair: library.repairs.length, expired: library.expired.length
    });
    const history = $derived.by(() => {
        if (tab !== 'Settings & History' || !showHistory) return [];
        const rows = settings.revision === revision ? policy.history : [];
        return term ? rows.filter(item => [item.site, item.series, item.chapter, item.result, item.detail].join(' ').toLowerCase().includes(term)) : rows.slice();
    });
    const filtered = $derived(filter ? failures.filter(entry => entry.failure.hold === filter) : failures);
    const recovered = $derived(failures.filter(entry => manager.Recovered(entry.key)).length);
    const all = $derived(report && auto.LastAll);
    const groups = $derived(Object.groupBy(all?.details ?? [], row => `${row.chapter === undefined ? 'Series' : 'Chapters'} · ${row.reason}`));
    const skipped = $derived(skipGroup ? groups[skipGroup] ?? [] : all?.details ?? []);
    const format = (time: number) => new Date(time).toLocaleString();
    async function reveal() {
        const root = await HakuNeko.MediaFolder.Resolve();
        if (!root) throw new Error('Verify the media folder in Settings.');
        await CreateRemoteProcedureCallContract().ShowItemInFolder(root);
    }
    let checkedAt = 0;
    let checkedPath: string;
    let checkedFolder: typeof folder.Value;
    async function refreshSpace() {
        if (path.Value === checkedPath && folder.Value === checkedFolder && Date.now() - checkedAt < 30000) return;
        free = undefined;
        const current = checkedPath = path.Value;
        const directory = checkedFolder = folder.Value;
        try {
            const value = await manager.CheckSpace();
            if (current === path.Value && directory === folder.Value) {
                free = value;
                checkedAt = Date.now();
            }
        } catch (error) {
            if (current === path.Value && directory === folder.Value) message = String(error);
        }
    }
    $effect(() => {
        if (tab !== 'Library' && tab !== 'Indicators') return;
        const entries = HakuNeko.BookmarkPlugin.Entries;
        const collator = new Intl.Collator();
        const update = () => bookmarks = [...entries.Value].sort((a, b) => collator.compare(a.Title, b.Title));
        update();
        entries.Subscribe(update);
        return () => entries.Unsubscribe(update);
    });
    $effect(() => {
        if (tab !== 'Library') return;
        const clock = setInterval(changed, 60000);
        path.Subscribe(changed);
        folder.Subscribe(changed);
        path.Subscribe(refreshSpace);
        folder.Subscribe(refreshSpace);
        void refreshSpace();
        return () => {
            clearInterval(clock);
            path.Unsubscribe(changed);
            folder.Unsubscribe(changed);
            path.Unsubscribe(refreshSpace);
            folder.Unsubscribe(refreshSpace);
        };
    });
    $effect(() => {
        if (tab !== 'Settings & History') return;
        for (const setting of [enabled, schedule, command]) setting.Subscribe(changed);
        return () => {
            for (const setting of [enabled, schedule, command]) setting.Unsubscribe(changed);
        };
    });
    $effect(() => {
        if (tab !== 'Settings & History' || !showHistory) return;
        const value = query.trim().toLowerCase();
        const timer = setTimeout(() => {
            if (value !== term) historyPage = 0;
            term = value;
        }, 150);
        return () => clearTimeout(timer);
    });
    async function act(action: () => Promise<unknown>, done = '') {
        message = '';
        try {
            await action();
            message = done;
        } catch (error) {
            if (error?.name !== 'AbortError') message = String(error);
        }
        changed();
    }
    function save() {
        void policy.Save();
        manager.Process();
    }
    function configure(values: SeriesPolicy) {
        Object.assign(policy.series[series] ??= {}, values);
        save();
    }
    async function migrate() {
        const replacement = bookmarks.find(b => b.StorageKey === target);
        if (!replacement || !selected || !confirm(`Replace ${selected.Title} with ${replacement.Title} (${replacement.Parent.Title})?`)) return;
        await HakuNeko.BookmarkPlugin.Migrate(selected, replacement);
        policy.series[target] = { ...policy.series[series], ...policy.series[target], primary: '', alias: policy.Title(selected) };
        for (const pref of Object.values(policy.series)) if (pref.primary === series) pref.primary = target;
        delete policy.series[series];
        await HakuNeko.ItemflagManager.LoadContainerFlags(replacement);
        series = target;
        target = '';
        save();
    }
    async function diagnostics() {
        const rows = policy.history.map(({ time, site, result }) => ({ time, site, result }));
        const states = Object.keys(policy.sites).map(id => policy.Status(id));
        const websites = Object.entries(Object.groupBy(states, value => value)).map(([state, list]) => `${list.length} ${state}`).join(' · ');
        const data = { results: rows, queue: { failed: counts.failed, pending: counts.queued }, websites };
        await new InteractiveFileContentProvider().SaveFile(new Blob([JSON.stringify(data, null, 2)]), { suggestedName: 'download-diagnostics.json' });
    }
</script>

{#if openSettings}
    <SettingsModal bind:isSettingsModalOpen={openSettings} selectedTab={0} />
{/if}
{#if message}<p role="status">{message}</p>{/if}
<IndicatorInspector {bookmarks} active={tab === 'Indicators'} />
{#if tab === 'Failures'}
    <div class="vlayout">
        <div class="vtabs" role="tablist" aria-orientation="vertical" aria-label="Failures">
            <button role="tab" aria-selected={failuresSection === 'all'} disabled={!all} onclick={() => { failuresSection = 'all'; UiState.setSubTab('Failures', 'all'); }}>Last Download ALL</button>
            <button role="tab" aria-selected={failuresSection === 'failures'} onclick={() => { failuresSection = 'failures'; UiState.setSubTab('Failures', 'failures'); }}>Chapter failures · {filtered.length}</button>
        </div>
        <div class="vpanel">
    {#if failuresSection === 'all' && all}
            <p>{all.total} series · {all.checked} checked · {all.skippedSeries} skipped · {all.failed} failed</p>
            <p>{all.accepted} chapters queued · {Object.values(all.skipped).reduce((n, count) => n + count, 0)} chapters skipped</p>
            <label class="field">Skip or failure reason
                <ComboBox id="skip-reason" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                    bind:selectedId={skipGroup} on:select={() => skipPage = 0}
                    items={[{ id: '', text: 'All reasons' }, ...Object.entries(groups).map(([label, rows]) => ({ id: label, text: `${label} (${rows.length})` }))]} />
            </label>
            <DownloadPages count={skipped.length} bind:page={skipPage} label="Skipped items" />
            <ul>
                {#each skipped.slice(skipPage * 50, (skipPage + 1) * 50) as row}
                    <li>{row.site} · {row.series} {row.chapter || ''} · <strong>{row.reason}</strong>
                        {#if row.indicator} · <strong>{row.indicator}</strong>{/if}
                        {#if row.inferred} · <em>{row.inferred}</em>{/if}
                        {#if row.text}<p>{row.text}</p>{/if}
                        <p>
                            {#if row.url}<a href={row.url} target="_blank" rel="noreferrer">Open page</a>{/if}
                            <button onclick={() => viewLog(row.site, row.series, row.chapter)}>View log</button>
                        </p>
                    </li>
                {/each}
            </ul>
    {/if}
    {#if failuresSection === 'failures'}
        <div class="fieldgrid">
            <label class="field">Chapter status
                <ComboBox id="failure-filter" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                    bind:selectedId={filter} on:select={() => failurePage = 0}
                    items={[{ id: '', text: 'All failures' }, { id: 'Unavailable', text: 'Unavailable' }, { id: 'Needs review', text: 'Needs review' }]} />
            </label>
            <button class="dm-btn" disabled={busy || !recovered} onclick={() => act(() => auto.Run('recovered'))}>Retry recovered websites ({recovered})</button>
        </div>
        <DownloadPages count={filtered.length} bind:page={failurePage} label="Chapter failures" />
        <ul>
            {#each filtered.slice(failurePage * 50, (failurePage + 1) * 50) as entry (entry.key)}
                {@const row = entry.failure}
                {@const match = manager.FailureIndicator(row)}
                <li class="failure">
                    <div>
                        <strong>{row.title} · {row.chapter}</strong>
                        <p>{row.site} · {row.reason} · {entry.attemptCount} qualifying failures
                            {#if row.access && !match} · <span lang="ja">{accessLabels[row.access]}</span>{/if}
                        </p>
                        {#if row.row}<p>{[row.row.text, ...row.row.labels.filter(label => !row.row.text.includes(label))].join(' · ')}</p>{/if}
                        {#if match}<p>Batch skip: {match.label} · {match.access}</p>{/if}
                        {#if row.hold}
                            <p>{row.hold} · {row.access !== 'viewable' ? `Access: ${row.access}` : row.reason === 'parser' ? 'Waiting for parser update' : 'Manual retry or parser review'}</p>
                        {:else if !match}
                            <p>{row.retry ? 'Ready after parser review' : `Retry eligible ${format(entry.nextAttempt)}`}</p>
                        {/if}
                        <p>
                            {#if row.url}<a href={row.url} target="_blank" rel="noreferrer">Open page</a>{/if}
                            <button onclick={() => viewLog(row.site, row.series, row.chapter)}>View log</button>
                            <button disabled={capturing === entry.key} onclick={() => capture(row.site, row.series, row.id, entry.key)}>{capturing === entry.key ? 'Capturing…' : 'Screenshot'}</button>
                        </p>
                        {#if screenshots[entry.key]}<img src={screenshots[entry.key]} alt={`Screenshot of ${row.chapter} on ${row.site}`} />{/if}
                    </div>
                    <button aria-label={`Retry ${row.title} ${row.chapter} on ${row.site}`} onclick={() => act(() => manager.RetryChapter(entry.key))}>Retry</button>
                </li>
            {:else}
                <li>No matching chapter failures.</li>
            {/each}
        </ul>
    {/if}
        </div>
    </div>
{:else if tab === 'Settings & History'}
    <div class="vlayout">
        <div class="vtabs" role="tablist" aria-orientation="vertical" aria-label="Settings and history">
            <button role="tab" aria-selected={settingsSection === 'schedule'} onclick={() => { settingsSection = 'schedule'; UiState.setSubTab('Settings & History', 'schedule'); }}>Schedule &amp; limits</button>
            <button role="tab" aria-selected={settingsSection === 'history'} onclick={() => { settingsSection = 'history'; UiState.setSubTab('Settings & History', 'history'); }}>History &amp; backup</button>
        </div>
        <div class="vpanel">
    {#if settingsSection === 'schedule'}
        <div class="fieldgrid">
            <label class="field check"><input type="checkbox" checked={settings.automatic} onchange={e => enabled.Value = e.currentTarget.checked} /> Check bookmarks automatically</label>
            <label class="field check"><input type="checkbox" checked={settings.downloads} onchange={e => {
                schedule.Value = e.currentTarget.checked;
                save();
            }} /> Download new unviewed chapters automatically</label>
            {#each controls as [key, label, min, max]}
                <label class="field"><span>{label}</span><input class="narrow" type="number" {min} {max} required value={settings[key]} onchange={e => {
                    if (e.currentTarget.reportValidity()) {
                        policy.settings[key] = e.currentTarget.valueAsNumber;
                        save();
                    }
                }} /></label>
            {/each}
            <label class="field"><span>Post Command (must match HARUNEKO_POST_DOWNLOAD)</span><input value={settings.command} onchange={e => command.Value = e.currentTarget.value.trim()} /></label>
        </div>
    {:else}
        <div class="actions">
            <button onclick={() => act(diagnostics)}>Export diagnostics</button>
            <button onclick={() => act(() => HakuNeko.LibraryBackup.Export())}>Back up library</button>
            <button disabled={busy} onclick={() => {
                if (confirm('Merge bookmarks and restore saved preferences, reading progress and history?')) void act(async () => {
                    await HakuNeko.LibraryBackup.Restore();
                    manager.Process();
                }, 'Backup restored');
            }}>Restore backup</button>
            <button onclick={() => act(() => manager.ClearFailures(), 'Failure history cleared')}>Clear failures</button>
        </div>
        <label>Search history<input type="search" bind:value={query} /></label>
        <DownloadPages count={history.length} bind:page={historyPage} label="History" />
        <ol>{#each history.slice(historyPage * 50, (historyPage + 1) * 50) as row}
            <li>{format(row.time)} · {row.site} · {row.series} {row.chapter} · {row.result} {row.detail || ''}
                {#if row.url} · <a href={row.url} target="_blank" rel="noreferrer">Open page</a>{/if}
            </li>
        {/each}</ol>
    {/if}
        </div>
    </div>
{:else if tab === 'Library'}
    <div class="actions">
        <button disabled={busy} onclick={() => auto.Run('verify')}>Verify library</button>
        <button onclick={() => openSettings = true}>Folder settings</button>
        <button onclick={() => act(reveal)} disabled={!snapshot.path}>Show folder</button>
    </div>
    <p>Media Directory: {snapshot.path || snapshot.folder || 'Choose a folder in Settings'}
        {#if free != null} · {(free / 1073741824).toFixed(1)} GiB free ({snapshot.path ? 'disk' : 'browser quota'}){/if}
    </p>
    <div class="vlayout">
        <div class="vtabs" role="tablist" aria-orientation="vertical" aria-label="Library">
            <button role="tab" aria-selected={librarySection === 'series'} onclick={() => { librarySection = 'series'; UiState.setSubTab('Library', 'series'); }}>Series &amp; sources</button>
            <button role="tab" aria-selected={librarySection === 'findings'} onclick={() => { librarySection = 'findings'; UiState.setSubTab('Library', 'findings'); }}>Findings ({snapshot.findings.length})</button>
        </div>
        <div class="vpanel">
    {#if librarySection === 'series'}
        <label class="field">Bookmarked series
            <ComboBox id="library-series" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                bind:selectedId={series} on:select={() => target = ''}
                items={bookmarks.map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))} />
        </label>
        {#if selected}
            {@const pref = snapshot.pref}
            <p>Next check: {snapshot.next} {pref.listFailures ? `· ${pref.listFailures} failed checks` : ''}</p>
            <div class="fieldgrid">
                <label class="field"><span>Folder alias</span><input value={pref.alias || ''} onchange={e => configure({ alias: e.currentTarget.value.trim() })} /></label>
                <label class="field"><span>Check interval</span>
                    <ComboBox size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                        selectedId={pref.cadence || 'adaptive'} on:select={event => configure({ cadence: event.detail.selectedId as SeriesPolicy['cadence'] })}
                        items={[
                            { id: 'adaptive', text: 'Adaptive (1–30 days)' },
                            { id: 'weekly', text: 'Weekly releases (daily)' },
                            { id: 'monthly', text: 'Monthly releases (5 days)' },
                            { id: 'custom', text: 'Custom' },
                            { id: 'completed', text: 'Completed (manual only)' },
                            { id: 'suspended', text: 'Suspended' },
                        ]} />
                </label>
                {#if pref.cadence === 'custom'}
                    <label class="field"><span>Days</span><input class="narrow" type="number" min="1" max="365" value={pref.days || defaultDays.Value} required onchange={e => e.currentTarget.reportValidity() && configure({ days: e.currentTarget.valueAsNumber })} /></label>
                {/if}
                <label class="field"><span>Preferred source for this alternative</span>
                    <ComboBox size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                        selectedId={pref.primary || ''} on:select={event => {
                            const primary = event.detail.selectedId;
                            const source = bookmarks.find(b => b.StorageKey === primary);
                            if (source) {
                                const parent = policy.series[primary] ??= {};
                                parent.alias ||= source.Title;
                            }
                            configure({ primary });
                        }}
                        items={[{ id: '', text: 'Use this series first' }, ...bookmarks.filter(b => b !== selected && !policy.series[b.StorageKey]?.primary).map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))]} />
                </label>
                <label class="field"><span>Chapter number offset</span><input class="narrow" type="number" value={pref.offset || 0} onchange={e => configure({ offset: e.currentTarget.valueAsNumber || 0 })} /></label>
                <label class="field"><span>Language code for ComicInfo</span><input value={pref.language || ''} onchange={e => configure({ language: e.currentTarget.value.trim() })} /></label>
                <label class="field"><span>Ignore gaps (comma-separated)</span><input value={pref.ignored || ''} onchange={e => configure({ ignored: e.currentTarget.value })} /></label>
                <label class="field"><span>Move bookmark to</span>
                    <ComboBox size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                        bind:selectedId={target}
                        items={bookmarks.filter(b => b !== selected && !b.IsOrphaned).map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))} />
                </label>
                <button class="dm-btn span2" disabled={!target || busy} onclick={() => act(migrate)}>Migrate bookmark</button>
            </div>
        {/if}
        <div class="actions">
            <button class="dm-btn" disabled={busy || !snapshot.repair} onclick={() => act(async () => {
                const result = await manager.EnqueueWithOptions(library.repairs);
                return result;
            }, 'Repair queue updated')}>Repair missing or incomplete ({snapshot.repair})</button>
            <button class="dm-btn" disabled={busy || !snapshot.expired} onclick={() => {
                if (confirm('Delete unchanged, previously viewed archives older than the retention limit?')) {
                    void act(async () => alert(`${await auto.RemoveRead()} read archives removed`));
                }
            }}>Clean up read archives</button>
        </div>
    {:else}
        <DownloadPages count={snapshot.findings.length} bind:page={findingsPage} label="Library findings" />
        <ul>{#each snapshot.findings.slice(findingsPage * 50, (findingsPage + 1) * 50) as finding}<li>{finding}</li>{/each}</ul>
    {/if}
        </div>
    </div>
{/if}

<style>
    .vlayout { display: grid; grid-template-columns: 12rem minmax(0, 1fr); gap: 1rem; align-items: start; }
    .vtabs { display: flex; flex-direction: column; gap: .25rem; position: sticky; top: 0; }
    .vtabs button { height: 2.25rem; padding: 0 .75rem; text-align: left; color: inherit; background: var(--cds-layer, #333);
        border: 1px solid var(--cds-border-strong, #888); border-left: 3px solid transparent; cursor: pointer; }
    .vtabs button[aria-selected='true'] { border-left-color: var(--cds-link-primary, #78a9ff); font-weight: 600; background: var(--cds-layer-hover, #555); }
    .vtabs button:hover:enabled { background: var(--cds-layer-hover, #555); }
    .vtabs button:disabled { opacity: .55; cursor: default; }
    .vpanel { min-width: 0; }
    .fieldgrid { display: grid; grid-template-columns: minmax(12rem, 16rem) minmax(0, 1fr); gap: .5rem 1rem; align-items: center; margin-block: .6rem; }
    .fieldgrid .field { display: contents; }
    .fieldgrid .field > span { line-height: 1.3; }
    .fieldgrid .field.check { grid-column: 1 / -1; display: flex; align-items: center; gap: .5rem; }
    .fieldgrid .field input, .fieldgrid .field :global(.bx--combo-box) { width: 100%; }
    .fieldgrid .narrow { width: 7rem; justify-self: start; }
    .fieldgrid .span2 { grid-column: 1 / -1; justify-self: start; }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-block: .6rem; }
    button, input { background: var(--cds-layer, #333); color: inherit; border: 1px solid var(--cds-border-strong, #888); padding: .4rem; }
    button { cursor: pointer; height: 2.25rem; padding: 0 .75rem; display: inline-flex; align-items: center; justify-content: center; gap: .4rem; }
    button:hover:enabled { background: var(--cds-layer-hover, #555); }
    button:disabled { opacity: .55; cursor: default; }
    .dm-btn { height: 2.25rem; padding: 0 .75rem; }
    input:not([type='checkbox']) { display: block; width: 100%; }
    p, li { font-size: .875rem; line-height: 1.5; }
    ul, ol { margin-top: .5rem; }
    li { padding: .3rem; }
    .failure { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding-block: .6rem; border-bottom: 1px solid var(--cds-border-subtle, #888); }
    .failure img { display: block; max-width: 100%; border: 1px solid var(--cds-border-strong, #888); margin-top: .5rem; }
    .failure p { margin: 0; }
</style>
