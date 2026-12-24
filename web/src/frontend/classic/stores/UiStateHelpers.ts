export type DownloadModalSize = { width: number; height: number };

export const DEFAULT_PANEL_RATIO = 0.28;
export const DEFAULT_DOWNLOAD_MODAL: DownloadModalSize = { width: 1100, height: 720 };

export function clampPanelRatio(ratio: number): number {
    return Math.min(0.5, Math.max(0.15, ratio));
}

export function clampDownloadModal(size: DownloadModalSize, viewport?: { width: number; height: number }): DownloadModalSize {
    const maxWidth = viewport ? Math.max(640, viewport.width - 32) : 1600;
    const maxHeight = viewport ? Math.max(480, viewport.height - 32) : 1200;
    return {
        width: Math.min(Math.max(640, size.width), maxWidth),
        height: Math.min(Math.max(480, size.height), maxHeight),
    };
}
