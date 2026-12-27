import type { Chapter, ChapterAccess } from './providers/MangaPlugin';
import type { DownloadPolicy, classify } from './DownloadPolicy';
import { chapterPageUrl, type ChapterRow } from './ChapterIndicators';

type Reason = ReturnType<typeof classify>;
export type Failure = {
    site: string; series: string; title: string; chapter: string; id: string;
    reason: Reason; revision?: string; reviewed?: string; access?: ChapterAccess;
    consecutive404: number; incident?: number; hold?: 'Unavailable' | 'Needs review';
    retry?: boolean; exhausted?: boolean; url?: string;
    row?: ChapterRow; explicit?: boolean;
};

export function isRestricted(access: ChapterAccess) {
    return access && access !== 'viewable' && access !== 'unknown';
}

export function failureRecord(chapter: Chapter, reason: Reason, policy: DownloadPolicy, attempts: number, previous?: Failure): Failure {
    const plugin = chapter.Parent.Parent;
    const consecutive404 = reason === 'unavailable' ? (previous?.consecutive404 ?? 0) + 1 : 0;
    const access = reason === 'login required' || reason === 'paid' || reason === 'region restricted'
        ? reason : reason === 'access unknown' ? 'unknown' : chapter.Access;
    const unavailable = isRestricted(access) || consecutive404 >= policy.settings.unavailableAfter;
    const exhausted = attempts >= policy.settings.reviewAfter && reason !== 'parser';
    return {
        site: plugin.Identifier, series: chapter.Parent.Identifier, title: chapter.Parent.Title,
        id: chapter.Identifier, chapter: chapter.Title, reason, consecutive404, access,
        row: chapter.Row, explicit: chapter.Parent.ChapterAccess.has(chapter.Identifier),
        url: chapterPageUrl(chapter),
        revision: plugin.ParserRevision, reviewed: plugin.ParserRevision,
        exhausted,
        hold: unavailable ? 'Unavailable' : reason === 'parser' || access === 'unknown' || exhausted ? 'Needs review' : undefined,
        incident: ['server', 'connector'].includes(reason) ? policy.Site(plugin.Identifier).media?.since : undefined
    };
}

// Review only after refreshing the complete list. An omitted chapter may be
// filtered by a parser, so absence alone is not proof of a broken chapter.
export function reviewFailure(failure: Failure, revision: string, access: ChapterAccess, explicit = false) {
    const changed = revision && revision !== (failure.reviewed ?? failure.revision);
    const unlocked = explicit && (isRestricted(failure.access) || failure.access === 'unknown') && access === 'viewable';
    const lostAccess = access === 'unknown' && failure.access === 'viewable';
    const reappeared = failure.access === 'unknown' && access === 'viewable'
        && ['server', 'connector', 'invalid image', 'unavailable'].includes(failure.reason);
    if (!changed && !unlocked && !lostAccess && !reappeared && !(isRestricted(access) && access !== failure.access)) return false;
    failure.reviewed = revision;
    if (!explicit && access === 'viewable' && (isRestricted(failure.access) || ['access unknown', 'paid', 'login required', 'region restricted'].includes(failure.reason))) access = 'unknown';
    failure.access = access;
    failure.retry = false;
    if (isRestricted(access)) failure.hold = 'Unavailable';
    else if (access === 'unknown') failure.hold = 'Needs review';
    else if (failure.reason === 'parser' || failure.reason === 'unavailable' && failure.hold === 'Unavailable'
        || unlocked && ['access unknown', 'paid', 'login required', 'region restricted'].includes(failure.reason)) {
        failure.hold = undefined;
        failure.retry = true;
    } else if (unlocked || reappeared) {
        // Restored access does not waive a server cooldown or an attempt limit.
        failure.hold = failure.exhausted ? 'Needs review' : undefined;
    }
    return true;
}

// Shared by tasks from a single complete series assessment. Structured
// cloning the queue preserves the shared object and partial results.
export type Assessment = {
    revision?: string; total: number; remaining: number; failures: Record<string, number>; excluded: number;
};

export function assess(entries: readonly Chapter[], selected: Set<string>, excluded = (ch: Chapter) => isRestricted(ch.Access)): Assessment | undefined {
    if (!entries.length) return;
    const expected = new Set<string>();
    const restricted = new Set<string>();
    for (const chapter of entries) {
        if (excluded(chapter)) restricted.add(chapter.Identifier);
        else if (chapter.Access === 'viewable') expected.add(chapter.Identifier);
        else return;
    }
    if (!expected.size || selected.size !== expected.size || [...expected].some(id => !selected.has(id))) return;
    for (const [id, access] of entries[0].Parent.ChapterAccess) {
        if (access === 'unknown') return;
        if (isRestricted(access)) restricted.add(id);
    }
    return { revision: entries[0].Parent.Parent.ParserRevision, total: expected.size + restricted.size, remaining: expected.size, failures: {}, excluded: restricted.size };
}

export function recordOutcome(batch: Assessment, chapter: Chapter, result: Reason) {
    if (!batch || batch.revision !== chapter.Parent.Parent.ParserRevision || !batch.remaining || chapter.Access !== 'viewable') return;
    if (['paid', 'region restricted'].includes(result)) batch.excluded++;
    else if (['server', 'connector', 'parser', 'unavailable', 'invalid image'].includes(result)) {
        batch.failures[result] = (batch.failures[result] || 0) + 1;
    } else return;
    if (--batch.remaining || batch.total === batch.excluded) return;
    const counts = Object.entries(batch.failures).map(([category, count]) => `${category}: ${count}`).join(', ');
    return `All ${batch.total - batch.excluded} viewable chapters failed (${counts}); ${batch.excluded} restricted · Parser ${batch.revision ?? 'unknown'}`;
}
