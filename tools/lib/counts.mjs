/**
 * サイトのあちこちに書いてある「◯ 本」を、1 つの表で持つところ。
 *
 *   書く       tools/sync-updates.mjs（index.html と profile/index.html）
 *   確かめる   tools/check-cards.mjs（上の 2 つと、組み直される /apps/・/press/）
 *
 * ── なぜ 1 つにまとめたのか ─────────────────────────
 *
 * 同じ数が 60 か所ほどに出ていて、2026-12 まではほとんどが手書きだった。
 * 確かめる検査はあったので食い違いは必ず止まったが、**止めるところまで**だった。
 * 紹介の記事が 1 本増えた朝は、/profile/ の「32 本」を人が直すまで、
 * 関係のないアプリの更新まで全部が公開されずに待つ形になっていた。
 * 数え直せるものは、数え直して書く。検査は、書きかたが変わって
 * 見つからなくなったときのために残す。
 *
 * ⚠️ 年表の**過去の**本数（2025年10月の 10 本、など）は、そのときの事実なので
 *    ここに足さない。足すと、毎朝きょうの数に書き替わる。
 */
import { CATEGORY_LABEL, USE_LABEL } from './categories.mjs';

const attr = (attrs, name) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '';
const words = (text) => text.split(' ').filter(Boolean);

/**
 * トップページのカードを読む。教科・つかいかた・学年の数は、ここから数える。
 *
 * @param {string} html index.html の中身
 * @returns {{slug: string, attrs: string, body: string, cat: string, uses: string[], grades: number[]}[]}
 */
export function cardsOf(html) {
  return [...html.matchAll(/<li class="card" ([^>]*data-slug="([a-z0-9-]+)"[^>]*)>([\s\S]*?)<\/li>/g)]
    .map(([, attrs, slug, body]) => ({
      slug, attrs, body,
      cat: attr(attrs, 'data-cat'),
      uses: words(attr(attrs, 'data-use')),
      grades: words(attr(attrs, 'data-grades')).map(Number),
    }));
}

/**
 * 本数が書いてある場所の、ぜんぶ。
 *
 * re は「数の手前（1 つめのかっこ）」と「数（2 つめのかっこ）」の形にそろえる。
 * 同じ 1 本の式で、読むのも書くのもできる。
 *
 * @param {object} o
 * @param {object[]} o.apps     data/apps.json の items
 * @param {object[]} o.articles data/articles.json の items
 * @param {ReturnType<typeof cardsOf>} o.cards
 * @returns {{group: string, page: string, where: string, want: number, re: RegExp}[]}
 */
export function countPlaces({ apps, articles, cards }) {
  /* hidden は転送のためだけに残してあるもので、サイトには出さない */
  const listed = apps.filter((a) => a.hidden !== true);
  const app = listed.filter((a) => a.kind === 'app').length;
  const tool = listed.filter((a) => a.kind === 'tool').length;
  const article = articles.length;

  const places = [];
  const put = (group, page) => (where, want, re) => places.push({ group, page, where, want, re });

  /* ---------- 絞り込みの選択肢（トップページ）----------
     同じ value（all・other）が 3 つの系統に出てくるので、系統ごとに入口から読む */
  const option = (name, id) => new RegExp(
    `(<select[^>]*data-filter="${name}"(?:(?!</select>)[\\s\\S])*?<option value="${id}">[^<（]*（)(\\d+)`);
  const inCat = (id) => cards.filter((c) => c.cat === id).length;
  const inUse = (id) => cards.filter((c) => c.uses.includes(id)).length;

  const choice = put('絞り込みの選択肢の件数が、カードの数と合っている', 'index.html');
  for (const id of Object.keys(CATEGORY_LABEL)) choice(`教科・分野：${id}`, inCat(id), option('cat', id));
  for (const id of Object.keys(USE_LABEL)) choice(`つかいかた：${id}`, inUse(id), option('use', id));
  for (const n of [1, 2, 3, 4, 5, 6]) {
    choice(`${n}年生`, cards.filter((c) => c.grades.includes(n)).length, option('grade', n));
  }
  /* 「すべて」は 3 つの系統に 1 つずつある。どれもカードの総数。
     ⚠️ 学年の「すべて」も総数でよい。学年を選んだときにだけ
        先生用のアプリが外れる、という動きにしてある */
  for (const name of ['grade', 'cat', 'use']) choice(`「すべて」（${name}）`, cards.length, option(name, 'all'));

  /* ---------- 自己紹介ページの内訳 ---------- */
  const chip = (name, id) => new RegExp(`(href="/\\?${name}=${id}#apps"[^>]*>[^<]*<span class="count">)(\\d+)`);
  const share = put('自己紹介ページの内訳が、カードの数と合っている', 'profile/index.html');
  for (const id of Object.keys(CATEGORY_LABEL)) share(`教科・分野：${id}`, inCat(id), chip('cat', id));
  for (const id of Object.keys(USE_LABEL)) share(`つかいかた：${id}`, inUse(id), chip('use', id));

  /* ---------- 総数 ---------- */
  const total = '総数の表記が、data/ の数と合っている';
  const top = put(total, 'index.html');
  top('ページの説明（description）', app, /(<meta name="description" content="[^"]*Web アプリを )(\d+)(?= 本公開)/);
  top('共有されたときの説明（og:description）', app, /(<meta property="og:description" content="[^"]*Web アプリを )(\d+)(?= 本公開)/);
  top('構造化データの numberOfItems', app, /("numberOfItems": )(\d+)/);
  top('ヒーローの「公開中のアプリ」', app, /(<dt>公開中のアプリ<\/dt><dd>)(\d+)/);
  top('ヒーローの「拡張機能・ツール」', tool, /(<dt>拡張機能・ツール<\/dt><dd>)(\d+)/);
  top('見出し「公開中のアプリ（◯ 本）」', app, /(公開中のアプリ（)(\d+)(?= 本）)/);
  top('更新情報のはじめの一文（アプリ）', app, /(いま公開しているのは Web アプリ )(\d+)(?= 本)/);
  top('更新情報のはじめの一文（ツール）', tool, /(いま公開しているのは Web アプリ \d+ 本と、拡張機能・ツール )(\d+)(?= 本)/);
  top('簡易版の自己紹介「いまは ◯ 本」', app + tool, /(2025 年 10 月にはじめて、いまは )(\d+)(?= 本)/);

  const profile = put(total, 'profile/index.html');
  profile('内訳の「公開中のアプリ」', app, /(<dt>公開中のアプリ<\/dt><dd>)(\d+)/);
  profile('内訳の「拡張機能・ツール」', tool, /(<dt>拡張機能・ツール<\/dt><dd>)(\d+)/);
  profile('内訳の「紹介の記事」', article, /(<dt>紹介の記事<\/dt><dd>)(\d+)/);
  profile('「つくっているもの」の拡張機能とツール', tool, /(ブラウザの拡張機能とツールが )(\d+)(?= 本あります)/);
  profile('年表の「いま」の脇の本数', app, /(<p class="profile-step__when">いま<span class="profile-step__count">)(\d+)(?= 本)/);
  profile('年表の「いま」の本文（アプリ）', app, /(アプリ )(\d+)(?= 本、拡張機能・ツール \d+ 本。紹介の記事は \d+ 本)/);
  profile('年表の「いま」の本文（ツール）', tool, /(アプリ \d+ 本、拡張機能・ツール )(\d+)(?= 本。紹介の記事は \d+ 本)/);
  profile('年表の「いま」の本文（記事）', article, /(アプリ \d+ 本、拡張機能・ツール \d+ 本。紹介の記事は )(\d+)(?= 本)/);

  /* まるごと組み直されるページも見る。組み直したのに配り忘れた（コミットに入れ忘れた）
     ときは、ここだけが古い数字のまま残る。同じ形で止める。 */
  if (article) {
    const list = put(total, 'apps/index.html');
    list('題「アプリの紹介（◯ 本）」', article, /(<title>アプリの紹介（)(\d+)(?= 本）)/);
    list('本文の「記事が ◯ 本あります」', article, /(まとめた記事が )(\d+)(?= 本あります)/);
  }
  const press = put(total, 'press/index.html');
  press('数字の「公開中のアプリ」', app, /(<dt>公開中のアプリ<\/dt><dd>)(\d+)(?= 本)/);
  press('数字の「Chrome 拡張機能ほか」', tool, /(<dt>Chrome 拡張機能ほか<\/dt><dd>)(\d+)(?= 本)/);
  press('数字の「紹介記事」', article, /(<dt>紹介記事<\/dt><dd>)(\d+)(?= 本)/);

  return places;
}

/** そこに書いてある数。見つからなければ undefined（文言が変わった） */
export function readCount(html, { re }) {
  const found = html.match(re)?.[2];
  return found === undefined ? undefined : Number(found);
}

/**
 * そのページの本数を、数え直した値に書き替える。
 *
 * 見つからない場所は飛ばす。「書いてある場所が無い」と言うのは検査の役目
 * （tools/check-cards.mjs）で、ここで止めるとページごと組み直せなくなる。
 *
 * @param {string} page `profile/index.html` など
 * @param {string} html
 * @param {ReturnType<typeof countPlaces>} places
 */
export function writeCounts(page, html, places) {
  return places.filter((p) => p.page === page)
    .reduce((text, { re, want }) => text.replace(re, (_, head) => head + want), html);
}
