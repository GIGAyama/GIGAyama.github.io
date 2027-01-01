/**
 * トップページのカードを読むところと、カードから決まるものを書くところ。
 *
 *   書く       tools/sync-updates.mjs
 *   確かめる   tools/check-cards.mjs（もう一度書いても 1 文字も変わらないこと）
 *
 * ── なぜ機械が書くのか ────────────────────────────
 *
 * カードの文章は人が書く。けれど下の 3 つは、ほかから決まるのに手で書いていた。
 * 2027-01-01 に数えたら、3 つとも、だれも気づかないまま古くなっていた。
 *
 *   日付      「最近手を入れた順」が見る日付。39 枚中 38 枚が 8 月までのままで、
 *             その日に大きく直したアプリが、真ん中あたりに埋もれていた
 *   並び順    名前の順のはずが、名前を変えたアプリが、まえの名前の場所に残っていた
 *   渡す一覧  検索エンジンに渡す一覧（JSON-LD）。説明が 2 本古く、種類が 2 本抜けていた
 *
 * どれも画面を見て気づける壊れ方ではない。
 */
import { CATEGORY_SCHEMA } from './categories.mjs';
import { visibleText } from './plain-text.mjs';

const CARD = /<li class="card" ([^>]*data-slug="([a-z0-9-]+)"[^>]*)>([\s\S]*?)<\/li>/g;

const attr = (attrs, name) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '';
const words = (text) => text.split(' ').filter(Boolean);

/**
 * カードを読む。教科・つかいかた・学年の数は、ここから数える。
 *
 * @param {string} html index.html の中身
 */
export function cardsOf(html) {
  return [...html.matchAll(CARD)].map(([text, attrs, slug, body]) => ({
    text, attrs, slug, body,
    name: visibleText(attr(attrs, 'data-name')),
    cat: attr(attrs, 'data-cat'),
    uses: words(attr(attrs, 'data-use')),
    grades: words(attr(attrs, 'data-grades')).map(Number),
    color: attrs.match(/--cat:\s*(#[0-9a-f]+)/i)?.[1] ?? '',
    tag: visibleText(body.match(/<span class="tag">([\s\S]*?)<\/span>/)?.[1] ?? ''),
    title: visibleText(body.match(/<h3 class="card__title">([\s\S]*?)<\/h3>/)?.[1] ?? ''),
    description: visibleText(body.match(/<p class="card__desc">([\s\S]*?)<\/p>/)?.[1] ?? ''),
  }));
}

/**
 * 並び替えに使う 2 つの日付を、data/apps.json に合わせる。
 *
 * 「手を入れた日」は、正本配布を除いた最後の更新日（changedAt）。push 日（updatedAt）は
 * 使わない。配布が全部のアプリへ同じ日に push するので、39 枚が同じ日付になる。
 *
 * @param {string} html
 * @param {object[]} apps data/apps.json の items
 * @param {string} [updated] 手を入れた日の代わりに入れる値（lastmod を測るとき）
 */
export function writeCardDates(html, apps, updated) {
  const bySlug = new Map(apps.map((a) => [a.slug, a]));
  return html.replace(CARD, (card, attrs, slug) => {
    const { publishedAt = '', changedAt } = bySlug.get(slug) ?? {};
    const rest = attrs.replace(/\s*data-(?:published|updated)="[^"]*"/g, '');
    const dates = ` data-published="${publishedAt}" data-updated="${updated ?? (changedAt || publishedAt)}"`;
    return card.replace(attrs, () => rest + dates);
  });
}

/** カードを名前の順に並べる。画面の「名前順」（assets/app.js）と同じ決まり */
export function sortCards(html) {
  const sorted = cardsOf(html).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return html.replace(CARD, () => sorted.shift().text);
}

/**
 * 検索エンジンに渡すアプリの一覧（JSON-LD の ItemList）を、いまのカードから作り直す。
 *
 * 本数（numberOfItems）には触らない。数を書くのは counts.mjs の役目。
 */
export function writeAppList(html) {
  return html.replace(/(<script type="application\/ld\+json">\n)([\s\S]*?)(\n\s*<\/script>)/, (_, open, json, close) => {
    const data = JSON.parse(json);
    const list = data['@graph'].find((node) => node['@type'] === 'ItemList');
    list.itemListElement = cardsOf(html).map(({ slug, name, cat, description }, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      item: {
        '@type': 'WebApplication',
        name,
        url: `https://${slug}.giga-school.com/`,
        operatingSystem: 'Web ブラウザ',
        inLanguage: 'ja',
        applicationCategory: CATEGORY_SCHEMA[cat],
        description,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'JPY' },
      },
    }));
    /* 説明に </script> と書かれても、ここで script が閉じないようにする */
    return open + JSON.stringify(data, null, 2).replace(/</g, '\\u003c') + close;
  });
}
