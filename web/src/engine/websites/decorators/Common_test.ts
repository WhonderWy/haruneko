import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FetchChaptersSinglePageJS, FetchMangaCSS } from './Common';
import type { MangaPlugin, MangaScraper } from '../../providers/MangaPlugin';
import { Manga } from '../../providers/MangaPlugin';

const fetchMocks = vi.hoisted(() => ({
    Fetch: vi.fn(),
    FetchCSS: vi.fn(),
    FetchWindowScript: vi.fn(),
}));

vi.mock('../../platform/FetchProvider', () => fetchMocks);

const scraper = { URI: new URL('https://www.alphapolis.co.jp') } as unknown as MangaScraper;
const provider = {} as unknown as MangaPlugin;

describe('FetchMangaCSS', () => {
    beforeEach(() => vi.clearAllMocks());

    it('retries through a browser window after an AWS WAF challenge', async () => {
        const challenge = new Error('challenge');
        challenge.name = 'Exception<FetchProvider_Fetch_AWSWAFChallenge>';
        fetchMocks.FetchCSS
            .mockRejectedValueOnce(challenge)
            .mockResolvedValueOnce([{ textContent: 'Title' }]);
        fetchMocks.FetchWindowScript.mockResolvedValue(undefined);

        const manga = await FetchMangaCSS.call(scraper, provider, 'https://www.alphapolis.co.jp/manga/official/573000610', 'div#breadcrumbs span:last-of-type',
            (element, uri) => ({ id: uri.pathname, title: element.textContent }));

        expect(fetchMocks.FetchWindowScript).toHaveBeenCalledOnce();
        expect(fetchMocks.FetchWindowScript).toHaveBeenCalledWith(new Request('https://www.alphapolis.co.jp/manga/official/573000610'), '');
        expect(fetchMocks.FetchCSS).toHaveBeenCalledTimes(2);
        expect(manga.Identifier).toBe('/manga/official/573000610');
        expect(manga.Title).toBe('Title');
    });

    it('does not open a window for other fetch failures', async () => {
        fetchMocks.FetchCSS.mockRejectedValue(new Error('HTTP 404'));

        await expect(FetchMangaCSS.call(scraper, provider, 'https://example.com/manga/1', 'h1'))
            .rejects.toThrow('HTTP 404');
        expect(fetchMocks.FetchWindowScript).not.toHaveBeenCalled();
        expect(fetchMocks.FetchCSS).toHaveBeenCalledOnce();
    });
});

describe('FetchChaptersSinglePageJS', () => {
    beforeEach(() => vi.clearAllMocks());

    it('wraps the script with generic row capture and stores captured row text as indicator evidence', async () => {
        fetchMocks.FetchWindowScript.mockResolvedValue([
            { id: '/manga/official/573000610/11444', title: '第18回', text: '第18回 70AC 18,212 18 4巻収録' },
            { id: '/manga/official/573000610/13145', title: '第26回', text: '第26回 2026.12.22更新 無料 6,132 10' },
            { id: '/manga/official/573000610/1', title: '第1回' },
        ]);
        const manga = new Manga(scraper, provider, '/manga/official/573000610', 'Series');

        const chapters = await FetchChaptersSinglePageJS.call(scraper, manga, 'CHAPTER_SCRIPT_MARKER');

        const wrapped = fetchMocks.FetchWindowScript.mock.calls[0][1] as string;
        expect(wrapped).toContain('CHAPTER_SCRIPT_MARKER');
        expect(wrapped).toContain(`closest('li, tr, [role="listitem"]')`);
        expect(wrapped).toContain('classLabels');
        expect(wrapped).toContain('lock(?:ed)?|premium|ticket|coin|paid|free');
        expect(chapters).toHaveLength(3);
        expect(chapters[0].Identifier).toBe('/manga/official/573000610/11444');
        expect(chapters[0].Title).toBe('第18回');
        expect(chapters[0].Row?.text).toContain('70AC');
        expect(chapters[0].Row?.labels).toContain('有料');
        expect(chapters[1].Row?.labels).toContain('無料');
        expect(chapters[2].Row?.labels).toEqual([]);
    });

    it('keeps plain { id, title } entries working when no row is captured', async () => {
        fetchMocks.FetchWindowScript.mockResolvedValue([{ id: '/manga/1', title: 'Chapter 1' }]);
        const manga = new Manga(scraper, provider, '/manga/1', 'Series');

        const chapters = await FetchChaptersSinglePageJS.call(scraper, manga, '[]');

        expect(chapters).toHaveLength(1);
        expect(chapters[0].Identifier).toBe('/manga/1');
        expect(chapters[0].Row?.labels).toEqual([]);
    });
});
