<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import { TextInput } from 'carbon-components-svelte';
    import type { Directory, DirectoryPath } from '../../../../engine/SettingsManager';
    import { Key as GlobalKey } from '../../../../engine/SettingsGlobal';
    import { GlobalSettings } from '../../stores/Settings.svelte';
    import SettingItem from './SettingItem.svelte';

    export let setting: Directory;
    let value: FileSystemDirectoryHandle = setting.Value;

    onMount(() => {
        setting.Subscribe(OnValueChanged);
    });
    onDestroy(() => {
        setting.Unsubscribe(OnValueChanged);
    });

    function OnValueChanged(newValue: FileSystemDirectoryHandle) {
        value = newValue;
    }

    async function SelectFolder() {
        const directory = await window['showDirectoryPicker']({
            startIn: value ?? 'documents',
        });
        if (directory) {
            setting.Value = directory;
            // Also store the path string for use in showItemInFolder (survives serialization)
            if (setting.ID === GlobalKey.MediaDirectory) {
                const native = directory as FileSystemDirectoryHandle & { path?: string };
                HakuNeko.SettingsManager.OpenScope().Get<DirectoryPath>(GlobalKey.MediaDirectoryPath).Value = native.path ?? '';
            }
        }
    }
</script>

<SettingItem
    labelText={GlobalSettings.Locale[setting.Label]()}
    helperText={GlobalSettings.Locale[setting.Description]()}
>
    <TextInput
        style="cursor: pointer;"
        readonly
        value={value?.name}
        on:click={SelectFolder}
    />
</SettingItem>
