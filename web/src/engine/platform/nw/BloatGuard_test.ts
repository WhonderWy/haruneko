import { afterEach, expect, it, vi } from 'vitest';
import BloatGuard from './BloatGuard';

afterEach(() => vi.unstubAllGlobals());

it('replaces only BloatGuard IDs in one update on every initialization', async () => {
    const updateDynamicRules = vi.fn(async (_options: chrome.declarativeNetRequest.UpdateRuleOptions) => {});
    const getDynamicRules = vi.fn(async () => [42, 1000001, 1000002, 1100001].map(id => ({ id })));
    vi.stubGlobal('chrome', { declarativeNetRequest: { getDynamicRules, updateDynamicRules } });

    for (const pattern of ['*://old.example/*', '*://new.example/*']) {
        await new BloatGuard([pattern, '*://second.example/*']).Initialize();
        expect(updateDynamicRules).toHaveBeenCalledTimes(1);
        const [update] = updateDynamicRules.mock.calls[0];
        expect(update.removeRuleIds).toEqual([1000001, 1000002]);
        expect(update.addRules.map(rule => rule.id)).toEqual(update.removeRuleIds);
        expect(update.addRules[0].condition.urlFilter).toBe(pattern);
        updateDynamicRules.mockClear();
    }
});
