<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import type { Directory } from '../../../../engine/SettingsManager';
    import { Key as GlobalKey } from '../../../../engine/SettingsGlobal';
    import { GlobalSettings } from '../../stores/Settings.svelte';
    import SettingItem from './SettingItem.svelte';

    export let setting: Directory;
    let value: FileSystemDirectoryHandle = setting.Value;
    const folder = setting.ID === GlobalKey.MediaDirectory ? HakuNeko.MediaFolder : undefined;
    let path = folder?.Path.Value;
    let candidate = '';
    let message = '';
    function onPath(next: string) { path = next; }

    onMount(() => {
        setting.Subscribe(OnValueChanged);
        folder?.Path.Subscribe(onPath);
    });
    onDestroy(() => {
        setting.Unsubscribe(OnValueChanged);
        folder?.Path.Unsubscribe(onPath);
    });

    function OnValueChanged(newValue: FileSystemDirectoryHandle) {
        value = newValue;
        candidate = message = '';
    }

    async function SelectFolder() {
        try {
            setting.Value = await window.showDirectoryPicker({ startIn: value ?? 'documents', mode: 'readwrite' });
        } catch (error) {
            if (error?.name !== 'AbortError') message = String(error);
        }
    }
    async function verify() {
        try {
            await setting.EnsureAccess();
            message = await folder.Verify(candidate.trim()) ? '' : 'Could not match this path to the selected folder.';
        } catch (error) { message = String(error); }
    }
</script>

<SettingItem
    labelText={GlobalSettings.Locale[setting.Label]()}
    helperText={GlobalSettings.Locale[setting.Description]()}
>
    <button type="button" on:click={SelectFolder}>{path || value?.name || 'Choose folder'} · Browse</button>
    {#if folder && value && !path}
        <details>
            <summary>Advanced: verify desktop path</summary>
            <p>Downloads use the selected folder. Verify its absolute path to open it, check disk space or run a post command.</p>
            <label for="desktop-folder">Absolute path</label>
            <input id="desktop-folder" bind:value={candidate} />
            <button type="button" on:click={verify}>Verify folder</button>
        </details>
    {/if}
    <p role="status">{message || (path ? 'Desktop folder verified' : '')}</p>
</SettingItem>

<style>
    button, input { color: inherit; background: var(--cds-layer, #333); padding: .6rem; border: 1px solid var(--cds-border-strong, #888); max-width: 100%; overflow-wrap: anywhere; }
    button, summary { cursor: pointer; }
    details, p { font-size: .875rem; margin-top: .5rem; }
    label { display: block; margin-block: .5rem; }
</style>
