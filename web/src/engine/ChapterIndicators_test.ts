import { describe, expect, it } from 'vitest';
import { classTokenAccess, inspectIndicators, matchRow, rowFromText } from './ChapterIndicators';
import type { Chapter } from './providers/MangaPlugin';

describe('rowFromText', () => {
    it.each(['有料ではありません', '未公開イラスト付き', '公開終了予定 2027年1月'])('does not skip prose containing %s', text => {
        expect(matchRow('第1話', rowFromText('第1話', `第1話 ${text}`))).toBeUndefined();
    });

    it('keeps compound badges as one independently reversible indicator', () => {
        const row = rowFromText('第1話', '第1話 【有料会員限定】');
        expect(row.labels).toEqual(['有料会員限定']);
        expect(matchRow('第1話', row, { disabled: ['有料会員限定'] })).toBeUndefined();
    });
    it('keeps rental-coin evidence as paid while preserving the raw row text', () => {
        const row = rowFromText('第18回', '第18回 70AC 18,212 18 4巻収録');
        expect(row.text).toContain('70AC');
        expect(row.text).toContain('4巻収録');
        expect(row.labels).toContain('有料');
        expect(row.labels).not.toContain('4巻収録');
        expect(matchRow('第18回', row)).toMatchObject({ label: '有料', access: 'paid' });
    });

    it('keeps free evidence without demoting the chapter', () => {
        const row = rowFromText('第26回', '第26回 2026.12.22更新 無料 6,132 10');
        expect(row.text).toContain('無料');
        expect(row.labels).toContain('無料');
        expect(matchRow('第26回', row)).toBeUndefined();
    });

    it('does not invent labels from a bare title', () => {
        expect(rowFromText('第1回', '第1回')).toEqual({ text: '第1回', labels: [] });
    });

    it('maps explicit AC labels to paid', () => {
        expect(rowFromText('第1回', '第1回', ['70AC']).labels).toEqual(['有料']);
    });

    it('recognizes standalone Japanese status labels', () => {
        expect(rowFromText('第1回', '第1回 未公開').labels).toContain('未公開');
        expect(matchRow('第1回', rowFromText('第1回', '第1回 未公開'))).toMatchObject({ access: 'unreleased' });
    });
});

describe('HTML class indicators', () => {
    it('shows built-in class rules in the inspector', () => {
        const item = { Title: 'Chapter 1', Parent: { Title: 'Series', ChapterAccess: new Map() }, Row: { text: '', labels: ['locked'] } };
        expect(inspectIndicators([item as unknown as Chapter], {}).find(row => row.label === 'locked')).toMatchObject({ builtin: true, count: 1 });
    });
    it('maps exact paid and lock-like class names to access', () => {
        expect(classTokenAccess('paid')).toBe('paid');
        expect(classTokenAccess('PAID')).toBe('paid');
        expect(classTokenAccess('locked')).toBe('restricted');
        expect(classTokenAccess('premium')).toBe('restricted');
        expect(classTokenAccess('free')).toBeUndefined();
        expect(classTokenAccess('free-item')).toBeUndefined();
        expect(classTokenAccess('LOCKED-EXAMPLE')).toBeUndefined();
        expect(classTokenAccess('thumbnail')).toBeUndefined();
    });

    it('demotes chapters flagged by a paid class, but not a free class', () => {
        expect(matchRow('Chapter 1', { text: 'Chapter 1', labels: ['paid'] })).toMatchObject({ label: 'paid', access: 'paid' });
        expect(matchRow('Chapter 1', { text: 'Chapter 1', labels: ['locked'] })).toMatchObject({ access: 'restricted' });
        expect(matchRow('Chapter 1', { text: 'Chapter 1', labels: ['free'] })).toBeUndefined();
        expect(matchRow('Chapter 1', rowFromText('Chapter 1', 'Chapter 1', ['paid']))).toMatchObject({ access: 'paid' });
    });

    it('respects disabled rules for class indicators', () => {
        expect(matchRow('Chapter 1', { text: 'Chapter 1', labels: ['paid'] }, { disabled: ['paid'] })).toBeUndefined();
    });
});
