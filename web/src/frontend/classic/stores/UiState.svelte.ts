import { Store } from '../../../engine/StorageController';
import { DEFAULT_DOWNLOAD_MODAL, DEFAULT_PANEL_RATIO, clampDownloadModal, clampPanelRatio, type DownloadModalSize } from './UiStateHelpers';

export type { DownloadModalSize } from './UiStateHelpers';

export type UiStateRecord = {
    panelRatio?: number;
    downloadModal?: DownloadModalSize;
    downloadTab?: string;
    downloadSubTabs?: Record<string, string>;
};

class UiStateStore {
    panelRatio = $state(DEFAULT_PANEL_RATIO);
    downloadModal = $state.raw<DownloadModalSize>({ ...DEFAULT_DOWNLOAD_MODAL });
    downloadTab = $state('Queue');
    downloadSubTabs = $state.raw<Record<string, string>>({});
    private loaded = false;
    private saveTimer: ReturnType<typeof setTimeout> | undefined;

    async Load(): Promise<void> {
        if (this.loaded) return;
        this.loaded = true;
        try {
            const record = await HakuNeko.StorageController.LoadPersistent<UiStateRecord>(Store.Downloads, 'ui');
            if (!record) return;
            if (typeof record.panelRatio === 'number' && Number.isFinite(record.panelRatio)) this.panelRatio = clampPanelRatio(record.panelRatio);
            if (record.downloadModal) this.downloadModal = clampDownloadModal(record.downloadModal);
            if (typeof record.downloadTab === 'string') this.downloadTab = record.downloadTab;
            if (record.downloadSubTabs && typeof record.downloadSubTabs === 'object') this.downloadSubTabs = { ...record.downloadSubTabs };
        } catch {
            // Keep defaults when the stored state is unavailable or corrupt.
        }
    }

    private ScheduleSave() {
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
            const record: UiStateRecord = {
                panelRatio: this.panelRatio,
                downloadModal: this.downloadModal,
                downloadTab: this.downloadTab,
                downloadSubTabs: this.downloadSubTabs,
            };
            void HakuNeko.StorageController.SavePersistent(record, Store.Downloads, 'ui').catch(() => { /* state is best-effort */ });
        }, 300);
    }

    SetPanelRatio(ratio: number) {
        this.panelRatio = clampPanelRatio(ratio);
        this.ScheduleSave();
    }

    SetDownloadModal(size: DownloadModalSize) {
        this.downloadModal = clampDownloadModal(size);
        this.ScheduleSave();
    }

    SetDownloadTab(tab: string) {
        this.downloadTab = tab;
        this.ScheduleSave();
    }

    SetSubTab(parent: string, sub: string) {
        this.downloadSubTabs = { ...this.downloadSubTabs, [parent]: sub };
        this.ScheduleSave();
    }
}

export const UiState = new UiStateStore();
void UiState.Load();
