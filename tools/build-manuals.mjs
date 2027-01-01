#!/usr/bin/env node
/**
 * 各アプリのリポジトリに置いてある使い方マニュアルを取ってきて、
 * giga-school.com/apps/<slug>/manual/ として書き出す。
 *
 *   node tools/build-manuals.mjs            GitHub を見に行って組み直す
 *   node tools/build-manuals.mjs --dry-run  書かずに結果だけ出す
 *   node tools/build-manuals.mjs --repo Qalc  1 本だけ
 *
 * 依存パッケージはない。Node 20 以降の fetch をそのまま使う。
 *
 * ── なぜ紹介記事とは別に要るのか ─────────────────────
 *
 * アプリのフッターにある「使い方を読む」の行き先は、長らく紹介記事だった。
 * あれは先生に向けて「なぜ作ったか」を書いたもので、いま画面の前にいて
 * 「このボタンは何ですか」と困っている人が求めているものではない。
 *
 * ── 置き場と名前 ──────────────────────────────
 *
 * docs/manual/manual.md の決め打ち。記事（docs/note/*note-article*.md）が
 * 正規表現なのは、32 本の repo にすでにある名前を後から拾ったからで、
 * マニュアルはこれから作るので、揺れる前に固定した。
 *
 * ⚠️ ただし「決め打ちにして黙って飛ばす」ことはしない。docs/manual/ が
 *    あるのに manual.md が無いときは、見つかった名前を添えて ❌ の行で言う。
 *    書いたのに出ない、がいちばん気づけない。
 *
 * ── 画像を取りこまない理由も、控えの作りかたも、記事と同じ ──────
 *
 * 画像はアプリのリポジトリに置いたまま、そのアプリのサブドメインから読む。
 * 届かないアプリのぶんだけ、自分のドメインに控え（WebP）を作って、そこから読む。
 * 取ってくる・控えを作る・外を指すものを据え置く、までは記事とまったく同じ道
 * （tools/lib/doc-pages.mjs）。
 *
 * ⚠️ 控えの置き場は /assets/manual/ で、記事の /assets/article/ とは分ける。
 *    どちらも 01-home.png のような名前になるので、同じ入れ物では必ず衝突する。
 *
 * ── 「いつの画面か」で嘘をつかない ───────────────────
 *
 * 更新日はアプリの最終 push ではなく、manual.md 自身が最後に変わった日を使う。
 * マニュアルは印刷して配られるものなので、コードを 1 行直しただけの朝に
 * 「今日現在の画面です」と出るのは嘘になる。
 */

import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { summaryOf } from './lib/article-page.mjs';
import {
  endUntouched, endWithReport, gatherDocs, pickApps, readLedger,
} from './lib/doc-pages.mjs';
import { ghFileChangedAt, ghListMarkdown, ghReadDoc, probe } from './lib/gh.mjs';
import { manualPage } from './lib/manual-page.mjs';

const AGENT = 'giga-school-build-manuals';
const ROOT = new URL('..', import.meta.url);
const INDEX = new URL('data/manuals.json', ROOT);
const APPS_DIR = new URL('apps/', ROOT);

/** マニュアルの置き場と名前。giga-manual スキルと同じ約束。 */
const MANUAL_DIR = 'docs/manual';
const MANUAL_NAME = 'manual.md';

const MANUAL_PATH = `${MANUAL_DIR}/${MANUAL_NAME}`;

/**
 * マニュアル 1 本を取ってくる。置き場ごと無ければ null。
 * 置き場はあるのに名前が違うときは、例外にする（「書いたのに出ない」を黙って飛ばさない）。
 */
async function fetchManual(repo) {
  const names = await ghListMarkdown(repo, MANUAL_DIR, AGENT);
  if (!names.length) return null;
  if (names.includes(MANUAL_NAME)) return ghReadDoc(repo, MANUAL_PATH, AGENT);
  throw new Error(`${MANUAL_DIR}/ はありますが、${MANUAL_NAME} がありません（在るのは ${names.join('、')}）`);
}

const chaptersOf = (manual) => manual.headings.filter((h) => h.level === 2).length;

/**
 * 公開するには足りないところ。足りていれば空文字。
 *
 * 書き手の手元の lint（giga-manual スキル）を通していないものが来ることを前提に
 * している。tools/build-devlog.mjs と同じ考え。
 *
 * ⚠️ 画面写真 0 枚を落とすのは、「どのボタンを押せば何ができるか」を
 *    伝えるのがマニュアルだから。文章だけのものは公開しない。
 */
const lacking = (manual) => (
  manual.title && chaptersOf(manual) >= 2 && manual.images.length && manual.charCount >= 400 ? ''
    : `マニュアルとして足りません（題:${manual.title ? 'あり' : 'なし'} / 章 ${chaptersOf(manual)}`
      + ` / 画面写真 ${manual.images.length} 枚 / ${manual.charCount} 字）`);

/**
 * 利用規約とプライバシーポリシーの URL。届くものだけ。
 *
 * ⚠️ 推測で出さない。37 本は持っているが、全部ではない。
 *    押した先が 404 になるくらいなら、リンクを出さないほうがいい。
 *    確かめて台帳に残しておけば、置いたその次の回から自動で出る。
 *
 * ⚠️ 確かめられなかったとき（サイトが答えない）は、前の台帳の値を残す。
 *    「無い」と取り違えると、その日だけリンクが消える。
 */
async function legalUrls(slug, before) {
  const of = async (name, was) => {
    const url = `https://${slug}.giga-school.com/${name}`;
    const seen = await probe(url);
    return seen === 'unknown' ? (was ?? '') : (seen === 'yes' ? url : '');
  };
  const [termsUrl, privacyUrl] = await Promise.all([
    of('terms.html', before?.termsUrl), of('privacy.html', before?.privacyUrl),
  ]);
  return { termsUrl, privacyUrl };
}

const main = async () => {
  const data = await readLedger('data/apps.json');
  const { apps, only, dry } = pickApps(data.items, process.argv);

  /* 前回の台帳。据え置くアプリの行と、--repo で 1 本だけ組んだときの残りの行になる。 */
  const before = (await readLedger('data/manuals.json')).items ?? [];

  /* 紹介記事のあるアプリ。パンくずと導線を出すかどうかに使う。
     まだ組んでいなければ「無い」として進む（次の回には入る）。 */
  const hasArticle = new Set(((await readLedger('data/articles.json')).items ?? [])
    .map((a) => a.slug).filter(Boolean));

  /* 各アプリが書いた更新ログ。集めるのは、全 39 本を回る
     tools/sync-updates.mjs --fetch の役目。ここで GitHub を叩かない。
     まだ無ければ「誰も書いていない」として進む（節が出ないだけ）。 */
  const changelogs = (await readLedger('data/changelog.json')).apps ?? {};

  const { docs, held, missing, behind } = await gatherDocs({
    kind: 'manual', label: '使い方マニュアル', builder: 'tools/build-manuals.mjs',
    apps, before, find: fetchManual, lacking,
    agent: AGENT, generatedAt: data.generatedAt, only, dry,
  });
  if (!docs.length) return endUntouched({ label: '使い方マニュアル', held, before, only });

  const built = [];
  for (const { app, path, doc: manual, imageHost } of docs) {
    const was = held.rowOf(app.slug);
    /* manual.md 自身が最後に変わった日。取れなければ前の日の値を残す */
    const updatedAt = (await ghFileChangedAt(app.repo, path, AGENT)) || was?.updatedAt || app.updatedAt;
    const legal = await legalUrls(app.slug, was);
    built.push({
      slug: app.slug,
      repo: app.repo,
      name: app.name,
      title: manual.title,
      summary: summaryOf(manual.lead),
      source: path,
      chapters: chaptersOf(manual),
      images: manual.images.length,
      imageHost,
      charCount: manual.charCount,
      updatedAt,
      ...legal,
    });

    const html = manualPage({
      app, manual, updatedAt,
      hasArticle: hasArticle.has(app.slug),
      changelog: changelogs[app.repo] ?? '',
      ...legal,
    });
    if (!dry) {
      const dir = new URL(`${app.slug}/manual/`, APPS_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(new URL('index.html', dir), html);
    }
    console.log(`  ✅ ${app.name}（${chaptersOf(manual)} 章 / 画面写真 ${manual.images.length} 枚`
      + ` / ${manual.charCount} 字 / ${imageHost}）`);
  }

  if (!dry) {
    /* 公開されるマニュアルのぜんぶ。据え置いたアプリは、前の日の行のまま入る */
    const rows = held.carry(built, only);

    if (only) {
      /* 見ていないアプリを「無くなった」と決めつけることになるので、消さない */
      console.log('  （--repo が付いているので、後始末はしない）');
    } else {
      /* 前の台帳も見る。一覧（data/apps.json）から行ごと外したアプリは、
         そちらにしか残っていない（build-articles.mjs と同じ） */
      const keep = new Set(rows.map((row) => row.slug));
      for (const { slug } of [...data.items, ...before]) {
        if (!slug || keep.has(slug)) continue;
        /* マニュアルだけを消す。紹介ページ（apps/<slug>/index.html）は
           build-articles.mjs の持ち物なので触らない。 */
        await rm(new URL(`${slug}/manual/index.html`, APPS_DIR), { force: true });
        await rmdir(new URL(`${slug}/manual/`, APPS_DIR)).catch(() => {});
        await rmdir(new URL(`${slug}/`, APPS_DIR)).catch(() => {});
      }
    }

    /* ⚠️ 書くのは built ではなく rows。据え置いた行や、--repo で見ていない行を
       落とすと、ページは残るのに台帳だけが欠ける。トップの導線も検索の索引も
       台帳を見ているので、ページは在るのにどこからも辿れない形になる。
       2026-08-30 に実際に踏んだ（週案エディタが 1 本消えた）。 */
    await writeFile(INDEX, JSON.stringify({
      _comment: 'tools/build-manuals.mjs が書き出す。手で書き足さない。',
      generatedAt: data.generatedAt,
      items: rows,
    }, null, 1) + '\n');
  }

  return endWithReport({ label: '使い方マニュアル', built, missing, held, behind, dry });
};

/* ⚠️ 取りこんだだけで走らせない。書き出しも削除もする道具なので、
   import した拍子に本番の生成物を書き替えてしまう。 */
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
