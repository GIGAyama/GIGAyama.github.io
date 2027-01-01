/**
 * 記事 1 本ぶんのページを組み立てる。
 *
 * 骨組み（ヘッダー・フッター・テーマの先読み）は 404.html にそろえてある。
 * トップページのヘッダーには検索と絞り込みが載っているが、あれは app.js が要る。
 * 記事のページでは使わないので、404.html と同じ「ロゴだけ」の形にする。
 */

import { esc } from './article-md.mjs';
import { stripRuby } from './plain-text.mjs';
import { readingOf, tocOf, withAnchors } from './article-toc.mjs';
import { shareOf } from './article-share.mjs';
import { changelogSection, changesOf } from './changelog.mjs';
import { AI_CHIP_LABEL, aiSection } from './ai-use.mjs';
import { ACCOUNT_LABEL, CATEGORY_LABEL, CATEGORY_COLOR, STORAGE_LABEL, USE_LABEL, gradeLabel } from './categories.mjs';

/** 記事の題につけてある連載名。ページでは見出しから外し、上に小さく添える。 */
export const SERIES_RE = /^教室で使えるかもしれないもの作り\s*#\S*\s*/;

export const SITE = 'https://giga-school.com';
export const OG_FALLBACK = `${SITE}/assets/og.png`;

/** 題から連載名を外す。外れなければそのまま使う。 */
export const headlineOf = (title) => String(title).replace(SERIES_RE, '').trim() || String(title).trim();

/**
 * 説明文。長すぎると検索結果で切られるので、句点で切って整える。
 *
 * 渡ってくるのは本文の最初の段落の**素の Markdown**。子ども向けの
 * マニュアルはそこにふりがなを振るので、落とさないと
 * `<ruby>計算<rt>けいさん</rt></ruby>` がそのまま `<meta name="description">` と
 * og:description と JSON-LD に入る。検索結果に生のタグが出る形になる。
 *
 * ⚠️ 落とすのはふりがなだけにする。タグらしきものを丸ごと外すと、
 *    「1 < 2 のとき > を使う」のような素の文が食われる。
 *    渡ってくるのは HTML ではなく Markdown なので、`<` は字のことがある。
 */
export function summaryOf(lead, limit = 110) {
  const s = stripRuby(lead).replace(/\s+/g, ' ').trim();
  if (s.length <= limit) return s;
  const cut = s.slice(0, limit);
  const at = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('、'));
  return (at > limit * 0.5 ? cut.slice(0, at + 1) : cut) + '…';
}

export const HEADER = `  <header class="site-header">
    <div class="wrap site-header__inner">
      <a class="brand" href="/" aria-label="GIGA school 学校で使える Web アプリ（トップページへ）">
        <svg class="brand__mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
          <path d="M24.66 11A10 10 0 1 0 25.9 17.39" fill="none" stroke="var(--brand)"
                stroke-width="3.8" stroke-linecap="round"/>
          <path d="M17 17.39h8.9" fill="none" stroke="var(--accent)"
                stroke-width="3.8" stroke-linecap="round"/>
        </svg>
        <span class="brand__text">
          <span class="brand__name"><b>GIGA</b> school</span>
          <span class="brand__sub">学校で使える Web アプリ</span>
        </span>
      </a>
    </div>
  </header>`;

export const FOOTER = `  <footer class="site-footer">
    <div class="wrap site-footer__inner">
      <div class="site-footer__meta"><strong>GIGA school</strong><span>学校で使える Web アプリ</span></div>
      <nav class="site-footer__links" aria-label="フッター">
        <a href="/#apps">アプリ</a>
        <a href="/profile/">自己紹介</a>
        <a href="/#about">このサイトについて</a>
        <a href="/#contact">お問い合わせ</a>
        <a href="/filtering/">フィルタリングの申請</a>
        <a href="/devlog/">開発記録</a>
        <a href="/press/">掲載用の資料</a>
        <a href="/feed.xml">更新を受け取る（RSS）</a>
      </nav>
    </div>
  </footer>`;

/* 表示前にテーマを決め、切り替え時のちらつきを防ぐ。index.html・404.html と同じもの。 */
export const THEME_SCRIPT = `  <script>
    (function () {
      try {
        var t = localStorage.getItem('giga-school:theme');
        if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
      } catch (e) {}
    })();
  </script>`;

/**
 * 記事の終わりに置く「ほかの紹介」。
 *
 * articlePage() から呼ぶほか、すでに書き出してある紹介ページへ後から
 * 差し込むときにも使う。2 か所で同じ HTML を書くとずれるので、ここを正本にする。
 */
export function moreNav({ related = [], prev = null, next = null }) {
  const card = (a) => `        <li class="more-item" style="--cat:${CATEGORY_COLOR[a.category] || CATEGORY_COLOR.other}">
          <a href="/apps/${a.slug}/">
            <img src="/assets/thumbs/${a.slug}-1.webp" alt="" width="640" height="400" loading="lazy" decoding="async">
            <span class="more-item__tag">${esc(CATEGORY_LABEL[a.category] || CATEGORY_LABEL.other)}</span>
            <span class="more-item__title">${esc(headlineOf(a.headline || a.title))}</span>
          </a>
        </li>`;

  const pager = [
    prev ? `<a class="more-nav__prev" href="/apps/${prev.slug}/"><span>新しい紹介</span>${esc(prev.name)}</a>` : '',
    next ? `<a class="more-nav__next" href="/apps/${next.slug}/"><span>古い紹介</span>${esc(next.name)}</a>` : '',
  ].filter(Boolean).join('\n        ');

  const more = related.length || pager ? `
    <nav class="article-more" aria-labelledby="more-title">
      <h2 class="article-more__title" id="more-title">ほかの紹介</h2>
${related.length ? `      <ul class="more-list">
${related.map(card).join('\n')}
      </ul>` : ''}
${pager ? `      <p class="more-nav">
        ${pager}
      </p>` : ''}
      <p class="more-all"><a href="/apps/">紹介の一覧を見る</a></p>
    </nav>` : '';

  return more;
}

/**
 * 記事どうしをつなぐ。
 *
 * 31 本の記事が互いに 1 本もリンクしていなかった。検索から記事に着地した人が、
 * 読み終えたあと行き場を失う。Google から見ても記事どうしの関係が読み取れない。
 *
 * 選び方は「同じカテゴリで、公開日が近いもの」。カテゴリに 3 本ないときは
 * （表現・制作は 1 本しかない）、ほかのカテゴリから公開日の近い順に足して 3 本にする。
 * 恣意的に選ぶと、増えたときに手で直すことになるため、規則だけで決める。
 *
 * @param {string} slug いま開いている記事
 * @param {{slug:string,name:string,headline:string,publishedAt:string,category:string}[]} all 公開日の新しい順
 * @returns {{related:object[], prev:object|null, next:object|null}}
 */
export function relatedOf(slug, all) {
  const i = all.findIndex((a) => a.slug === slug);
  if (i === -1) return { related: [], prev: null, next: null };
  const me = all[i];

  /* 公開日がどれだけ離れているか。同じカテゴリを先に、その中で近い順 */
  const distance = (a) => Math.abs(Date.parse(a.publishedAt) - Date.parse(me.publishedAt));
  const rest = all.filter((a) => a.slug !== slug);
  const sameCat = rest.filter((a) => a.category === me.category).sort((a, b) => distance(a) - distance(b));
  const others = rest.filter((a) => a.category !== me.category).sort((a, b) => distance(a) - distance(b));

  return {
    related: [...sameCat, ...others].slice(0, 3),
    /* 一覧（/apps/）と同じ「新しい順」の並びでの前後 */
    prev: all[i - 1] ?? null,   // これより新しいもの
    next: all[i + 1] ?? null,   // これより古いもの
  };
}

/**
 * 共有されたときの絵（og:image）に使える、記事の 1 枚目。中身が見えるカードになる。
 *
 * ただし raw.githubusercontent.com のものは使わない。SNS のクローラが
 * 取りに行けないことがあり、ブランチの先頭を指すので壊れやすくもある。
 * 自分のドメインの控え（/assets/article/…webp）も、WebP を読めないクローラがあるので使わない。
 *
 * @returns {string} 使えなければ空文字（tools/build-og.py が作る絵が要る）
 */
export function sharedPictureOf(article) {
  const first = article.images[0]?.src || '';
  return /^https:\/\/([a-z0-9-]+\.)?giga-school\.com\//.test(first) ? first : '';
}

/**
 * @param {object} o
 * @param {{name: string, slug: string, repo: string, publishedAt: string, updatedAt: string}} o.app
 * @param {{title: string, html: string, images: object[], lead: string}} o.article
 * @param {string[]} [o.use] つかいかたの id。index.html のカードの data-use と同じ
 * @param {string} [o.ogCard] assets/og/<slug>.jpg の URL。無ければ空文字
 * @param {string} [o.changelog] アプリのリポジトリの docs/CHANGELOG.md。無ければ空文字
 * @param {string} [o.updatedAt] 記事が最後に変わった日
 * @returns {string} ページ 1 枚ぶんの HTML
 */
export function articlePage({ app, article, related = [], prev = null, next = null, use = [], ogCard = '',
                              changelog = '', devlogCount = 0, hasManual = false, updatedAt = '' }) {
  const url = `${SITE}/apps/${app.slug}/`;
  const appUrl = `https://${app.slug}.giga-school.com/`;
  const headline = headlineOf(article.title);
  const summary = summaryOf(article.lead);
  /* 記事の写真が使えないときは、カードのサムネイルから作った絵を使う
     （tools/build-og.py）。それも無ければ、サイト共通の絵に落とす。
     ここでファイルの有無は見ない。組み立ては呼ぶ側から渡された事実だけで決める */
  const ogImage = sharedPictureOf(article) || ogCard || OG_FALLBACK;
  /* ⚠️ 「◯月◯日 現在」は、この記事が最後に変わった日。アプリの push 日（app.updatedAt）を
        出さない。正本配布が全部のアプリへ同じ日に push するので、8 月に書いたままの
        記事まで、32 本中 30 本が「2027/01/01 現在」になっていた（2027-01-01）。 */
  const day = updatedAt || app.updatedAt;

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        '@id': `${url}#article`,
        headline,
        description: summary,
        image: ogImage,
        inLanguage: 'ja',
        datePublished: app.publishedAt,
        dateModified: day,
        author: { '@id': `${SITE}/#person` },
        publisher: { '@id': `${SITE}/#person` },
        mainEntityOfPage: url,
        about: {
          '@type': 'WebApplication',
          name: app.name,
          url: appUrl,
          operatingSystem: 'Web ブラウザ',
          inLanguage: 'ja',
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'JPY' },
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'GIGA school', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: '紹介', item: `${SITE}/apps/` },
          { '@type': 'ListItem', position: 3, name: app.name, item: url },
        ],
      },
    ],
  };

  /* 使い方マニュアルへの入口。
     ⚠️ マニュアルが無いアプリでは 1 文字も出さない。/apps/<slug>/manual/ は
        まだ存在しないので、押すと 404 になる。空の入口は行き止まりになる
        （devlogLink が同じ考えで書いてある）。
     ⚠️ 「コードを見る」より上に置く。3 本のうちいちばん押されないのがコードで、
        先生向けのサイトなのに開発者向けの入口が使う人向けより上に在るのは
        順番が逆になる。 */
  const manualLink = hasManual
    ? `        <a class="btn btn--ghost" href="/apps/${app.slug}/manual/">使い方マニュアル</a>\n`
    : '';

  /* 記録が 0 本のアプリでは、まるごと出さない。空の入口は行き止まりになる */
  const devlogLink = devlogCount > 0 ? `    <div class="article__devlog">
      <p class="article__devlog-lead">このアプリを、生成 AI を使ってどう作ったかの記録が ${devlogCount} 本あります。
        出したプロンプトをそのまま載せています。</p>
      <p><a class="btn btn--ghost" href="/devlog/${app.slug}/">${esc(app.name)} のつくり方を読む</a></p>
    </div>

` : '';

  const more = moreNav({ related, prev, next });

  /* 見出しに id を振ってから目次を組む。長さも、組み上がった本文から数える。
     ここを article-md.mjs 側でやらないのは article-toc.mjs の冒頭に書いたとおり。 */
  const { html: body, headings } = withAnchors(article.html);
  const toc = tocOf(headings);
  const reading = readingOf(body);
  /* 目次と「伝える」をひとつの枠にまとめる。広い画面では、この枠ごと
     本文の右の柱になって貼り付く（assets/style.css の .article__rail）。
     まとめてあるのは、格子の 1 つの場所に 2 つは置けないため。 */
  const rail = `    <aside class="article__rail" aria-label="この記事の案内">
${toc}${shareOf({ url, title: headline })}    </aside>

`;

  /* 何の時間に使うアプリなのかを、題のすぐ下で分かるようにする。
     押すとトップの同じ分類だけが出る。トップの絞り込みと同じ 2 本の軸
     （教科・分野と、つかいかた）をそのまま使う。 */
  const grade = gradeLabel(app.grades);
  const tags = [
    /* 学年を先に置く。担任が最初に見るのは「何年生に使えるか」なので、
       教科より前に出す。決めていないアプリでは何も出ない。 */
    grade ? `<span class="chip chip--plain">${esc(grade)}</span>` : '',
    CATEGORY_LABEL[app.category]
      ? `<a class="chip" href="/?cat=${app.category}#apps">${esc(CATEGORY_LABEL[app.category])}</a>`
      : '',
    ...use.filter((u) => USE_LABEL[u])
      .map((u) => `<a class="chip" href="/?use=${u}#apps">${esc(USE_LABEL[u])}</a>`),
    /* 学校で使うかを決める人が、いちばん先に確かめること。
       記事のどこかに書いてはあるが、読まないと分からなかった。 */
    ACCOUNT_LABEL[app.account]
      ? `<span class="chip chip--plain">${esc(ACCOUNT_LABEL[app.account])}</span>` : '',
    STORAGE_LABEL[app.storage]
      ? `<span class="chip chip--plain">${esc(STORAGE_LABEL[app.storage])}</span>` : '',
    AI_CHIP_LABEL[app.ai?.who]
      ? `<span class="chip chip--plain">${esc(AI_CHIP_LABEL[app.ai.who])}</span>` : '',
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="ja">

<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(headline)}｜GIGA school</title>
  <meta name="description" content="${esc(summary)}">
  <meta name="author" content="GIGAyama">
  <meta name="theme-color" content="#ffffff">
  <meta name="color-scheme" content="light dark">
  <link rel="canonical" href="${url}">

  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="alternate" type="application/atom+xml" title="GIGA school の更新" href="/feed.xml">

  <meta property="og:type" content="article">
  <meta property="og:site_name" content="GIGA school">
  <meta property="og:locale" content="ja_JP">
  <meta property="og:title" content="${esc(headline)}">
  <meta property="og:description" content="${esc(summary)}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${esc(ogImage)}">
  <meta property="article:published_time" content="${app.publishedAt}">
  <meta property="article:modified_time" content="${day}">
  <meta name="twitter:card" content="summary_large_image">

  <link rel="stylesheet" href="/assets/style.css">
  <script src="/assets/article.js" defer></script>
  <script src="/assets/copy.js" defer></script>
${THEME_SCRIPT}

  <script type="application/ld+json">
${JSON.stringify(ld, null, 2)}
  </script>
</head>

<body>
${HEADER}

  <main class="wrap article article--read">
    <nav class="crumbs" aria-label="パンくず">
      <a href="/">トップ</a>
      <span aria-hidden="true">›</span>
      <a href="/apps/">紹介</a>
      <span aria-hidden="true">›</span>
      <span aria-current="page">${esc(app.name)}</span>
    </nav>

    <header class="article__head">
      <p class="article__series">教室で使えるかもしれないもの作り</p>
      <h1 class="article__title">${esc(headline)}</h1>
      <p class="article__meta">
        <time datetime="${day}">${day.replace(/-/g, '/')}</time> 現在
        <span class="article__len">読むのに約 ${reading.minutes} 分</span>
      </p>
${tags.length ? `      <p class="article__tags">${tags.join('')}</p>\n` : ''}      <p class="article__actions">
        <a class="btn btn--primary" href="${appUrl}">${esc(app.name)} を開く</a>
${manualLink}        <a class="btn btn--ghost" href="https://github.com/GIGAyama/${esc(app.repo)}" rel="noopener">コードを見る</a>
      </p>
    </header>

${rail}    <div class="prose prose--article">
${body}
    </div>

${aiSection(app)}${changelogSection(changesOf(changelog), esc)}    <!-- 狭い画面でだけ、読んでいるあいだ下に貼り付く。position: sticky なので、
         本文を読み終えるとこの位置に収まり、下の「開く」と重ならない -->
    <p class="article__sticky">
      <a class="btn btn--primary" href="${appUrl}">${esc(app.name)} を開く</a>
    </p>

    <aside class="article__end">
      <p class="article__end-lead">${esc(app.name)} は、ブラウザだけで動く無償のアプリです。</p>
      <p class="article__actions">
        <a class="btn btn--primary" href="${appUrl}">${esc(app.name)} を開く</a>
${manualLink}        <a class="btn btn--ghost" href="/apps/">ほかの紹介を読む</a>
      </p>
    </aside>

    <!-- 開発記録（/devlog/）への入口。記録のあるアプリにだけ出る。
         ⚠️ ここは先生向けではない。導入を決める材料の列に混ぜないよう、
            「開く」と「ほかの紹介」より下、自己紹介より上に置いてある。
         ⚠️ 本数は data/devlog.json から来る。書き出すのは build-devlog.mjs で、
            朝の流れでは build-articles.mjs より先に走らせる。順を入れ替えると、
            公開した当日だけ本数が 1 日ぶん古くなる。 -->
${devlogLink}    <!-- だれが書いたのかは、学校で使うかを決めるときの材料になる。
         自己紹介のページには書いてあるのに、紹介記事からは 1 本もつながっていなかった。
         ⚠️ aside にしない。すぐ上の .article__end も aside で、名前のない
            complementary の目印が 2 つ並ぶと、読み上げで見分けがつかなくなる -->
    <div class="article__author">
      <img class="article__author-face" src="/assets/profile.webp"
           srcset="/assets/profile-sm.webp 256w, /assets/profile.webp 512w" sizes="72px"
           width="512" height="512" loading="lazy" decoding="async" alt="">
      <div>
        <p class="article__author-name">GIGA山</p>
        <p class="article__author-role">小学校教員／このサイトのアプリをつくっている人</p>
        <p class="article__author-text">教室で「これがあれば」と思ったものをつくって、
        無償で公開しています。<a href="/profile/">自己紹介を読む</a></p>
      </div>
    </div>
${more}
  </main>

${FOOTER}
</body>

</html>
`;
}

/**
 * 紹介ページの一覧（/apps/）を組み立てる。
 *
 * 記事ページと同じ骨組みを使う。中身は data/articles.json と data/apps.json の
 * 突き合わせなので、手で書き足すところはない。
 *
 * @param {object} o
 * @param {object[]} o.articles data/articles.json の items
 * @param {object[]} o.apps     data/apps.json の items（hidden を含む）
 * @param {string} o.lastmod
 * @returns {string} ページ 1 枚ぶんの HTML
 */
/** 分野ごとの入口へのリンク。数はアプリの本数（記事の本数ではない）。 */
function catChips(apps) {
  const shown = apps.filter((a) => a.hidden !== true && a.slug);
  return Object.entries(CATEGORY_LABEL).map(([id, label]) => {
    const n = shown.filter((a) => (CATEGORY_LABEL[a.category] ? a.category : 'other') === id).length;
    if (!n) return '';
    return `<a class="chip" href="/apps/category/${id}/">${esc(label)}`
      + `<span class="count">${n}</span></a>`;
  }).filter(Boolean).join('');
}

export function articleIndexPage({ articles, apps, lastmod }) {
  const url = `${SITE}/apps/`;
  const byslug = new Map(apps.map((a) => [a.slug, a]));

  /* 載せるのは、記事があって、かつサイトから外していないものだけ */
  const items = articles
    .filter((a) => a.slug && byslug.get(a.slug) && byslug.get(a.slug).hidden !== true)
    .map((a) => ({ ...a, app: byslug.get(a.slug) }))
    /* 新しく公開したものが上。同じ日なら名前順 */
    .sort((x, y) => (y.app.publishedAt || '').localeCompare(x.app.publishedAt || '')
      || String(x.name).localeCompare(String(y.name), 'ja'));

  const title = `アプリの紹介（${items.length} 本）`;
  const description = `小学校の教員がつくった Web アプリの、つくった理由と使い方をまとめた紹介記事 ${items.length} 本の一覧です。`;

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${url}#page`,
        name: title,
        description,
        inLanguage: 'ja',
        url,
        isPartOf: { '@id': `${SITE}/#website` },
        dateModified: lastmod,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: items.length,
          itemListElement: items.map((a, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name: headlineOf(a.title),
            url: `${SITE}/apps/${a.slug}/`,
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'GIGA school', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: '紹介', item: url },
        ],
      },
    ],
  };

  const rows = items.map((a) => {
    const cat = a.app.category || 'other';
    return `        <li class="article-item" style="--cat:${CATEGORY_COLOR[cat] || CATEGORY_COLOR.other}">
          <a class="article-item__media" href="/apps/${a.slug}/" tabindex="-1" aria-hidden="true">
            <img src="/assets/thumbs/${a.slug}-1.webp" alt="" width="640" height="400" loading="lazy" decoding="async">
          </a>
          <div class="article-item__body">
            <p class="article-item__top">
              <span class="tag">${esc(CATEGORY_LABEL[cat] || CATEGORY_LABEL.other)}</span>
              <span class="article-item__app">${esc(a.name)}</span>
            </p>
            <h3 class="article-item__title"><a href="/apps/${a.slug}/">${esc(headlineOf(a.title))}</a></h3>
            <p class="article-item__lead">${esc(a.summary)}</p>
            <p class="article-item__meta">
              <time datetime="${a.app.publishedAt}">${a.app.publishedAt.replace(/-/g, '/')}</time>
              <span>公開</span>
            </p>
          </div>
        </li>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="ja" class="no-js">

<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}｜GIGA school</title>
  <meta name="description" content="${esc(description)}">
  <meta name="author" content="GIGAyama">
  <meta name="theme-color" content="#ffffff">
  <meta name="color-scheme" content="light dark">
  <link rel="canonical" href="${url}">

  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="alternate" type="application/atom+xml" title="GIGA school の更新" href="/feed.xml">

  <meta property="og:type" content="website">
  <meta property="og:site_name" content="GIGA school">
  <meta property="og:locale" content="ja_JP">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${OG_FALLBACK}">
  <meta name="twitter:card" content="summary_large_image">

  <link rel="stylesheet" href="/assets/style.css">
  <script src="/assets/search.js" defer></script>
${THEME_SCRIPT}

  <script type="application/ld+json">
${JSON.stringify(ld, null, 2)}
  </script>
</head>

<body>
${HEADER}

  <main class="wrap article">
    <nav class="crumbs" aria-label="パンくず">
      <a href="/">トップ</a>
      <span aria-hidden="true">›</span>
      <span aria-current="page">紹介</span>
    </nav>

    <header class="article__head">
      <h1 class="article__title">アプリの紹介</h1>
      <p class="article__meta">
        つくった理由と使い方をまとめた記事が ${items.length} 本あります。
      </p>
      <p class="article__actions">
        <a class="btn btn--primary" href="/#apps">アプリの一覧を見る</a>
      </p>
    </header>

    <!-- 記事の中を探す。索引は大きいので、この欄に触れるまで読み込まない。
         JavaScript が無いときは .no-js が付いたままなので、CSS が隠す -->
    <div class="article-search" data-article-search>
      <div class="search">
        <span class="search__icon" aria-hidden="true">🔍</span>
        <label class="visually-hidden" for="article-search">紹介記事の中を検索</label>
        <input type="search" id="article-search" autocomplete="off" spellcheck="false"
               placeholder="記事の中を検索（例：ローマ字、ふりかえり、二学期）">
        <button type="button" class="search__clear" aria-label="検索語を消す">✕</button>
      </div>
    </div>
    <p class="article-search__status" data-search-status role="status" aria-live="polite"></p>
    <ul class="hit-list" data-search-results hidden></ul>

    <!-- 分類の入口。押すと、その分類のアプリと紹介だけのページに移る。
         トップの絞り込みと違って JavaScript は要らない -->
    <div data-search-hide>
      <h2 class="cat-title">分野から探す</h2>
      <div class="chips">${catChips(apps)}</div>
    </div>

    <h2 class="cat-title" data-search-hide>新しい順にすべて</h2>
    <ul class="article-list">
${rows}
    </ul>
  </main>

${FOOTER}
</body>

</html>
`;
}

/**
 * トップページのカードから、紹介ページへのリンクを貼り直す。
 *
 * カードは index.html に直接書いてあるので、手で足すこともできる。
 * それをしないのは、アプリが増えたときに片方だけ古くなるため。
 * 記事のある slug の一覧を渡して、毎回まるごと貼り直す。
 *
 * 目印は class="card__actions"。この段落だけを外して入れ直すので、
 * 何度走らせても同じ形になる。
 */
export function linkCards(html, { articles, manuals = new Set() }) {
  const CARD = /<li class="card"[\s\S]*?<\/li>/g;
  let added = 0;

  const next = html.replace(CARD, (card) => {
    // どのアプリのカードかは「開く」のリンク先で見分ける
    const m = card.match(/class="card__open" href="https:\/\/([a-z0-9-]+)\.giga-school\.com\//);
    const slug = m?.[1];

    /* 以前に貼ったものを、まず外す。
       目印は card__note。かつては card__foot の中に、小さな文字リンクとして
       直接置いていた。形を変えたときに古いほうを外し忘れると、
       1 枚のカードに同じリンクが 2 つ並ぶ。両方の形を外す。 */
    let out = card
      .replace(/\s*<p class="card__actions">[\s\S]*?<\/p>/g, '')
      .replace(/\s*<a class="card__note"[\s\S]*?<\/a>/g, '');
    if (!slug) return out;

    /* ⚠️ 紹介記事とマニュアルは、1 回でまとめて貼る。
       別々に呼ぶと、card__actions を丸ごと入れ替える作りなので、
       あとから呼んだほうが前のを消す。 */
    const links = [
      articles.has(slug)
        ? `<a class="card__note" href="/apps/${slug}/">`
          + '<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-book"/></svg>'
          + '<span>紹介を読む</span></a>'
        : '',
      /* 使い方は、紹介記事が無いアプリでも出す。マニュアルだけあるアプリの
         入口が、トップのカードのほかに無くなるため。 */
      manuals.has(slug)
        ? `<a class="card__note card__note--manual" href="/apps/${slug}/manual/">`
          + '<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-doc"/></svg>'
          + '<span>使い方を見る</span></a>'
        : '',
    ].filter(Boolean);
    if (!links.length) return out;

    /* 文字は span で包む。ボタンの中は「絵・文字・矢印」の 3 つで、
       文字の両側に余白を寄せて中央に置き、矢印だけを右端に逃がす。 */
    const link = `<p class="card__actions">${links.join('')}</p>`;

    /* card__foot の手前に、独立した行として置く。
       プライバシーや利用規約と同じ大きさの文字リンクにすると埋もれる。

       ⚠️ 字下げは、もともと card__foot に付いていたものをそのまま使う。
          決め打ちの空白を入れると、1 回目と 2 回目で結果が変わる
          （1 回目に card__foot が 2 字ぶん右へずれ、2 回目でようやく落ち着く）。
          朝の流れは毎日ここを通るので、通すたびに変わる形にしない。 */
    const at = out.indexOf('<p class="card__foot">');
    if (at === -1) return out;
    const indent = out.slice(0, at).match(/\n([ \t]*)$/)?.[1] ?? '            ';
    added += links.length;
    return out.slice(0, at) + link + '\n' + indent + out.slice(at);
  });

  return { html: next, added };
}
