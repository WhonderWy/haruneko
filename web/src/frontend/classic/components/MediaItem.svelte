<script lang="ts">
    import { onMount, onDestroy} from 'svelte';
    import { fade } from 'svelte/transition';

    interface Props {
        item: MediaContainer<MediaItem>;
        selected: boolean;
        hover: boolean;
        multilang ?: boolean;
        onView: (MouseEvent) => void;
        onmouseup: (MouseEvent) => void;
        onmousedown: (MouseEvent) => void;
        onmouseenter: (MouseEvent) => void;
        oncontextmenu: (MouseEvent) => void;
    };
    let { item, selected, hover , multilang = false, onView, onmouseup, onmousedown, onmouseenter, oncontextmenu }: Props  = $props();

    import { Button, ClickableTile } from 'carbon-components-svelte';
    import BookmarkFilled from 'carbon-icons-svelte/lib/BookmarkFilled.svelte';
    import CloudDownload from 'carbon-icons-svelte/lib/CloudDownload.svelte';
    import Download from 'carbon-icons-svelte/lib/Download.svelte';
    import EventIncident from 'carbon-icons-svelte/lib/EventIncident.svelte';
    import FolderOpen from 'carbon-icons-svelte/lib/FolderOpen.svelte';
    import Pause from 'carbon-icons-svelte/lib/Pause.svelte';
    import PauseFuture from 'carbon-icons-svelte/lib/PauseFuture.svelte';
    import View from 'carbon-icons-svelte/lib/View.svelte';
    import ViewFilled from 'carbon-icons-svelte/lib/ViewFilled.svelte';
    import VolumeFileStorage from 'carbon-icons-svelte/lib/VolumeFileStorage.svelte';
    import type {
        MediaItem,
        MediaContainer,
        StoreableMediaContainer,
    } from '../../../engine/providers/MediaPlugin';
    import {
        FlagType,
        type EntryFlagEventData,
    } from '../../../engine/ItemflagManager';
    import { Store as UI } from '../stores/Stores.svelte';
    import { DownloadTask, Status } from '../../../engine/DownloadTask';
    import { Chapter } from '../../../engine/providers/MangaPlugin';
    import { chapterDisplay } from '../../../engine/ChapterIndicators';
    const policy = HakuNeko.DownloadManager.Policy;
    let display = $state.raw<ReturnType<typeof chapterDisplay>>();
    $effect(() => {
        const update = () => display = item instanceof Chapter ? chapterDisplay(item, policy.sites[item.Parent.Parent.Identifier]?.indicators) : undefined;
        update();
        policy.Changed.Subscribe(update);
        return () => policy.Changed.Unsubscribe(update);
    });
    import { Key as GlobalKey } from '../../../engine/SettingsGlobal';
    import type { Directory } from '../../../engine/SettingsManager';
    import { GlobalSettings } from '../stores/Settings.svelte';
    import { CreateRemoteProcedureCallContract } from '../../../engine/platform/RemoteProcedureCallContract';
    
    import { Tags, type Tag } from '../../../engine/Tags';
    const availableLanguageTags = Tags.Language.toArray();

    // NOTE: This relies on all language tags having a unicode flag prefix in their corresponding `Title`
    function extractUnicodeFlagFromTags(tags: ReadonlyArray<Tag>): string {
        const languageTagTitleResourceKey = tags.find((tag) =>
            availableLanguageTags.includes(tag),
        )?.Title;
        return (
            GlobalSettings.Locale[languageTagTitleResourceKey]
                ?.call(undefined)
                ?.slice(0, 4) ?? '🏴'
        );
    }

    let flag: FlagType = $state();
    const flagiconmap = new Map<FlagType, any>([
        [FlagType.Viewed, ViewFilled],
        [FlagType.Current, BookmarkFilled],
    ]);

    let flagicon = $derived(flagiconmap.get(flag) || View);

    async function OnFlagChangedCallback(flagData: EntryFlagEventData) {
        if (flagData.Entry === item) {
            flag = flagData.Kind;
        } else if (flagData.Kind === FlagType.Current) {
            flag = await HakuNeko.ItemflagManager.GetItemFlagType(item);
        }
    }
    HakuNeko.ItemflagManager.EntryFlagEventChannel.Subscribe(
        OnFlagChangedCallback,
    );
    onMount(async () => {
        flag = await HakuNeko.ItemflagManager.GetItemFlagType(item);
    });
    onDestroy(() => {
        HakuNeko.ItemflagManager.EntryFlagEventChannel.Unsubscribe(
            OnFlagChangedCallback,
        );
        HakuNeko.DownloadManager.Queue.Unsubscribe(taskQueueChanged);
    });

    let tasks = $state.raw(HakuNeko.DownloadManager.Queue.Value);
    let downloadTask: DownloadTask = $derived(tasks.find((task) => task.Media.IsSameAs(item)));
    let downloadTaskStatus: Status = $state();
    let desktopPath = $state(HakuNeko.MediaFolder.Path.Value);
    let detectedPath = $state.raw<string[] | null>();
    const canOpenFolder = $derived(!detectedPath && downloadTaskStatus === Status.Completed && downloadTask?.Destination
        ? !!downloadTask.Destination.root : !!desktopPath);
    onMount(() => {
        const update = (path: string) => desktopPath = path;
        HakuNeko.MediaFolder.Path.Subscribe(update);
        return () => HakuNeko.MediaFolder.Path.Unsubscribe(update);
    });

    $effect(() => {
        const task = downloadTask;
        const detected = item instanceof Chapter ? item.DetectedPath : undefined;
        const update = () => {
            const status = task?.Status.Value;
            detectedPath = detected?.Value;
            downloadTaskStatus = status === Status.Completed && detectedPath === null ? undefined
                : status ?? (detectedPath ? Status.Completed : undefined);
        };
        update();
        task?.Status.Subscribe(update);
        detected?.Subscribe(update);
        return () => {
            task?.Status.Unsubscribe(update);
            detected?.Unsubscribe(update);
        };
    });

    function taskQueueChanged(items: DownloadTask[]) {
        tasks = items;
    }
    HakuNeko.DownloadManager.Queue.Subscribe(taskQueueChanged);

    async function addDownload(item: StoreableMediaContainer<MediaItem>) {
        try {
            await HakuNeko.SettingsManager.OpenScope().Get<Directory>(GlobalKey.MediaDirectory).EnsureAccess();
        } catch(error) {
            // TODO: Use appropriate error visualization ...
            alert(error?.message ?? error);
            return;
        }
        await window.HakuNeko.DownloadManager.Enqueue(item);
    }

    async function removeDownload(task: DownloadTask) {
        await window.HakuNeko.DownloadManager.Dequeue(task)
    }

    async function openDownloadDirectory() {
        const saved = !detectedPath && downloadTaskStatus === Status.Completed ? downloadTask?.Destination : undefined;
        const directoryPath = saved ? saved.root : await HakuNeko.MediaFolder.Resolve();
        if(!directoryPath) {
            alert('The download directory path is unavailable in this runtime.');
            return;
        }
        const segments = detectedPath ?? saved?.parts ?? HakuNeko.DownloadDirectoryScanner.Path(item);
        try {
            await CreateRemoteProcedureCallContract().ShowItemInFolder(directoryPath, ...segments);
        } catch (error) {
            alert(error?.message ?? error);
        }
    }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="listitem"
    role="listitem"
    in:fade
    class:selected
    class:hover
    class:active={UI.selectedItem?.Identifier === item?.Identifier}
    {onmouseup}
    {onmousedown}
    {onmouseenter}
    {oncontextmenu}
>
    {#if !downloadTaskStatus}
        <Button
            role="download"
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            icon={CloudDownload}
            iconDescription="Download"
            onclick={() => addDownload(item as StoreableMediaContainer<MediaItem>)}
        />
    {:else if downloadTaskStatus === Status.Queued}
        <Button
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            iconDescription="Cancel"
            onclick={() => removeDownload(downloadTask)}
        >
            <PauseFuture fill="var(--cds-icon-secondary)" />
        </Button>
    {:else if downloadTaskStatus === Status.Paused}
        <Button
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            iconDescription="Resume"
            onclick={() => HakuNeko.DownloadManager.Control('resume', downloadTask)}
        >
            <Pause fill="var(--cds-toggle-off)" />
        </Button>
    {:else if downloadTaskStatus === Status.Downloading}
        <Button
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            iconDescription="Cancel (downloading...)"
            onclick={() => removeDownload(downloadTask)}
        >
            <Download fill="var(--cds-support-info)" />
        </Button>

    {:else if downloadTaskStatus === Status.Processing}
        <Button
            size="small"
            kind="ghost"
            iconDescription="Saving download"
            disabled
        >
            <VolumeFileStorage fill="var(--cds-support-info)" />
        </Button>
    {:else if downloadTaskStatus === Status.Failed}
        <Button
            size="small"
            kind="danger-ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            icon={EventIncident}
            iconDescription="Error: click to retry (detailed error in download tasks)"
            onclick={() => HakuNeko.DownloadManager.Control('retry', downloadTask)}
        />
    {:else if downloadTaskStatus === Status.Completed}
        <Button
            size="small"
            kind="ghost"
            icon={CloudDownload}
            iconDescription="Download again"
            onclick={() => addDownload(item as StoreableMediaContainer<MediaItem>)}
        />
        <Button
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            disabled={!canOpenFolder}
            iconDescription={canOpenFolder ? 'Open download folder' : 'Desktop path unavailable for this download'}
            onclick={openDownloadDirectory}
        >
            <FolderOpen fill="var(--cds-support-warning)" />
        </Button>
    {:else}
        <Button
            size="small"
            kind="ghost"
            tooltipPosition="right"
            tooltipAlignment="end"
            iconDescription="Download"
            onclick={() => addDownload(item as StoreableMediaContainer<MediaItem>)}
        >
            <CloudDownload fill="var(--cds-icon-primary )" />
        </Button>
    {/if}
    <Button
        role="preview"
        size="small"
        kind="ghost"
        icon={flagicon}
        tooltipPosition="right"
        tooltipAlignment="end"
        iconDescription="View"
        onclick={(event) => onView(event)}
    />
    <ClickableTile class="title" onclick={(event) => onView(event)} ondblclick={canOpenFolder ? openDownloadDirectory : undefined}>
        {#if multilang}
            <span class="multilang">
                {extractUnicodeFlagFromTags(item.Tags.Value)}
            </span>
        {/if}
        {#if display?.badge}<span class="badge" lang="ja" title={display.match?.label || display.badge}>{display.badge}</span>{/if}
        <span class="caption" title={display?.text || item.Title}>
            <span>{item.Title}</span>
            {#if display?.subtitle}<small>{display.subtitle}</small>{/if}
        </span>
    </ClickableTile>
</div>

<style>
    .listitem {
        display: flex;
        height: 44px;
        align-items: center;
        user-select: none;
    }
    .caption { min-width: 0; display: grid; line-height: 1.3; }
    .caption > * { overflow: hidden; text-overflow: ellipsis; }
    .caption small { color: var(--cds-text-secondary); font-size: .75rem; }
    .badge { font-size: .75rem; border: 1px solid currentColor; padding: .15rem .3rem; margin-right: .4rem; }
    .listitem:hover,
    .listitem.hover {
        background-color: var(--cds-field-hover-01);
    }
    .listitem.hover {
        background-color: var(--cds-button-secondary-active);
    }
    .listitem.selected {
        background-color: var(--cds-layer-selected-01);
    }
    .listitem.active {
        background-color: var(--cds-background-active);
    }
    .listitem :global(.title) {
        align-self: stretch;
        flex: auto;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        min-height: unset;
        display: flex;
        align-items: center;
        padding: 0;
        padding-left: 0.5em;
        background-color: unset;
    }
    .listitem :global(button) {
        min-height: unset;
        width: unset;
        min-width: unset;
        padding-left: 0.3em;
        padding-right:0;
    }
    .listitem :global(button:hover) {
        --cds-icon-primary : var(--cds-button-secondary-hover);
    }
    .multilang {
        opacity: 0.7;
        margin-right: 0.4em;
    }
</style>
