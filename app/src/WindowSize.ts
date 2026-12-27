export type WorkArea = {
    x?: number;
    y?: number;
    width: number;
    height: number;
};

export type WindowBounds = {
    x: number;
    y: number;
    width: number;
    height: number;
    maximized?: boolean;
};

export type WindowSize = {
    width: number;
    height: number;
};

const STANDARD: WindowSize = { width: 1280, height: 800 };
const LARGE: WindowSize = { width: 1920, height: 1080 };
const MINIMUM: WindowSize = { width: 640, height: 480 };
const MARGIN = 16;

/**
 * Default application window size for the given work area: 1920x1080 on
 * displays larger than 1080p, otherwise 1280x800, clamped to the work area.
 */
export function defaultWindowSize(workArea: WorkArea): WindowSize {
    const target = workArea.width > LARGE.width || workArea.height > LARGE.height ? LARGE : STANDARD;
    if (target.width <= workArea.width && target.height <= workArea.height) return { ...target };
    return {
        width: Math.min(workArea.width, Math.max(MINIMUM.width, Math.min(target.width, workArea.width - MARGIN))),
        height: Math.min(workArea.height, Math.max(MINIMUM.height, Math.min(target.height, workArea.height - MARGIN))),
    };
}

/**
 * Whether saved bounds can be restored on the given work area: large enough
 * to use, and at least half of the window still visible.
 */
export function isRestorableBounds(bounds: unknown, workArea: WorkArea): bounds is WindowBounds {
    if (!bounds || typeof bounds !== 'object') return false;
    const candidate = bounds as Record<string, unknown>;
    if (![candidate.x, candidate.y, candidate.width, candidate.height].every(value => typeof value === 'number' && Number.isFinite(value))) return false;
    const { x, y, width, height } = candidate as unknown as WindowBounds;
    if (width < Math.min(MINIMUM.width, workArea.width) || height < Math.min(MINIMUM.height, workArea.height)) return false;
    if (width > workArea.width || height > workArea.height) return false;
    const centerX = x + width / 2 - (workArea.x ?? 0);
    const centerY = y + height / 2 - (workArea.y ?? 0);
    return centerX > 0 && centerX < workArea.width && centerY > 0 && centerY < workArea.height;
}

/**
 * Window options for startup: restored bounds when valid, otherwise the
 * default size centered on the work area.
 */
export function resolveWindowOptions(saved: unknown, workArea: WorkArea, displays: WorkArea[] = []): WindowBounds & { centered: boolean } {
    for (const area of [workArea, ...displays]) {
        if (isRestorableBounds(saved, area)) return { ...saved, centered: false };
    }
    return { ...defaultWindowSize(workArea), x: 0, y: 0, centered: true };
}
