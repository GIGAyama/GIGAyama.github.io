#!/usr/bin/env node
/**
 * 各アプリのリポジトリに置いてある note 記事を取ってきて、
 * giga-school.com/apps/<slug>/ の紹介ページとして書き出す。
 *
 *   node tools/build-articles.mjs          GitHub を見に行って組み直す
 *   node tools/build-articles.mjs --dry-run  書かずに結果だけ出す
 *
 * 依存パッケージはない。Node 20 以降の fetch をそのまま使う。
 *
 * ── なぜトップと同じドメインに置くのか ─────────────────
 *
 * giga-school.com は長らくトップ 1 ページだけだった。アプリはすべて
 * 別サブドメインで、しかも画面を JavaScript で描くものが多い。
 * 検索する側から見ると、読むものがどこにも無いサイトである。
 *
 * 記事は 1 本 5,000〜8,000 字あり、教室で使った人にしか書けない中身になっている。
 * これをトップと同じドメインに置くと、サイト全体の厚みになる。
 * サブドメイン側に散らすと、31 の薄いサイトが並ぶだけで、どれも育たない。
 *
 * ── 画像を取り込まない理由 ────────────────────────
 *
 * 記事 1 本で 20 枚前後、31 本ぶんで 717 枚・約 170MB ある。
 * このリポジトリに入れると clone も配信も重くなる。
 *
 * 画像はアプリのリポジトリに置いたまま、そのアプリのサブドメインから読む。
 * GitHub Pages はリポジトリの中身をそのまま配るので、たいていはそこで公開されている。
 *
 * ── ただし「たいてい」であって、いつもではない ──────────────
 *
 * Vite で dist/ を組んで、その dist/ だけを配っているアプリが 11 本ある。
 * こちらは docs/note/images/ が配信物に入らないので、サブドメインからは読めない。
 * ビルドに画像を足す手もあるが、あれらのリポジトリは dist の大きさを
 * 品質ゲートで見張っているので、数 MB の画面写真を入れると今度はそこで止まる。
 *
 * そこで、URL を組み立てたら実際に 1 枚たたいて確かめる。
 * 届かなければ、自分のドメインに置いた控え（assets/article/）から読む。
 * 推測で決めると、配信の形が変わったときに黙って画像が消える。
 * 確かめて決めておけば、直したその次の回から自動で戻る。
 *
 * ── 控えは、ここが作らせる ──────────────────────────
 *
 * 順番は「全部取ってくる → 足りない控えを作る → ページを書く」。写真を足した記事も、
 * その回のうちに控えを指すページになる（tools/lib/make-pictures.mjs）。
 *
 * ⚠️ 控えを作れなかった記事は、**そのアプリだけ**前の日のページのまま残す。
 *    GitHub を直接指すページは書き出さない。学校のフィルタリングがページごと止めるので、
 *    最後の検査（Zero-CDN）が必ず落ち、関係のない 38 本の更新まで道連れになるため
 *    （2026-11 には 14 回つづけて止まった。わけは tools/lib/held.mjs）。
 */

import { access, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { articlePage, headlineOf, relatedOf, sharedPictureOf, summaryOf } from './lib/article-page.mjs';
import {
  endUntouched, endWithReport, gatherDocs, pickApps, readLedger,
} from './lib/doc-pages.mjs';
import { ghFileChangedAt, ghFindDoc } from './lib/gh.mjs';
import { makeCards } from './lib/make-pictures.mjs';

const ROOT = new URL('..', import.meta.url);
const INDEX = new URL('data/articles.json', ROOT);
const PAGE = new URL('index.html', ROOT);
const APPS_DIR = new URL('apps/', ROOT);

/** 記事のファイル名。XXX_automatic の ARTICLE_NAME と同じ見立て。 */
const ARTICLE_NAME = /note[-_]?article|article[-_]?note/i;

const AGENT = 'giga-school-build-articles';

/**
 * 記事 1 本を取ってくる。置いていなければ null。取れなければ例外。
 * @returns {Promise<{path: string, markdown: string} | null>}
 */
const fetchArticle = (repo) => ghFindDoc(repo, 'docs/note', (name) => ARTICLE_NAME.test(name), AGENT);

/** 公開するには足りないところ。足りていれば空文字 */
const lacking = (article) => (article.title && article.charCount >= 1200 ? ''
  : `記事として足りません（題:${article.title ? 'あり' : 'なし'} / ${article.charCount} 字）`);

/**
 * トップページのカードから、slug ごとの「つかいかた」を読み取る。
 * @param {string} page index.html の中身
 * @returns {Map<string, string[]>}
 */
function usesOf(page) {
  const out = new Map();
  for (const card of page.match(/<li class="card"[^>]*>/g) ?? []) {
    const slug = card.match(/data-slug="([^"]+)"/)?.[1];
    if (!slug) continue;
    out.set(slug, (card.match(/data-use="([^"]*)"/)?.[1] ?? '').split(' ').filter(Boolean));
  }
  return out;
}

const main = async () => {
  const data = await readLedger('data/apps.json');
  /* hidden は入らない。すでに作ってある紹介ページは、下の後始末で消える。 */
  const { apps, only, dry } = pickApps(data.items, process.argv);

  /* 前回の台帳。据え置くアプリの行と、--repo で 1 本だけ組んだときの残りの行になる。 */
  const before = (await readLedger('data/articles.json')).items ?? [];

  /* 各アプリの docs/CHANGELOG.md。本人が書いたものだけで、コミットからは作らない
     （理由は tools/lib/changelog.mjs）。まだ無ければ、その節が出ないだけ。

     ⚠️ ここで GitHub を叩かない。この道具は note 記事のある 32 本しか回らないので、
        ここで集めるとトップページに出す全 39 本ぶんが揃わない。集めるのは
        全 39 本を回る tools/sync-updates.mjs --fetch の役目。 */
  const changelogs = (await readLedger('data/changelog.json')).apps ?? {};

  /* 使い方マニュアルのあるアプリ。記事から入口を出すかどうかに使う。
     まだ組んでいなければ「無い」として進む（次の回には入る）。 */
  const manualSlugs = new Set(((await readLedger('data/manuals.json')).items ?? [])
    .map((m) => m.slug).filter(Boolean));

  const gathered = await gatherDocs({
    kind: 'article', label: '紹介記事', builder: 'tools/build-articles.mjs',
    apps, before, find: fetchArticle, lacking,
    agent: AGENT, generatedAt: data.generatedAt, only, dry,
  });
  const { docs, held, missing } = gathered;
  let { behind } = gathered;
  if (!docs.length) return endUntouched({ label: '紹介記事', held, before, only });

  const built = [];
  for (const { app, path, doc, imageHost } of docs) {
    built.push({
      slug: app.slug,
      repo: app.repo,
      name: app.name,
      title: doc.title,
      headline: headlineOf(doc.title),
      summary: summaryOf(doc.lead),
      source: path,
      images: doc.images.length,
      imageHost,
      charCount: doc.charCount,
      /* ⚠️ アプリの最終 push（app.updatedAt）で代えない。正本配布が 42 本へ
            毎日 push するので、それを使うと全部の紹介ページが同じ日付に揃う。
            実際 2026-08-30 の時点で sitemap の 90 URL 中 88 が同じ日だった。
            見るのは note 記事そのものが最後に変わった日。
            取れなかったときは前の日の値を残す。前の値も無いときだけ push 日へ
            逃がす（空にすると「◯月◯日現在」や article:modified_time が空のまま
            出てしまうため）。 */
      updatedAt: (await ghFileChangedAt(app.repo, path, AGENT))
        || held.rowOf(app.slug)?.updatedAt || app.updatedAt,
    });
    console.log(`  ✅ ${app.name}（${doc.charCount}字 / 画像 ${doc.images.length}枚 / ${imageHost}）`);
  }

  /* 公開される紹介ページのぜんぶ。据え置いたアプリは、前の日の行のまま入る */
  const rows = held.carry(built, only);

  /* ---------- 共有されたときの絵 ----------
     記事の 1 枚目を使えないアプリ（控えから読む 12 本）だけ、カードの
     サムネイルから作る。まだ無いものだけ。作れなくてもページは出す
     （サイト共通の絵に落ちるだけ）。やり残しとしては数える。 */
  if (!dry) {
    const exists = (rel) => access(new URL(rel, ROOT)).then(() => true, () => false);
    const cardless = [];
    for (const { app, doc } of docs) {
      if (!sharedPictureOf(doc) && !(await exists(`assets/og/${app.slug}.jpg`))
        && await exists(`assets/thumbs/${app.slug}-1.webp`)) cardless.push(app.slug);
    }
    if (!makeCards(cardless)) behind = true;
  }

  /* ---------- ページを書き出す ----------
     記事どうしをつなぐには、31 本ぶんの題と公開日がそろっている必要がある。
     並びは /apps/ の一覧と同じ「新しく公開した順」にして、前後の記事が
     一覧の並びと食い違わないようにする。 */
  const byslug = new Map(data.items.map((i) => [i.slug, i]));
  /* ⚠️ 「ほかの紹介」と前後の行き先は、組んだぶんではなく **公開されている
     ぜんぶ** から選ぶこと。--repo で 1 本だけ組むと built は 1 本なので、
     ここを built のままにすると、そのページから「ほかの紹介」3 本と
     前後の行き先がまるごと消える（2026-08-30 に実際に消えた）。
     台帳に無い名前は byslug で補えないので、前回ぶんは name/headline を
     そのまま使う。 */
  const all = rows
    .map((b) => ({
      slug: b.slug,
      name: b.name,
      headline: b.headline,
      category: byslug.get(b.slug)?.category || 'other',
      publishedAt: byslug.get(b.slug)?.publishedAt || '1970-01-01',
    }))
    .sort((x, y) => (y.publishedAt || '').localeCompare(x.publishedAt || '')
      || String(x.name).localeCompare(String(y.name), 'ja'));

  /* 「つかいかた」はトップページのカードにしか無い（data-use）。
     data/apps.json には教科・分野しか持たせていないので、ここで読み取って渡す。
     正本を増やさないための読み取りなので、見つからなければチップを出さないだけ。 */
  const uses = usesOf(await readFile(PAGE, 'utf8'));

  /* 開発記録の本数。記事の末尾に「このアプリのつくり方」を出すかの判断に使う。
     ⚠️ data/devlog.json は tools/build-devlog.mjs が書く。朝の流れでは
        こちらより先に走らせてある。まだ無くても記事は組める（入口が出ないだけ）。 */
  const devlogCounts = new Map();
  for (const e of (await readLedger('data/devlog.json')).items ?? []) {
    devlogCounts.set(e.slug, (devlogCounts.get(e.slug) ?? 0) + 1);
  }

  for (const { app, doc: article } of docs) {
    const { related, prev, next } = relatedOf(app.slug, all);
    /* 記事の画面写真がサブドメインから読めないアプリのために、
       カードのサムネイルから作った絵を置いてある（tools/build-og.py）。
       あれば使う。無ければサイト共通の絵に落ちる（これまでどおり）。 */
    const card = new URL(`assets/og/${app.slug}.jpg`, ROOT);
    let ogCard = '';
    try { await access(card); ogCard = `https://giga-school.com/assets/og/${app.slug}.jpg`; }
    catch (e) { /* まだ作っていない */ }
    const html = articlePage({ app, article, related, prev, next,
      use: uses.get(app.slug) ?? [], ogCard, changelog: changelogs[app.repo] ?? '',
      devlogCount: devlogCounts.get(app.slug) ?? 0,
      /* ⚠️ tools/build-manuals.mjs より「あと」に走らせること。先に走ると、
         マニュアルを公開した当日だけ、記事から入口が出ない
         （build-devlog.mjs を先に置いてあるのと同じ理由）。 */
      hasManual: manualSlugs.has(app.slug) });
    if (!dry) {
      const dir = new URL(`${app.slug}/`, APPS_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(new URL('index.html', dir), html);
    }
  }

  if (!dry) {
    /* 前回あって今回消えた紹介ページを残さない。
       記事を取り下げたのにページだけ生き続けると、サイトマップと食い違う。
       （取れなかったアプリは rows に前の日の行で入っているので、消えない） */
    if (only) {
      /* ⚠️ --repo で 1 本だけ組んだときは、そもそも後始末をしない。
         見ていない 31 本を「記事が無くなった」と決めつけることになる。
         build-manuals.mjs と同じ扱い。 */
      console.log('  （--repo が付いているので、後始末はしない）');
    } else {
      /* apps ではなく data.items 全部と、前の台帳を見る。hidden を立てた直後は apps から
         外れているし、一覧から行ごと外したアプリは前の台帳にしか残っていない。
         見ないと、どこからも辿れない古いページが公開されたままになる。 */
      const keep = new Set(rows.map((row) => row.slug));
      for (const { slug } of [...data.items, ...before]) {
        if (!slug || keep.has(slug)) continue;
        /* ⚠️ ディレクトリごと消さない。apps/<slug>/manual/ は
           tools/build-manuals.mjs の持ち物で、記事の有無とは関係が無い。
           記事を取り下げただけでマニュアルまで消えると、そのアプリは
           トップのカードからしか辿れなくなる。 */
        await rm(new URL(`${slug}/index.html`, APPS_DIR), { force: true });
        await rmdir(new URL(`${slug}/`, APPS_DIR)).catch(() => {
          /* manual/ が残っていれば空でないので消えない。それでよい */
        });
      }
    }

    /* ⚠️ 書くのは built ではなく rows（組めたもの ＋ 据え置いたもの）。
       据え置いた行を落とすと、ページは残るのに台帳だけが欠ける。トップの導線と
       サイトマップと検索の索引が台帳を見ているので、ページは在るのにどこからも
       辿れない形になる。--repo で 1 本だけ組んだときも同じで、そちらでは実際に
       踏んだ（週案エディタが 1 本消えた・2026-08-30）。 */
    await writeFile(INDEX, JSON.stringify({
      _comment: 'tools/build-articles.mjs が書き出す。手で書き足さない。',
      generatedAt: data.generatedAt,
      items: rows,
    }, null, 1) + '\n');

    /* ⚠️ トップのカードへのリンク貼りは tools/sync-updates.mjs へ移した。
       index.html を書くのは元々あちらの役目で、書き手が 2 人いること自体が
       順番の罠になっていた。しかも紹介とマニュアルは card__actions を
       丸ごと入れ替える作りなので、別々に貼ると、あとから貼ったほうが
       前のを消す。1 回でまとめて貼る（2026-08-29）。 */
  }

  return endWithReport({ label: '紹介記事', built, missing, held, behind, dry });
};

/* ⚠️ 取りこんだだけで走らせない。ここは書き出しも削除もする道具なので、
   別のファイルから import した拍子に本番の生成物を書き替えてしまう。 */
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
