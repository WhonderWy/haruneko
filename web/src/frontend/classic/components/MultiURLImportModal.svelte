<script lang="ts">
    import { Modal, Button, TextArea, ProgressBar } from 'carbon-components-svelte';
    import { Close } from 'carbon-icons-svelte';
    import { HakuNeko } from '../../../engine/HakuNeko';
    import { Store as UI } from '../stores/Stores.svelte';

    let isOpen = $props();
    let urls = $state('');
    let isImporting = $state(false);
    let progress = $state({ current: 0, total: 0 });
    let result = $state(null);

    async function onImport() {
        if (!urls.trim()) return;

        isImporting = true;
        result = null;
        progress = { current: 0, total: 0 };

        try {
            const importResult = await HakuNeko.MultiURLPlugin.ImportURLs(urls, (current, total) => {
                progress = { current, total };
            });

            result = importResult;

            // Switch to MultiURL plugin to show results
            UI.selectedPlugin = HakuNeko.MultiURLPlugin;
        } catch (error) {
            console.error('[MultiURL] Import failed:', error);
            result = { total: 0, imported: 0, skipped: 0, errors: 1 };
        } finally {
            isImporting = false;
        }
    }

    function onClose() {
        urls = '';
        result = null;
        progress = { current: 0, total: 0 };
    }
</script>

<Modal
    open={isOpen}
    on:close={() => { onClose(); }}
    heading="Import Multiple URLs"
    size="lg"
>
    <p>Paste multiple manga URLs (one per line). Each URL will be routed to its corresponding plugin.</p>

    <TextArea
        value={urls}
        on:input={(e) => { urls = e.target.value; }}
        placeholder="https://example.com/manga/1&#10;https://example.com/manga/2&#10;https://example.org/comic/3"
        rows={10}
        disabled={isImporting}
    />

    {#if isImporting}
        <div style="margin-top: 1em;">
            <ProgressBar
                label={`Importing ${progress.current} of ${progress.total}...`}
                value={progress.total > 0 ? (progress.current / progress.total) * 100 : 0}
                max={100}
            />
        </div>
    {/if}

    {#if result}
        <div style="margin-top: 1em; padding: 0.5em; background: var(--cds-layer-02); border-radius: 4px;">
            <p><strong>Import complete:</strong></p>
            <ul>
                <li>Total URLs: {result.total}</li>
                <li>Imported: {result.imported}</li>
                <li>Skipped (duplicates): {result.skipped}</li>
                <li>Errors: {result.errors}</li>
            </ul>
            {#if result.errors > 0}
                <p style="color: var(--cds-text-error);">Check console for error details.</p>
            {/if}
        </div>
    {/if}

    <div slot="primary" style="margin-top: 1em;">
        <Button
            kind="primary"
            onclick={onImport}
            disabled={isImporting || !urls.trim()}
        >
            {isImporting ? 'Importing...' : 'Import'}
        </Button>
    </div>
    <div slot="secondary">
        <Button kind="secondary" onclick={() => onClose()}>
            Close
        </Button>
    </div>
</Modal>