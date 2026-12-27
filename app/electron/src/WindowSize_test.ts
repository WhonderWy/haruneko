import { describe, expect, it } from 'vitest';
import { defaultWindowSize, isRestorableBounds, resolveWindowOptions } from '../../src/WindowSize';

describe('defaultWindowSize', () => {
    it('uses 1920x1080 on displays larger than 1080p', () => {
        expect(defaultWindowSize({ width: 2560, height: 1440 })).toEqual({ width: 1920, height: 1080 });
        expect(defaultWindowSize({ width: 1921, height: 1080 })).toEqual({ width: 1920, height: 1080 });
    });

    it('uses 1280x800 on 1080p and smaller displays', () => {
        expect(defaultWindowSize({ width: 1920, height: 1080 })).toEqual({ width: 1280, height: 800 });
        expect(defaultWindowSize({ width: 1366, height: 768 })).toEqual({ width: 1280, height: 752 });
    });

    it('clamps to small work areas', () => {
        expect(defaultWindowSize({ width: 512, height: 400 })).toEqual({ width: 512, height: 400 });
        expect(defaultWindowSize({ width: 800, height: 600 })).toEqual({ width: 784, height: 584 });
        expect(defaultWindowSize({ width: 700, height: 500 })).toEqual({ width: 684, height: 484 });
    });
});

describe('isRestorableBounds', () => {
    const workArea = { width: 1920, height: 1080 };

    it('accepts bounds fully on screen', () => {
        expect(isRestorableBounds({ x: 100, y: 50, width: 1280, height: 800 }, workArea)).toBe(true);
    });

    it('accepts partially off-screen bounds with the center visible', () => {
        expect(isRestorableBounds({ x: -300, y: 0, width: 1280, height: 800 }, workArea)).toBe(true);
    });

    it('rejects missing, undersized, oversized, or off-screen bounds', () => {
        expect(isRestorableBounds(undefined, workArea)).toBe(false);
        expect(isRestorableBounds({ x: 0, y: 0, width: 400, height: 300 }, workArea)).toBe(false);
        expect(isRestorableBounds({ x: 0, y: 0, width: 3000, height: 800 }, workArea)).toBe(false);
        expect(isRestorableBounds({ x: 5000, y: 0, width: 1280, height: 800 }, workArea)).toBe(false);
        expect(isRestorableBounds({ x: 0, y: 0, width: '1280', height: 800 }, workArea)).toBe(false);
    });
});

describe('resolveWindowOptions', () => {
    it('restores a secondary display with a negative origin only while connected', () => {
        const primary = { width: 1920, height: 1080 };
        const secondary = { x: -1600, y: 30, width: 1600, height: 900 };
        const saved = { x: -1500, y: 40, width: 1280, height: 800 };
        expect(resolveWindowOptions(saved, primary, [secondary])).toMatchObject({ ...saved, centered: false });
        expect(resolveWindowOptions(saved, primary).centered).toBe(true);
    });
    it('restores valid saved bounds', () => {
        const saved = { x: 10, y: 20, width: 1400, height: 900, maximized: false };
        expect(resolveWindowOptions(saved, { width: 2560, height: 1440 })).toEqual({ ...saved, centered: false });
    });

    it('falls back to the default size when nothing usable was saved', () => {
        expect(resolveWindowOptions(undefined, { width: 2560, height: 1440 })).toEqual({ width: 1920, height: 1080, x: 0, y: 0, centered: true });
        expect(resolveWindowOptions({ x: 9999, y: 0, width: 1280, height: 800 }, { width: 1920, height: 1080 })).toEqual({ width: 1280, height: 800, x: 0, y: 0, centered: true });
    });
});
