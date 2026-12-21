import type { WebsitePolicy } from '../../../engine/DownloadPolicy';

export const states = ['Suspended', 'Paused', 'Rate limited', 'Testing', 'Degraded', 'Healthy', 'Untested'] as const;
export type WebsiteState = typeof states[number];

// Display independent holds together. Dispatch precedence remains in DownloadPolicy.
export function websiteStates(site: WebsitePolicy, now: number): WebsiteState[] {
    const result: WebsiteState[] = [];
    const channels = [site?.list, site?.media];
    if (site?.manual || channels.some(h => h?.until > now)) result.push('Suspended');
    if (site?.paused) result.push('Paused');
    if (site?.limitedUntil > now) result.push('Rate limited');
    if (channels.some(h => h?.until && h.until <= now)) result.push('Testing');
    if (channels.some(h => !h?.until && h?.failures)) result.push('Degraded');
    return result.length ? result : [channels.some(h => h?.success) ? 'Healthy' : 'Untested'];
}

export function needsAttention(status: WebsiteState[]) {
    return status[0] !== 'Healthy' && status[0] !== 'Untested';
}
