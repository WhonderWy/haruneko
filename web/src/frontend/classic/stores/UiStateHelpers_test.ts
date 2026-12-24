import { describe, expect, it } from 'vitest';
import { clampDownloadModal, clampPanelRatio } from './UiStateHelpers';

describe('clampPanelRatio', () => {
    it('keeps ratios inside 15%..50%', () => {
        expect(clampPanelRatio(0.28)).toBe(0.28);
        expect(clampPanelRatio(0.05)).toBe(0.15);
        expect(clampPanelRatio(0.9)).toBe(0.5);
    });
});

describe('clampDownloadModal', () => {
    it('keeps reasonable sizes unchanged', () => {
        expect(clampDownloadModal({ width: 1100, height: 720 })).toEqual({ width: 1100, height: 720 });
    });

    it('enforces minimum and maximum sizes', () => {
        expect(clampDownloadModal({ width: 200, height: 100 })).toEqual({ width: 640, height: 480 });
        expect(clampDownloadModal({ width: 3000, height: 2000 })).toEqual({ width: 1600, height: 1200 });
    });

    it('fits the viewport when given one', () => {
        expect(clampDownloadModal({ width: 1100, height: 720 }, { width: 1280, height: 800 })).toEqual({ width: 1100, height: 720 });
        expect(clampDownloadModal({ width: 1100, height: 720 }, { width: 1024, height: 600 })).toEqual({ width: 992, height: 568 });
    });
});
