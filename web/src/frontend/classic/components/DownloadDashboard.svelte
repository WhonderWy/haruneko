<script lang="ts">
    import { onDestroy, onMount } from 'svelte';
    import { Key } from '../../../engine/SettingsGlobal';
    import type { Check, DirectoryPath, Numeric, Text } from '../../../engine/SettingsManager';
    import type { SeriesPolicy, WebsitePolicy } from '../../../engine/DownloadPolicy';
    import { InteractiveFileContentProvider } from '../../../engine/InteractiveFileContentProvider';
    import { CreateRemoteProcedureCallContract } from '../../../engine/platform/RemoteProcedureCallContract';
    import { Status } from '../../../engine/DownloadTask';
    import DownloadAll from './DownloadAll.svelte';

    const manager = HakuNeko.DownloadManager;
    const policy = manager.Policy;
    const auto = HakuNeko.AutoDownloadScheduler;
    const library = HakuNeko.DownloadDirectoryScanner;
    const scope = HakuNeko.SettingsManager.OpenScope();
    const enabled = scope.Get<Check>(Key.CheckNewContent);
    const schedule = scope.Get<Check>(Key.DownloadScheduleEnabled);
    const defaultDays = scope.Get<Numeric>(Key.DownloadScheduleInterval);
    const path = scope.Get<DirectoryPath>(Key.MediaDirectoryPath);
    const command = scope.Get<Text>(Key.PostCommand);
    let revision = $state(0);
    let message = $state('');
    let query = $state('');
    let free = $state<number>();
    let site = $state('');
    let series = $state('');
    let target = $state('');
    const changed = () => revision++;
    const sortBookmarks = () => [...HakuNeko.BookmarkPlugin.Entries.Value].sort((a, b) => a.Title.localeCompare(b.Title));
    let bookmarks = $state.raw(sortBookmarks());
    const refreshBookmarks = () => bookmarks = sortBookmarks();
    const selected = $derived(bookmarks.find(b => b.StorageKey === series));
    const websites = [...HakuNeko.PluginController.WebsitePlugins].sort((a, b) => a.Title.localeCompare(b.Title));
    const controls = [
        ['parallel', 'Concurrent chapters', 1, 8], ['kib', 'Bandwidth (KiB/s, 0 unlimited)', 0, 1000000],
        ['reserve', 'Free space reserve (MiB)', 0, 10000000], ['start', 'Batch start hour', 0, 23],
        ['end', 'Batch end hour (same = all day)', 0, 23], ['threshold', 'Failures before suspension', 1, 100],
        ['recoveryHours', 'Hours before retry', 1, 720], ['retentionDays', 'Read archives: keep days (0 disables cleanup)', 0, 3650]
    ] as const;

    const snapshot = $derived.by(() => {
        const tasks = manager.Queue.Value;
        const states = Object.keys(policy.sites).map(id => policy.Status(id));
        return {
            revision, settings: { ...policy.settings }, warning: policy.warning,
            automatic: enabled.Value, downloads: schedule.Value, path: path.Value, command: command.Value,
            states: Object.fromEntries(Object.keys(policy.sites).map(id => [id, policy.Status(id)])),
            history: policy.history.filter(item => [item.site, item.series, item.chapter, item.result, item.detail].join(' ').toLowerCase().includes(query.toLowerCase())),
            checked: auto.Report.Value, paused: policy.settings.paused, busy: auto.Busy,
            pending: tasks.filter(t => t.Status.Value === Status.Queued).length,
            failed: tasks.filter(t => t.Status.Value === Status.Failed).length,
            completed: tasks.filter(t => t.Status.Value === Status.Completed).length,
            summary: Object.entries(Object.groupBy(states, value => value)).map(([state, list]) => `${list.length} ${state}`).join(' · '),
            website: { ...policy.sites[site] }, state: policy.Status(site),
            pref: { ...policy.series[series] }, findings: [...library.findings],
            repair: library.repairs.length, expired: library.expired.length
        };
    });
    async function refreshSpace() {
        free = undefined;
        const current = path.Value;
        try {
            const value = await manager.CheckSpace();
            if (current === path.Value) free = value;
        } catch (error) {
            if (current === path.Value) message = String(error);
        }
    }
    onMount(() => {
        policy.Changed.Subscribe(changed);
        manager.Queue.Subscribe(changed);
        auto.Report.Subscribe(changed);
        HakuNeko.BookmarkPlugin.Entries.Subscribe(refreshBookmarks);
        for (const setting of [enabled, schedule, path, command]) setting.Subscribe(changed);
        path.Subscribe(refreshSpace);
        void refreshSpace();
    });
    onDestroy(() => {
        policy.Changed.Unsubscribe(changed);
        manager.Queue.Unsubscribe(changed);
        auto.Report.Unsubscribe(changed);
        HakuNeko.BookmarkPlugin.Entries.Unsubscribe(refreshBookmarks);
        for (const setting of [enabled, schedule, path, command]) setting.Unsubscribe(changed);
        path.Unsubscribe(refreshSpace);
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
    function website(values: WebsitePolicy) {
        Object.assign(policy.Site(site), values);
        save();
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
        const data = { results: rows, queue: { failed: snapshot.failed, pending: snapshot.pending }, websites: snapshot.summary };
        await new InteractiveFileContentProvider().SaveFile(new Blob([JSON.stringify(data, null, 2)]), { suggestedName: 'download-diagnostics.json' });
    }
</script>

<section>
    <DownloadAll />
    <div class="actions">
        <button disabled={snapshot.busy} onclick={() => auto.Run('check')}>Check for updates</button>
        <button onclick={() => manager.Control(snapshot.paused ? 'resume' : 'pause')}>{snapshot.paused ? 'Resume all' : 'Pause all'}</button>
        <button disabled={snapshot.busy} onclick={() => auto.Run('verify')}>Verify library</button>
        <button onclick={() => act(() => CreateRemoteProcedureCallContract().ShowItemInFolder(snapshot.path))} disabled={!snapshot.path}>Show folder</button>
    </div>
    <p>{snapshot.pending} queued · {snapshot.completed} completed · {snapshot.failed} failed
        {#if free != null} · {(free / 1073741824).toFixed(1)} GiB free ({snapshot.path ? 'disk' : 'browser quota'}){/if}
    </p>
    <p>{snapshot.summary} {#if snapshot.checked?.finished} · Last check {new Date(snapshot.checked.finished).toLocaleString()}{/if}</p>
    <p role="status">{message || snapshot.warning}</p>
    <details>
        <summary>Schedule and limits</summary>
        <div class="fields">
            <label><input type="checkbox" checked={snapshot.automatic} onchange={e => enabled.Value = e.currentTarget.checked} /> Check bookmarks automatically</label>
            <label><input type="checkbox" checked={snapshot.downloads} onchange={e => {
                schedule.Value = e.currentTarget.checked;
                save();
            }} /> Download new unviewed chapters automatically</label>
            {#each controls as [key, label, min, max]}
                <label>{label}<input type="number" {min} {max} required value={snapshot.settings[key]} onchange={e => {
                    if (e.currentTarget.reportValidity()) {
                        policy.settings[key] = e.currentTarget.valueAsNumber;
                        save();
                    }
                }} /></label>
            {/each}
            <label>Desktop path to the selected folder<input value={snapshot.path} onchange={e => { message = ''; path.Value = e.currentTarget.value.trim(); }} /></label>
            <label>Post Command (must match HARUNEKO_POST_DOWNLOAD)<input value={snapshot.command} onchange={e => command.Value = e.currentTarget.value.trim()} /></label>
        </div>
    </details>
    <details>
        <summary>Website health and limits</summary>
        <label>Website
            <select bind:value={site}>
                <option value="">Choose website</option>
                {#each websites as plugin}
                    <option value={plugin.Identifier}>{plugin.Title} · {snapshot.states[plugin.Identifier] || 'untested'}</option>
                {/each}
            </select>
        </label>
        {#if site}
            {@const prefs = snapshot.website}
            <p>{snapshot.state} {prefs.manual ? '(manual)' : ''}</p>
            {#each ['list', 'media'] as channel}
                {@const health = prefs[channel]}
                <p>{channel}: {health?.failures || 0} failures · Last success: {health?.success ? new Date(health.success).toLocaleString() : 'none'}
                    {health?.reason || ''} {health?.until ? `· Retry ${new Date(health.until).toLocaleString()}` : ''}</p>
            {/each}
            <div class="actions">
                {#if prefs.manual || snapshot.state === 'suspended'}
                    <button onclick={() => website({ manual: false, list: { success: prefs.list?.success }, media: { success: prefs.media?.success } })}>Reactivate</button>
                {:else}
                    <button onclick={() => website({ manual: true })}>Suspend batch downloads</button>
                {/if}
                <button onclick={() => manager.Control(prefs.paused ? 'resume' : 'pause', undefined, site)}>{prefs.paused ? 'Resume website' : 'Pause website'}</button>
                <button onclick={() => manager.Control('retry', undefined, site)}>Retry failed chapters</button>
            </div>
            <div class="fields">
                <label>Concurrent chapters<input type="number" min="1" max="8" required value={prefs.parallel || 1} onchange={e => e.currentTarget.reportValidity() && website({ parallel: e.currentTarget.valueAsNumber })} /></label>
                <label>Cooldown days (0 uses global)<input type="number" min="0" max="365" required value={prefs.cooldown || 0} onchange={e => e.currentTarget.reportValidity() && website({ cooldown: e.currentTarget.valueAsNumber })} /></label>
                <label><input type="checkbox" checked={prefs.sequential} onchange={e => website({ sequential: e.currentTarget.checked })} /> Download pages sequentially</label>
            </div>
        {/if}
    </details>
    <details>
        <summary>Series, sources and library ({snapshot.findings.length} findings)</summary>
        <label>Bookmarked series
            <select bind:value={series} onchange={() => target = ''}>
                <option value="">Choose series</option>
                {#each bookmarks as b}<option value={b.StorageKey}>{b.Title} · {b.Parent.Title}</option>{/each}
            </select>
        </label>
        {#if selected}
            {@const pref = snapshot.pref}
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
                <button disabled={!target || snapshot.busy} onclick={() => act(migrate)}>Migrate bookmark</button>
            </div>
        {/if}
        <div class="actions">
            <button disabled={snapshot.busy || !snapshot.repair} onclick={() => act(async () => {
                const result = await manager.EnqueueWithOptions(library.repairs, { manualOverride: true });
                return result;
            }, 'Repair queue updated')}>Repair missing or incomplete ({snapshot.repair})</button>
            <button disabled={snapshot.busy || !snapshot.expired} onclick={() => {
                if (confirm('Delete unchanged, previously viewed archives older than the retention limit?')) {
                    void act(async () => alert(`${await auto.RemoveRead()} read archives removed`));
                }
            }}>Clean up read archives</button>
        </div>
        <ul>{#each snapshot.findings as finding}<li>{finding}</li>{/each}</ul>
    </details>
    <details>
        <summary>History, diagnostics and backup</summary>
        <div class="actions">
            <button onclick={() => act(diagnostics)}>Export diagnostics</button>
            <button onclick={() => act(() => HakuNeko.LibraryBackup.Export())}>Back up library</button>
            <button disabled={snapshot.busy} onclick={() => {
                if (confirm('Merge bookmarks and restore saved preferences, reading progress and history?')) void act(async () => {
                    await HakuNeko.LibraryBackup.Restore();
                    manager.Process();
                }, 'Backup restored');
            }}>Restore backup</button>
            <button onclick={() => act(() => manager.ClearFailures(), 'Failure history cleared')}>Clear failures</button>
        </div>
        <label>Search history<input type="search" bind:value={query} /></label>
        <ol>{#each snapshot.history as row}
            <li>{new Date(row.time).toLocaleString()} · {row.site} · {row.series} {row.chapter} · {row.result} {row.detail || ''}</li>
        {/each}</ol>
    </details>
</section>

<style>
    section { padding-block-end: 1rem; overflow-wrap: anywhere; }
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
    ul, ol { max-height: 14rem; overflow: auto; margin-top: .5rem; }
    li { padding: .3rem; }
</style>
