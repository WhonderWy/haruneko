import { describe, expect, it } from 'vitest';
import { matchRow, rowFromText } from './ChapterIndicators';

describe('rowFromText', () => {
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
