<script lang="ts">
    // UI : Carbon
    import 'carbon-components-svelte/css/all.css';
    import './theme/global.css';
    import { Content } from 'carbon-components-svelte';
    // Svelte
    import { fade } from 'svelte/transition';
    import { onMount } from 'svelte';

    // UI: Components
    import MediaSelect from './components/MediaSelect.svelte';
    import MediaItemSelect from './components/MediaItemSelect.svelte';
    import DownloadsStatus from './components/DownloadManagerStatus.svelte';
    import Viewer from './components/viewer/Viewer.svelte';
    import AppBar from './components/AppBar.svelte';
    import UserMessage from './components/UserMessages.svelte';
    import ContentPage from './components/content-pages/ContentRouter.svelte';
    // UI: Stores
    import { GlobalSettings, Settings } from './stores/Settings.svelte';
    import { Store as UI} from './stores/Stores.svelte';
    import { UiState } from './stores/UiState.svelte';

    function startSplitDrag(event: PointerEvent) {
        const host = event.currentTarget as HTMLElement;
        host.setPointerCapture(event.pointerId);
        const move = (moveEvent: PointerEvent) => {
            const rect = host.parentElement!.getBoundingClientRect();
            UiState.setPanelRatio((moveEvent.clientX - rect.left) / rect.width);
        };
        const up = () => {
            host.removeEventListener('pointermove', move);
            host.removeEventListener('pointerup', up);
        };
        host.addEventListener('pointermove', move);
        host.addEventListener('pointerup', up);
    }
    import StartupGuide from './components/startupguide/StartupGuide.svelte';
    import Theme from './components/Theme.svelte';

    let resolveFinishLoading: () => void;
    export const FinishLoading = Promise.race([
        new Promise((resolve) => setTimeout(resolve, 7500)),
        new Promise<void>((resolve) => (resolveFinishLoading = resolve)),
    ]);

    onMount(async () => {
        // some delay for pre-rendering
        // Todo: find a way to detect if the UI is loaded
        setTimeout(resolveFinishLoading, 2500);
    });

    let showHome = true;
</script>

<UserMessage />
<Theme />
{#if Settings.StartupGuideEnabled.Value}
    <StartupGuide/>
{/if}

<AppBar
    onHome={() => {
        UI.selectedItem = null;
        UI.contentscreen = '/';
    }}
/>

<Content
    id="hakunekoapp"
    class={Settings.ContentPanel.Value ? 'ui-mode-content' : 'ui-mode-download'}
    style="--panel-ratio: {UiState.panelRatio}"
>
    <MediaSelect />
    <div id="Split" role="separator" aria-orientation="vertical" aria-label="Resize panels" onpointerdown={startSplitDrag}></div>
    <MediaItemSelect />
    {#if Settings.ContentPanel.Value}
        <div id="Content" transition:fade>
            {#if UI.selectedItem}
                <Viewer item={UI.selectedItem} />
            {:else if showHome}
                <ContentPage />
            {/if}
        </div>
    {/if}
    <div id="Bottom">
        {#if GlobalSettings.ProxyStatus.state === 'error'}
            <p role="alert">{GlobalSettings.Locale.Settings_Global_ProxyError(GlobalSettings.ProxyStatus.message)}</p>
        {/if}
        <DownloadsStatus />
    </div>
</Content>


<style>
    :global(::-webkit-scrollbar) {
        width: 1em; /* Necessary so scrollbar changes from default*/
    }
    :global(::-webkit-scrollbar-track) {
        background: var(--cds-background); /* Background of scrollbar */
    }
    :global(::-webkit-scrollbar-thumb) {
        background: var(--cds-background-active); /* Scroll marker */
        border-radius: 2em; /* So marker has rounded edges */
    }
    :global(#hakunekoapp) {
        height: calc(100vh - 3.5em);
        max-height: calc(100vh - 3.5em);
        display: grid;
        padding: 0.5em;
        gap: 0.3em 0.3em;
        grid-template-rows: 1fr fit-content(0.5em);
        margin-left: 3rem!important;
    }
    :global(.ui-mode-content) {
        grid-template-columns: minmax(14rem, calc(var(--panel-ratio, .28) * 100%)) 6px minmax(18rem, 1fr) 1fr;
        grid-template-areas:
            'Media Split Item Content'
            'Bottom Bottom Bottom Content';
    }
    :global(.ui-mode-download) {
        grid-template-columns: minmax(14rem, calc(var(--panel-ratio, .28) * 100%)) 6px minmax(18rem, 1fr);
        grid-template-areas:
            'Media Split Item'
            'Bottom Bottom Bottom';
    }
    #Split {
        grid-area: Split;
        cursor: col-resize;
        background: var(--cds-border-subtle, #555);
        touch-action: none;
    }
    #Split:hover { background: var(--cds-link-primary, #78a9ff); }

    #Content {
        grid-area: Content;
        overflow-y: auto;
    }
    #Bottom {
        grid-area: Bottom;
        margin-bottom:1em;
    }
    :global(#Header) {
        -webkit-app-region: drag;
    }

    :global(.bx--header__global) {
        -webkit-app-region: drag;
    }

    :global(.bx--header__global > *) {
        -webkit-app-region: no-drag;
    }
    :global(.bx--modal-container) {
        -webkit-app-region: no-drag;
    }
</style>
