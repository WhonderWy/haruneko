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
    import DownloadPages from './DownloadPages.svelte';
    import IndicatorInspector from './IndicatorInspector.svelte';
    import SettingsModal from './settings/SettingsModal.svelte';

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
    {#if all}
        <details bind:open={showAll}>
            <summary>Last Download ALL · {all.accepted} queued · {all.details.length} skipped or failed</summary>
            {#if showAll}
            <p>{all.total} series · {all.checked} checked · {all.skippedSeries} skipped · {all.failed} failed</p>
            <p>{all.accepted} chapters queued · {Object.values(all.skipped).reduce((n, count) => n + count, 0)} chapters skipped</p>
            <label for="skip-reason">Skip or failure reason</label>
            <select id="skip-reason" bind:value={skipGroup} onchange={() => skipPage = 0}>
                <option value="">All reasons</option>
                {#each Object.entries(groups) as [label, rows]}
                    <option value={label}>{label} ({rows.length})</option>
                {/each}
            </select>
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
        </details>
    {/if}
    <details bind:open={showFailures}>
        <summary>Chapter failures · {filtered.length} matching</summary>
        {#if showFailures}
        <div class="fields">
            <label for="failure-filter">Chapter status
                <select id="failure-filter" bind:value={filter} onchange={() => failurePage = 0}>
                    <option value="">All failures</option>
                    <option>Unavailable</option>
                    <option>Needs review</option>
                </select>
            </label>
            <button disabled={busy || !recovered} onclick={() => act(() => auto.Run('recovered'))}>Retry recovered websites ({recovered})</button>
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
    </details>
{:else if tab === 'Settings & History'}
    <details bind:open={showSchedule}>
        <summary>Schedule and limits</summary>
        <div class="fields">
            <label><input type="checkbox" checked={settings.automatic} onchange={e => enabled.Value = e.currentTarget.checked} /> Check bookmarks automatically</label>
            <label><input type="checkbox" checked={settings.downloads} onchange={e => {
                schedule.Value = e.currentTarget.checked;
                save();
            }} /> Download new unviewed chapters automatically</label>
            {#each controls as [key, label, min, max]}
                <label>{label}<input type="number" {min} {max} required value={settings[key]} onchange={e => {
                    if (e.currentTarget.reportValidity()) {
                        policy.settings[key] = e.currentTarget.valueAsNumber;
                        save();
                    }
                }} /></label>
            {/each}
            <label>Post Command (must match HARUNEKO_POST_DOWNLOAD)<input value={settings.command} onchange={e => command.Value = e.currentTarget.value.trim()} /></label>
        </div>
    </details>
    <details bind:open={showHistory}>
        <summary>History, diagnostics and backup</summary>
        {#if showHistory}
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
    </details>
{:else if tab === 'Library'}
    <div class="actions">
        <button disabled={busy} onclick={() => auto.Run('verify')}>Verify library</button>
        <button onclick={() => openSettings = true}>Folder settings</button>
        <button onclick={() => act(reveal)} disabled={!snapshot.path}>Show folder</button>
    </div>
    <p>Media Directory: {snapshot.path || snapshot.folder || 'Choose a folder in Settings'}
        {#if free != null} · {(free / 1073741824).toFixed(1)} GiB free ({snapshot.path ? 'disk' : 'browser quota'}){/if}
    </p>
    <details bind:open={showLibrary}>
        <summary>Series, sources and library ({snapshot.findings.length} findings)</summary>
        {#if showLibrary}
        <label>Bookmarked series
            <select bind:value={series} onchange={() => target = ''}>
                <option value="">Choose series</option>
                {#each bookmarks as b}<option value={b.StorageKey}>{b.Title} · {b.Parent.Title}</option>{/each}
            </select>
        </label>
        {#if selected}
            {@const pref = snapshot.pref}
            <p>Next check: {snapshot.next} {pref.listFailures ? `· ${pref.listFailures} failed checks` : ''}</p>
            <div class="fields">
                <label>Folder alias<input value={pref.alias || ''} onchange={e => configure({ alias: e.currentTarget.value.trim() })} /></label>
                <label>Check interval
                    <select value={pref.cadence || 'adaptive'} onchange={e => configure({ cadence: e.currentTarget.value as SeriesPolicy['cadence'] })}>
                        <option value="adaptive">Adaptive (1–30 days)</option>
                        <option value="weekly">Weekly releases (daily)</option>
                        <option value="monthly">Monthly releases (5 days)</option>
                        <option value="custom">Custom</option>
                        <option value="completed">Completed (manual only)</option>
                        <option value="suspended">Suspended</option>
                    </select>
                </label>
                {#if pref.cadence === 'custom'}
                    <label>Days<input type="number" min="1" max="365" value={pref.days || defaultDays.Value} required onchange={e => e.currentTarget.reportValidity() && configure({ days: e.currentTarget.valueAsNumber })} /></label>
                {/if}
                <label>Preferred source for this alternative
                    <select value={pref.primary || ''} onchange={e => {
                        const primary = e.currentTarget.value;
                        const source = bookmarks.find(b => b.StorageKey === primary);
                        if (source) {
                            const parent = policy.series[primary] ??= {};
                            parent.alias ||= source.Title;
                        }
                        configure({ primary });
                    }}>
                        <option value="">Use this series first</option>
                        {#each bookmarks.filter(b => b !== selected && !policy.series[b.StorageKey]?.primary) as b}
                            <option value={b.StorageKey}>{b.Title} · {b.Parent.Title}</option>
                        {/each}
                    </select>
                </label>
                <label>Chapter number offset<input type="number" value={pref.offset || 0} onchange={e => configure({ offset: e.currentTarget.valueAsNumber || 0 })} /></label>
                <label>Language code for ComicInfo<input value={pref.language || ''} onchange={e => configure({ language: e.currentTarget.value.trim() })} /></label>
                <label>Ignore gaps (comma-separated)<input value={pref.ignored || ''} onchange={e => configure({ ignored: e.currentTarget.value })} /></label>
                <label>Move bookmark to
                    <select bind:value={target}>
                        <option value="">Choose replacement</option>
                        {#each bookmarks.filter(b => b !== selected && !b.IsOrphaned) as b}<option value={b.StorageKey}>{b.Title} · {b.Parent.Title}</option>{/each}
                    </select>
                </label>
                <button disabled={!target || busy} onclick={() => act(migrate)}>Migrate bookmark</button>
            </div>
        {/if}
        <div class="actions">
            <button disabled={busy || !snapshot.repair} onclick={() => act(async () => {
                const result = await manager.EnqueueWithOptions(library.repairs);
                return result;
            }, 'Repair queue updated')}>Repair missing or incomplete ({snapshot.repair})</button>
            <button disabled={busy || !snapshot.expired} onclick={() => {
                if (confirm('Delete unchanged, previously viewed archives older than the retention limit?')) {
                    void act(async () => alert(`${await auto.RemoveRead()} read archives removed`));
                }
            }}>Clean up read archives</button>
        </div>
        <DownloadPages count={snapshot.findings.length} bind:page={findingsPage} label="Library findings" />
        <ul>{#each snapshot.findings.slice(findingsPage * 50, (findingsPage + 1) * 50) as finding}<li>{finding}</li>{/each}</ul>
        {/if}
    </details>
{/if}

<style>
    details { border-bottom: 1px solid var(--cds-border-subtle, #888); padding: .5rem 0; }
    summary { cursor: pointer; font-weight: 600; padding: .35rem; }
    .actions, .fields { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-block: .6rem; }
    .fields > label { flex: 1 1 15rem; min-width: 0; }
    button, input, select { background: var(--cds-layer, #333); color: inherit; border: 1px solid var(--cds-border-strong, #888); padding: .4rem; }
    button { cursor: pointer; min-height: 2rem; }
    button:hover:enabled { background: var(--cds-layer-hover, #555); }
    button:disabled { opacity: .55; cursor: default; }
    select, input:not([type='checkbox']) { display: block; width: 100%; margin-top: .3rem; }
    p, li { font-size: .875rem; line-height: 1.5; }
    ul, ol { margin-top: .5rem; }
    li { padding: .3rem; }
    .failure { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding-block: .6rem; border-bottom: 1px solid var(--cds-border-subtle, #888); }
    .failure img { display: block; max-width: 100%; border: 1px solid var(--cds-border-strong, #888); margin-top: .5rem; }
    .failure p { margin: 0; }
</style>
