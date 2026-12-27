import type { Chapter, ChapterAccess } from './providers/MangaPlugin';

export type IndicatorRules = { ignore?: string[]; disabled?: string[] };
export type ChapterRow = { text: string; labels: string[] };
type Restriction = Exclude<ChapterAccess, 'viewable' | 'unknown'>;

export const accessLabels: Record<ChapterAccess, string> = {
    viewable: '閲覧可', unknown: '閲覧可否不明', paid: '有料', restricted: '閲覧制限',
    'login required': '要ログイン', 'region restricted': '地域制限', unreleased: '未公開', removed: '公開終了'
};

// Match standalone status labels. A date, a title containing 有料, or an offer
// like 待てば無料 does not establish that the reader lacks access.
const japanese = new Map<string, Restriction>([
    ['有料', 'paid'], ['有料話', 'paid'], ['購入が必要です', 'paid'], ['要購入', 'paid'],
    ['購入して読む', 'paid'], ['有料会員限定', 'paid'], ['プレミアム会員限定', 'paid'],
    ['要ログイン', 'login required'], ['ログインが必要です', 'login required'], ['ログインして読む', 'login required'],
    ['未公開', 'unreleased'], ['公開前', 'unreleased'], ['配信前', 'unreleased'], ['近日公開', 'unreleased'],
    ['公開終了', 'removed'], ['配信終了', 'removed'], ['掲載終了', 'removed'], ['公開期間終了', 'removed'],
    ['地域制限', 'region restricted'], ['会員限定', 'restricted'], ['ロック中', 'restricted'], ['🔒', 'restricted'],
    ['閲覧制限', 'restricted'], ['閲覧不可', 'restricted'], ['配信停止中', 'restricted'], ['公開停止中', 'restricted'],
    ['チケットが必要です', 'restricted'], ['ポイントが必要です', 'restricted'], ['コインが必要です', 'restricted']
]);

// HTML class tokens that act as indicators: a `paid` class means the chapter
// is not free, `lock`/`premium`/`ticket`/`coin` classes mean restricted, and
// a `free` class is positive evidence only (never a demotion).
const classAccess = new Map<string, Restriction>([
    ['paid', 'paid'],
    ['lock', 'restricted'], ['locked', 'restricted'], ['premium', 'restricted'],
    ['ticket', 'restricted'], ['coin', 'restricted'],
]);

export function classTokenAccess(label: string): Restriction | undefined {
    // Only exact class names count: a hyphenated token such as
    // `LOCKED-EXAMPLE` is a distinct marker, not a lock indicator.
    return classAccess.get(label.toLowerCase());
}

export function normalizeLabel(value: string) {
    return value.normalize('NFKC').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

export function validRules(value: IndicatorRules) {
    return value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).every(key => key === 'ignore' || key === 'disabled')
        && [value.ignore, value.disabled].every(list => list === undefined || Array.isArray(list) && list.length <= 100
            && list.every(label => typeof label === 'string' && label.length <= 100 && !!normalizeLabel(label)));
}

// Count the chapter links selected by the parser, so other links (authors,
// dates, purchase buttons) can be included without merging adjacent rows.
export function readChapterRows(elements: readonly Element[]) {
    const counts = new Map<Element, number>();
    const containers = elements.map(element => {
        if (!element.matches('a, button')) return [];
        const parents: Element[] = [];
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (parent.matches('li, tr, [role="listitem"]')) {
                parents.unshift(parent);
                break;
            }
            if (parent.matches('div')) parents.push(parent);
        }
        for (const parent of parents) counts.set(parent, (counts.get(parent) ?? 0) + 1);
        return parents;
    });
    return elements.map((element, index) => {
        const candidates = containers[index].filter(parent => counts.get(parent) === 1);
        // A nested title wrapper often has the badges as siblings. Expand
        // to its row, but never up to a series-wide container.
        const first = candidates[0];
        const row = first?.matches('div:is([class*="title" i], [class*="name" i])') ? candidates[1] ?? first : first;
        return readText(row ?? element);
    });
}

export function readChapterRow(element: Element): ChapterRow {
    if (element.matches('a, button')) {
        for (const parent of [element.closest('li, tr, [role="listitem"]'), element.closest('div')]) {
            if (parent?.querySelectorAll(element.localName).length === 1) return readText(parent);
        }
    }
    return readText(element);
}

// Build a row from plain text captured in a browser window (e.g. by a
// `ChaptersSinglePageJS` script), where the title and the access signs live
// in sibling elements of the same row. The full text is kept for display and
// signatures; only standalone known signs become labels, so dates, volumes
// and like counts stay display evidence rather than access evidence.
export function rowFromText(title: string, text: string, labels: readonly string[] = []): ChapterRow {
    const normalizedTitle = normalizeLabel(title);
    const normalizedText = normalizeLabel(text);
    const found = new Set<string>();
    const add = (label: string) => {
        const normalized = normalizeLabel(label);
        if (normalized && normalized !== normalizedTitle) found.add(normalized);
    };
    for (const label of labels) {
        if (/\b\d*\s*AC\b/i.test(label) || /rental-coin/i.test(label)) add('有料');
        else add(label);
    }
    const residual = normalizedTitle ? normalizedText.replaceAll(normalizedTitle, ' ') : normalizedText;
    for (const token of residual.split(/[\s【】[\]「」()、。:|·・]+/u)) if (japanese.has(token)) add(token);
    for (const phrase of ['待てば無料', '期間限定無料', '無料', '先読み', '試し読み', '購入済み', 'FREE']) {
        if (!residual.includes(phrase)) continue;
        if (phrase === '無料' && (residual.includes('待てば無料') || residual.includes('期間限定無料'))) continue;
        add(phrase);
    }
    if (/\b\d*\s*AC\b/i.test(residual)) add('有料');
    return { text: normalizedText, labels: [...found] };
}

function readText(root: Element): ChapterRow {
    const text: string[] = [];
    const labels = new Set<string>();
    function visit(node: Node) {
        if (node.nodeType === 3) {
            const part = node.textContent.replace(/\s+/g, ' ').trim();
            if (part) {
                text.push(part);
                const inTitle = node.parentElement?.closest('h1,h2,h3,h4,h5,h6,[class*="title" i],[class*="name" i]');
                if (!inTitle && (japanese.has(normalizeLabel(part)) || /^(無料|待てば無料|先読み|チケット|試し読み|購入済み|期間限定無料|FREE)$/i.test(part))) labels.add(part);
            }
            return;
        }
        if (node.nodeType !== 1) return;
        const el = node as Element;
        if (el.matches('script, style, template, noscript, [hidden]')) return;
        for (const attr of ['aria-label', 'alt', 'title', 'data-status', 'data-label', 'data-access', 'data-badge', 'data-availability', 'data-icon', 'data-tooltip']) {
            const value = el.getAttribute(attr)?.trim();
            if (value) labels.add(value.replace(/\s+/g, ' '));
        }
        for (const attr of ['data-locked', 'data-paid', 'data-free', 'data-readable', 'data-premium']) {
            const value = el.getAttribute(attr);
            if (value && /^(?:true|false|0|1)$/i.test(value)) labels.add(`${attr}=${value}`);
        }
        // Icon names are useful for custom rules but do not imply payment.
        for (const name of el.classList) {
            if (/(?:^|[-_])(?:lock(?:ed)?|premium|ticket|coin|paid|free)(?:$|[-_])/i.test(name)) labels.add(name);
        }
        if (el.matches('use')) {
            const icon = (el.getAttribute('href') ?? el.getAttribute('xlink:href'))?.split('#')[1];
            if (icon) labels.add(icon);
        }
        const start = text.length;
        for (const child of el.childNodes) visit(child);
        if (el.matches('small, time, [class*="badge" i], [class*="status" i], [class*="label" i], [class*="icon" i], svg title')) {
            const label = text.slice(start).join(' ');
            if (label) labels.add(label);
        }
    }
    visit(root);
    return { text: text.join(' '), labels: [...labels] };
}

// Only copy display fields from an API response. Never retain request data,
// URLs, credentials or the response itself on a chapter.
export function apiRow(title: string, data: object): ChapterRow {
    const labels = new Set<string>();
    for (const [key, value] of Object.entries(data)) {
        const field = key.replaceAll('_', '').toLowerCase();
        if (typeof value === 'boolean' && value) {
            const label = flags.get(field);
            if (label) labels.add(label);
        }
        if (typeof value === 'string' && /^(?:episode|access|payment|publication|release|publish|price|sale)?(?:status|badge|label|caption|notice|message|displaydate|date|publishedat|updatedat|releasedate|description|statustext|statuslabel)$/.test(field)
            && value.trim() && !/https?:\/\//i.test(value)) labels.add(value.trim().replace(/\s+/g, ' '));
    }
    return { text: [title, ...[...labels].filter(value => !title.includes(value))].join(' '), labels: [...labels] };
}

const flags = new Map([
    ['isfree', '無料'], ['free', '無料'], ['hastrial', '試し読み'], ['ispreviewable', '試し読み'],
    ['ispurchased', '購入済み'], ['haspurchased', '購入済み'], ['chapterpurchased', '購入済み'],
    ['islocked', 'ロック'], ['isuserrented', 'レンタル中'], ['isuserunlocked', '解放済み']
]);

// Text is a reversible batch filter, separate from parser evidence and
// persistent retry holds. It can never establish positive access.
export function indicator(chapter: Chapter, rules: IndicatorRules = {}) {
    if (chapter.Parent.ChapterAccess.has(chapter.Identifier)) return;
    return matchRow(chapter.Title, chapter.Row, rules);
}

function contains(phrase: string, title: string, text: string, labels: readonly string[]) {
    return title.includes(phrase) || text.includes(phrase) || labels.some(label => label.includes(phrase));
}

export function matchRow(name: string, row: ChapterRow, rules: IndicatorRules = {}) {
    if (!row?.labels.length && !rules.ignore?.length) return;
    const title = normalizeLabel(name);
    const text = normalizeLabel(row?.text ?? '');
    const labels = row?.labels.map(normalizeLabel) ?? [];
    for (const phrase of rules.ignore?.map(normalizeLabel) ?? []) {
        if (rules.disabled?.includes(phrase)) continue;
        if (contains(phrase, title, text, labels)) {
            return { label: phrase, access: 'restricted' as const };
        }
    }
    for (const label of labels) {
        const access = japanese.get(label) ?? classTokenAccess(label);
        if (access && label !== title && !rules.disabled?.includes(label)) return { label, access };
    }
}

export function chapterDisplay(chapter: Chapter, rules?: IndicatorRules) {
    const match = indicator(chapter, rules);
    const access = match?.access ?? chapter.Access;
    const text = chapter.Row?.text || chapter.Title;
    const extras = chapter.Row?.labels.filter(label => !text.includes(label)) ?? [];
    const detail = text === chapter.Title ? '' : text.startsWith(`${chapter.Title} `) ? text.slice(chapter.Title.length + 1) : text;
    return {
        badge: access === 'viewable' && !chapter.Parent.ChapterAccess.has(chapter.Identifier) ? '' : accessLabels[access],
        subtitle: [detail, ...extras].filter(Boolean).join(' · '),
        text: [text, ...extras].join(' · '), match
    };
}

// Best-effort chapter page URL. Many parsers store a path in Identifier and
// resolve it against the website base; opaque API ids are not guessed.
export function pageUrl(base: URL | string, identifier: string): string | undefined {
    if (!identifier || !/^\/?https?:|^[./]|[/]/.test(identifier)) return;
    try { return new URL(identifier, base).href; } catch { return; }
}

export function chapterPageUrl(chapter: Chapter): string | undefined {
    try { return pageUrl(chapter.Parent.Parent.URI, chapter.Identifier); } catch { return; }
}

// Signature for inferring access from other chapters: row text/labels with the
// chapter name and number removed. Exact matches only; a bare title/number
// yields no signature, so nothing is inferred from it.
export function rowSignature(chapter: Chapter): string | undefined {
    if (!chapter.Row) return;
    const labels = [...new Set(chapter.Row.labels.map(normalizeLabel).filter(Boolean))].sort();
    let residual = normalizeLabel(chapter.Row.text);
    const title = normalizeLabel(chapter.Title);
    if (title) residual = residual.replaceAll(title, ' ');
    residual = residual
        .replace(/第\s*\d+(?:\.\d+)?\s*話?/g, ' ')
        .replace(/(?:\b(?:ch(?:apter)?\.?|episode|ep\.?)\s*|#|^\s*)(\d+(?:\.\d+)?)/gi, ' ')
        .replace(/\s+/g, ' ').trim();
    if (!labels.length && !residual) return;
    return `${labels.join('␟')}|${residual}`;
}

export function inspectIndicators(chapters: readonly Chapter[], rules: IndicatorRules) {
    const counts = new Map<string, { count: number; examples: string[] }>();
    for (const chapter of chapters) {
        const raw = chapter.Row?.labels.map(normalizeLabel) ?? [];
        const labels = new Set(raw);
        const title = normalizeLabel(chapter.Title);
        const text = normalizeLabel(chapter.Row?.text ?? '');
        labels.delete(title);
        for (const phrase of rules.ignore ?? []) {
            if (contains(phrase, title, text, raw)) labels.add(phrase);
        }
        const explicit = chapter.Parent.ChapterAccess.get(chapter.Identifier);
        if (explicit) labels.add(accessLabels[explicit]);
        for (const label of labels) {
            if (!label) continue;
            const item = counts.get(label) ?? { count: 0, examples: [] };
            item.count++;
            if (item.examples.length < 3) item.examples.push(`${chapter.Parent.Title} · ${chapter.Title}`);
            counts.set(label, item);
        }
    }
    const labels = new Set([...counts.keys(), ...rules.ignore ?? [], ...rules.disabled ?? [], ...japanese.keys()]);
    return Array.from(labels, label => ({
        label, builtin: japanese.has(label) || !!classTokenAccess(label), count: counts.get(label)?.count ?? 0, examples: counts.get(label)?.examples ?? []
    })).sort((a, b) => Number(!!rules.ignore?.includes(b.label)) - Number(!!rules.ignore?.includes(a.label)) || b.count - a.count);
}
