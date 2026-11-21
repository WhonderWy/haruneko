import { DecoratableMangaScraper } from '../providers/MangaPlugin';
import * as Common from './decorators/Common';
import { Tags } from '../Tags';
import icon from './legacy/Futabanet.webp';

@Common.MangaCSS(/^{origin}\/work\/\d+$/, 'h1.detail-ex__title')
@Common.MangasMultiPageCSS<HTMLAnchorElement>('div.m-result-list__item a', Common.PatternLinkGenerator('/list/works?page={page}'))
@Common.ChaptersSinglePageCSS<HTMLAnchorElement>('section.detail-sec.detail-ex div.detail-ex__btn-item a')
@Common.PagesSinglePageCSS('div.imgSubWrapper img')
@Common.ImageAjax()
export default class extends DecoratableMangaScraper {

    public override get Icon() {
        return icon;
    }

    public constructor() {
        super('futabanet', 'がうがうモンスター (Futabanet Monster)', 'https://gaugau.futabanet.jp', Tags.Media.Manga, Tags.Source.Official, Tags.Language.Japanese);
    }
}