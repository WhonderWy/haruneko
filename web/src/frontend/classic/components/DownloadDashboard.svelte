<script lang="ts">
    import type { Bookmark } from '../../../engine/providers/Bookmark';
    import { Key } from '../../../engine/SettingsGlobal';
    import type { Check, Numeric, Text } from '../../../engine/SettingsManager';
    import type { SeriesPolicy } from '../../../engine/DownloadPolicy';
    import type { FileEntry } from '../../../engine/exporters/FilesystemLog';
    import type { DownloadQueue } from '../stores/DownloadQueue.svelte';
    import { InteractiveFileContentProvider } from '../../../engine/InteractiveFileContentProvider';
    import { CreateRemoteProcedureCallContract } from '../../../engine/platform/RemoteProcedureCallContract';
    import { accessLabels, pageUrl } from '../../../engine/ChapterIndicators';
    import { FetchWindowScreenshot } from '../../../engine/platform/FetchProvider';
    import { ComboBox } from 'carbon-components-svelte';
    import DownloadPages from './DownloadPages.svelte';
    import UpdateScheduleEditor from './UpdateScheduleEditor.svelte';
    import IndicatorInspector from './IndicatorInspector.svelte';
    import SettingsModal from './settings/SettingsModal.svelte';
    import ChapterWaitEditor from './ChapterWaitEditor.svelte';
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
    let { tab, failures, revision, report, counts, now, onTab }: {
        tab: string; failures: typeof manager.Failures; revision: number; now: number;
        report: typeof auto.Report.Value; counts: DownloadQueue['counts']; onTab: (tab: string) => void;
    } = $props();
    let screenshots = $state<Record<string, string>>({});
    let capturing = $state('');
    function viewLog(site: string, series: string, chapter?: string) {
        query = [site, series, chapter].filter(Boolean).join(' ');
        logSource = 'History';
        severity = 'All';
        historyPage = 0;
        onTab('Logs');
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
    let severity = $state('All');
    let logSource = $state('History');
    let files = $state.raw<FileEntry[]>([]);
    const fileLevel = (row: FileEntry) => row.event === 'ERROR' ? 'Error' : row.event === 'RETRY' ? 'Warning' : 'Info';
    const filteredFiles = $derived(files.filter(row => (severity === 'All' || fileLevel(row) === severity)
        && (!term || [row.event, row.path, row.operation, row.error].join(' ').toLowerCase().includes(term))));
    $effect(() => {
        if (tab !== 'Logs' || logSource !== 'Filesystem') return;
        const log = manager.Filesystem;
        let frame: number;
        const refresh = () => {
            frame = undefined;
            files = log.Recent();
        };
        const schedule = () => frame ??= requestAnimationFrame(refresh);
        refresh();
        log.Changed.Subscribe(schedule);
        return () => {
            cancelAnimationFrame(frame);
            log.Changed.Unsubscribe(schedule);
            files = [];
        };
    });
    async function exportFiles() {
        const data = new Blob([JSON.stringify(filteredFiles, null, 2)], { type: 'application/json' });
        await new InteractiveFileContentProvider().SaveFile(data, { suggestedName: 'filesystem-log.json' });
    }
    function level(result: string) {
        if (result === 'completed' || result.startsWith('skipped:')) return 'Info';
        return /suspended|rate limit|offline|cancelled/.test(result) ? 'Warning' : 'Error';
    }
    let failuresSection = $state(UiState.downloadSubTabs['Failures'] ?? 'failures');
    let librarySection = $state(UiState.downloadSubTabs['Library'] ?? 'series');
    let free = $state<number>();
    let series = $state('');
    let target = $state('');
    const changed = () => refresh++;
    let bookmarks = $state.raw<Bookmark[]>([]);
    const selected = $derived(bookmarks.find(b => b.StorageKey === series));
    const controls = [
        ['parallel', 'Concurrent downloads', 1, 8], ['scans', 'Concurrent scans', 1, 8],
        ['writes', 'Concurrent filesystem writes', 1, 8],
        ['chapterWait'],
        ['kib', 'Bandwidth (KiB/s, 0 unlimited)', 0, 1000000],
        ['reserve', 'Free space reserve (MiB)', 0, 10000000], ['start', 'Batch start hour', 0, 23],
        ['end', 'Batch end hour (same = all day)', 0, 23], ['threshold', 'Failures before suspension', 1, 100],
        ['recoveryHours', 'Hours before retry', 1, 720], ['retentionDays', 'Read archives: keep days (0 disables cleanup)', 0, 3650],
        ['unavailableAfter', '404s before marking unavailable', 1, 100], ['reviewAfter', 'Failures before review', 1, 100]
    ] as const;
    const controlTitles: Record<string, string> = {
        parallel: 'Maximum chapters downloading at once, independent of scans.',
        scans: 'Maximum websites scanning at once. A website cannot scan and download at the same time.',
        writes: 'How many chapters can save at once. Each writes one file at a time. Keep this at 1 for SMB network drives.',
        kib: 'Caps download throughput — browsing stays responsive while chapters download.',
        reserve: 'Stops downloads before the disk fills — a full drive never corrupts a chapter mid-write.',
        start: 'Batch start hour — downloads only run inside the window you choose.',
        end: 'Batch end hour — matching start and end means downloads run all day.',
        threshold: 'Failures before suspension — stops retrying a broken site, while other sites keep downloading.',
        recoveryHours: 'Hours before retry — a suspended site is re-tested automatically after this wait.',
        retentionDays: 'Read-archive retention in days — old finished archives clean themselves up (0 keeps them forever).',
        unavailableAfter: '404s before marking unavailable — repeated misses stop being retried pointlessly.',
        reviewAfter: 'Failures before review — chapters are flagged for your review instead of retrying forever.',
    };

    const busy = $derived(!!report && !report.finished);
    const settings = $derived({
        revision, refresh, ...policy.settings, automatic: enabled.Value, downloads: schedule.Value, command: command.Value
    });
    const snapshot = $derived({
        revision, refresh, report, path: path.Value, folder: folder.Value?.name, next: selected && auto.NextCheck(selected),
        pref: { ...policy.series[series] }, websiteUpdate: selected && policy.sites[selected.Parent.Identifier]?.update,
        times: selected && policy.history.filter(row => row.result === 'completed' && row.site === selected.Parent.Identifier
            && row.series === selected.Title).map(row => row.time),
        findings: library.findings, repair: library.repairs.length, expired: library.expired.length
    });
    const history = $derived.by(() => {
        if (tab !== 'Logs' || logSource !== 'History') return [];
        const rows = settings.revision === revision ? policy.history : [];
        return rows.filter(item => (severity === 'All' || level(item.result) === severity)
            && (!term || [item.site, item.series, item.chapter, item.result, item.detail].join(' ').toLowerCase().includes(term)));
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
        if (tab !== 'Settings') return;
        for (const setting of [enabled, schedule, command]) setting.Subscribe(changed);
        return () => {
            for (const setting of [enabled, schedule, command]) setting.Unsubscribe(changed);
        };
    });
    $effect(() => {
        if (tab !== 'Logs') return;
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
        policy.series[target] = { ...policy.series[series], ...policy.series[target], primary: '' };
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
            <button role="tab" aria-selected={failuresSection === 'all'} disabled={!all} onclick={() => { failuresSection = 'all'; UiState.SetSubTab('Failures', 'all'); }}>Last Download ALL</button>
            <button role="tab" aria-selected={failuresSection === 'failures'} onclick={() => { failuresSection = 'failures'; UiState.SetSubTab('Failures', 'failures'); }}>Chapter failures · {filtered.length}</button>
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
                            <button title="History for this site and series — shows why this chapter was skipped, so a failure on one site never hides what happened to others." onclick={() => viewLog(row.site, row.series, row.chapter)}>View log</button>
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
            <button class="dm-btn" title="Retries only websites that recovered — suspended sites stay suspended, so failures never block healthy downloads." disabled={busy || !recovered} onclick={() => act(() => auto.Run('recovered'))}>Retry recovered websites ({recovered})</button>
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
                            <button title="History for this site and series — shows prior attempts, so a failure on one chapter never masks the cause." onclick={() => viewLog(row.site, row.series, row.chapter)}>View log</button>
                            <button title="Captures the chapter page as rendered — distinguishes a site outage from a parser problem without leaving the manager." disabled={capturing === entry.key} onclick={() => capture(row.site, row.series, row.id, entry.key)}>{capturing === entry.key ? 'Capturing…' : 'Screenshot'}</button>
                        </p>
                        {#if screenshots[entry.key]}<img src={screenshots[entry.key]} alt={`Screenshot of ${row.chapter} on ${row.site}`} />{/if}
                    </div>
                    <button title="Retries only this chapter — a failed chapter never forces a re-download of the rest of the queue." aria-label={`Retry ${row.title} ${row.chapter} on ${row.site}`} onclick={() => act(() => manager.RetryChapter(entry.key))}>Retry</button>
                </li>
            {:else}
                <li>No matching chapter failures.</li>
            {/each}
        </ul>
    {/if}
        </div>
    </div>
{:else if tab === 'Settings'}
        <div class="fieldgrid settings">
            <div class="checkrow">
                <label class="checkitem" title="Automatic chapter-list checks — new chapters are found without manual refreshes, per the automatic-check requirement.">Check bookmarks automatically <input type="checkbox" checked={settings.automatic} onchange={e => enabled.Value = e.currentTarget.checked} /></label>
                <label class="checkitem" title="Automatic download of unviewed chapters — keeps the library current without manual queueing.">Download new unviewed chapters automatically <input type="checkbox" checked={settings.downloads} onchange={e => {
                    schedule.Value = e.currentTarget.checked;
                    save();
                }} /></label>
            </div>
            {#each controls as [key, label, min, max]}
                {#if key === 'chapterWait'}
                    <ChapterWaitEditor wait={settings.chapterWait} save={wait => {
                        policy.settings.chapterWait = wait;
                        save();
                    }} />
                {:else}
                    <label class="field" title={controlTitles[key]}><span>{label}</span><input class="narrow" type="number" {min} {max} required value={settings[key]} onchange={e => {
                        if (e.currentTarget.reportValidity()) {
                            policy.settings[key] = e.currentTarget.valueAsNumber;
                            save();
                        }
                    }} /></label>
                {/if}
            {/each}
            <label class="field" title="Post-download command (must match HARUNEKO_POST_DOWNLOAD) — runs after each completed download so external tools stay in sync."><span>Post Command (must match HARUNEKO_POST_DOWNLOAD)</span><input value={settings.command} onchange={e => command.Value = e.currentTarget.value.trim()} /></label>
        </div>
        <div class="actions">
            <button class="dm-btn" title="Exports recent results and website states — one file that shows which sites are healthy, suspended, or rate-limited." onclick={() => act(diagnostics)}>Export diagnostics</button>
            <button class="dm-btn" title="Backs up bookmarks, preferences, progress and history — restores exactly where you left off on another machine." onclick={() => act(() => HakuNeko.LibraryBackup.Export())}>Back up library</button>
            <button class="dm-btn" title="Merges a backup back in — bookmarks and preferences return without overwriting current work." disabled={busy} onclick={() => {
                if (confirm('Merge bookmarks and restore saved preferences, reading progress and history?')) void act(async () => {
                    await HakuNeko.LibraryBackup.Restore();
                    manager.Process();
                }, 'Backup restored');
            }}>Restore backup</button>
            <button class="dm-btn" title="Clears recorded failure history — old failures stop influencing cooldowns and suspensions." onclick={() => act(() => manager.ClearFailures(), 'Failure history cleared')}>Clear failures</button>
        </div>
{:else if tab === 'Logs'}
        <div class="actions logfilters">
            <label>Log <select id="log-source" bind:value={logSource} onchange={() => {
                historyPage = 0;
                query = term = '';
                severity = 'All';
            }}><option>History</option><option>Filesystem</option></select></label>
            <label>Search logs <input type="search" bind:value={query} /></label>
            <label>Severity <select bind:value={severity} onchange={() => historyPage = 0}>
                <option>All</option><option value="Error">Errors</option><option value="Warning">Warnings</option><option>Info</option>
            </select></label>
            {#if logSource === 'Filesystem'}
                <button disabled={!filteredFiles.length} onclick={() => act(exportFiles)} title="Export matching entries, including full paths, as JSON">Export filesystem log</button>
            {/if}
        </div>
    {#if logSource === 'Filesystem'}
        <p>Current session · newest first · {filteredFiles.length} matching entries. Relative paths start at the media directory.</p>
        <DownloadPages count={filteredFiles.length} bind:page={historyPage} label="Filesystem" />
        <ol>{#each filteredFiles.slice(historyPage * 50, (historyPage + 1) * 50) as row (row)}
            <li class="fileentry">
                <b class="severity" data-level={fileLevel(row)}>{row.event}</b> · {format(row.time)} · {row.operation} · attempt {row.attempt}
                {#if row.size !== undefined} · {row.size} bytes{/if}
                <button onclick={() => act(() => navigator.clipboard.writeText(row.path), 'Path copied')}>Copy path</button>
                <div>{row.relative ? 'Relative: ' : ''}<code>{row.path}</code></div>
                {#if row.error}<div>{row.error}</div>{/if}
                <small>UTF-8 bytes per path component: {row.componentBytes.join(' / ')}</small>
            </li>
        {:else}<li>No matching filesystem activity.</li>{/each}</ol>
    {:else}
        <DownloadPages count={history.length} bind:page={historyPage} label="History" />
        <ol>{#each history.slice(historyPage * 50, (historyPage + 1) * 50) as row}
            <li><b class="severity" data-level={level(row.result)}>{level(row.result)}</b> · {format(row.time)} · {row.site} · {row.series} {row.chapter} · {row.result}
                {#if row.detail}<details><summary>Details</summary>{row.detail}</details>{/if}
                {#if row.url} · <a href={row.url} target="_blank" rel="noreferrer">Open page</a>{/if}
            </li>
        {:else}<li>No matching log entries.</li>{/each}</ol>
    {/if}
{:else if tab === 'Library'}
    <div class="actions">
        <button class="dm-btn" title="Verifies every archive — incomplete downloads are re-queued instead of silently missing." disabled={busy} onclick={() => auto.Run('verify')}>Verify library</button>
        <button class="dm-btn" title="Opens folder settings — downloads land where you configured, not in a default you cannot change." onclick={() => openSettings = true}>Folder settings</button>
        <button class="dm-btn" title="Opens the media folder in the file manager — inspects exactly what was downloaded on disk." onclick={() => act(reveal)} disabled={!snapshot.path}>Show folder</button>
    </div>
    <p>Media Directory: {snapshot.path || snapshot.folder || 'Choose a folder in Settings'}
        {#if free != null} · {(free / 1073741824).toFixed(1)} GiB free ({snapshot.path ? 'disk' : 'browser quota'}){/if}
    </p>
    <div class="vlayout">
        <div class="vtabs" role="tablist" aria-orientation="vertical" aria-label="Library">
            <button role="tab" aria-selected={librarySection === 'series'} onclick={() => { librarySection = 'series'; UiState.SetSubTab('Library', 'series'); }}>Series &amp; sources</button>
            <button role="tab" aria-selected={librarySection === 'findings'} onclick={() => { librarySection = 'findings'; UiState.SetSubTab('Library', 'findings'); }}>Findings ({snapshot.findings.length})</button>
        </div>
        <div class="vpanel">
    {#if librarySection === 'series'}
        <label class="field" title="Picks which series the settings below edit — searchable, so changes never land on the wrong copy.">Bookmarked series
            <ComboBox id="library-series" size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                bind:selectedId={series} on:select={() => target = ''}
                items={bookmarks.map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))} />
        </label>
        {#if selected}
            {@const pref = snapshot.pref}
            <p>Next check: {snapshot.next} {pref.listFailures ? `· ${pref.listFailures} failed checks` : ''}</p>
            <div class="fieldgrid">
                <span>Series title</span><b>{selected.Title}</b>
                <label class="field" title="Overrides the folder for future downloads of this series only. Clear to use the original title. Existing files stay in place.">
                    <span>Folder alias</span>
                    <input id="folder-alias" value={pref.alias ?? ''} placeholder={selected.Title} onchange={event => {
                        const alias = event.currentTarget.value.trim();
                        event.currentTarget.value = alias;
                        configure({ alias: alias || undefined });
                    }} />
                </label>
                <label class="field" title="Check interval — controls how often this series is polled, so checks match its release cadence."><span>Check interval</span>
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
                    <label class="field" title="Custom cadence in days — matches the check schedule to the series release pattern."><span>Days</span><input class="narrow" type="number" min="1" max="365" value={pref.days || defaultDays.Value} required onchange={e => e.currentTarget.reportValidity() && configure({ days: e.currentTarget.valueAsNumber })} /></label>
                {/if}
                <label class="field" title="Preferred source — downloads come from the trusted copy when the same series exists on two sites."><span>Preferred source for this alternative</span>
                    <ComboBox size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                        selectedId={pref.primary || ''} on:select={event => configure({ primary: event.detail.selectedId })}
                        items={[{ id: '', text: 'Use this series first' }, ...bookmarks.filter(b => b !== selected && !policy.series[b.StorageKey]?.primary).map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))]} />
                </label>
                <label class="field" title="Align chapter numbers when comparing linked sources. Folder names stay unchanged."><span>Chapter number offset</span><input class="narrow" type="number" value={pref.offset || 0} onchange={e => configure({ offset: e.currentTarget.valueAsNumber || 0 })} /></label>
                <label class="field" title="ComicInfo language code — readers show the correct language metadata for translated series."><span>Language code for ComicInfo</span><input value={pref.language || ''} onchange={e => configure({ language: e.currentTarget.value.trim() })} /></label>
                <label class="field" title="Ignore gaps — chapters that will never appear stop being retried and reported missing."><span>Ignore gaps (comma-separated)</span><input value={pref.ignored || ''} onchange={e => configure({ ignored: e.currentTarget.value })} /></label>
                <label class="field" title="Move bookmark to a replacement — settings and history carry over when switching sites."><span>Move bookmark to</span>
                    <ComboBox size="sm" clearFilterOnOpen shouldFilterItem={shouldFilterItem}
                        bind:selectedId={target}
                        items={bookmarks.filter(b => b !== selected && !b.IsOrphaned).map(b => ({ id: b.StorageKey, text: `${b.Title} · ${b.Parent.Title}` }))} />
                </label>
                <button class="dm-btn span2" title="Migrates the bookmark — cadence and history carry over to the replacement." disabled={!target || busy} onclick={() => act(migrate)}>Migrate bookmark</button>
            </div>
            <UpdateScheduleEditor value={pref.update} inherited={snapshot.websiteUpdate} times={snapshot.times} {now}
                save={update => { configure({ update }); auto.Reschedule(); }} />
        {/if}
        <div class="actions">
            <button class="dm-btn" title="Re-queues missing or incomplete files — the library is whole again without manual hunting." disabled={busy || !snapshot.repair} onclick={() => act(async () => {
                const result = await manager.EnqueueWithOptions(library.repairs);
                return result;
            }, 'Repair queue updated')}>Repair missing or incomplete ({snapshot.repair})</button>
            <button class="dm-btn" title="Cleans up read archives past the retention limit — the drive does not fill with finished series." disabled={busy || !snapshot.expired} onclick={() => {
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
    .severity[data-level=Error] { color: var(--cds-support-error, #ff8389); }
    .severity[data-level=Warning] { color: var(--cds-support-warning, #f1c21b); }
    summary { cursor: pointer; }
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
    .settings { container-type: inline-size; }
    .fieldgrid .field > span { line-height: 1.3; }
    .checkrow { grid-column: 1 / -1; display: flex; gap: 2rem; flex-wrap: wrap; }
    .checkitem { flex: 1 1 16rem; display: flex; align-items: center; justify-content: space-between; gap: .75rem; line-height: 1.3; }
    .fieldgrid .field input, .fieldgrid .field :global(.bx--combo-box) { width: 100%; }
    .fieldgrid .narrow { width: 7rem; justify-self: start; }
    .fieldgrid .span2 { grid-column: 1 / -1; justify-self: start; }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-block: .6rem; }
    .logfilters { align-items: end; }
    .logfilters select, .logfilters input { display: block; height: 2.25rem; padding: .4rem; color: inherit; background: var(--cds-layer, #333); border: 1px solid var(--cds-border-strong, #888); }
    .fileentry { border-bottom: 1px solid var(--cds-border-subtle, #888); }
    .fileentry code { white-space: pre-wrap; overflow-wrap: anywhere; }
    .fileentry button { height: 1.75rem; margin-left: .5rem; }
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
