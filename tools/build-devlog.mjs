/**
 * アプリ側の docs/devlog/*.md を取ってきて、/devlog/ のページに組み直す。
 *
 *   node tools/build-devlog.mjs           GitHub から取って組む
 *   node tools/build-devlog.mjs --local   手元の docs/devlog/ だけで組む（試すとき）
 *
 * ── 紹介記事とまったく同じ道 ──────────────────────
 *
 * tools/build-articles.mjs が docs/note/*-note-article.md を /apps/<slug>/ にする、
 * あの仕組みと同じ。取り方（api ヘルパ）も、描き方（renderArticle）も共通。
 * 別の道を作ると、片方だけ直したときに食いちがう。
 *
 * ── published: true のものだけ出す ────────────────
 *
 * ⚠️ 絞るのはここ 1 か所。devlog-page.mjs 側でも絞ると、
 *    片方を直したときに「出したつもりが出ない」が起きる。
 *
 * プロンプトには生の事情が混ざる。学校名や、そのときの教室の様子。
 * 書いた本人には見えなくなっているので、公開の判断は必ず人が通す。
 * スキル（standards/skills/devlog-article/）は published: false で納品する。
 *
 * ── 出してはいけないものは、ここでも止める ──────────
 *
 * スキルの lint-devlog.mjs が書くときに見ているが、それは書き手の手元の話。
 * 手で書いた記事や、lint を通さずに置いた記事が来ることがある。
 * **公開する直前にもう一度見る。** 落とし漏れは目で気づけない。
 *
 * ⚠️ 止めるのは、その 1 本だけ。ほかの記録も、あとに続く記事もマニュアルも、
 *    ふつうに公開する（わけは tools/lib/held.mjs）。
 */

import { mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { renderArticle } from './lib/article-md.mjs';
import { withAnchors } from './lib/article-toc.mjs';
import { DEVLOG_BASE, devlogApp, devlogIndex, devlogPost } from './lib/devlog-page.mjs';
import { readLedger } from './lib/doc-pages.mjs';
import { ghApi, ghListMarkdown, ghReadDoc, repoVisible } from './lib/gh.mjs';
import { HELD_EXIT, heldList, whyOutside } from './lib/held.mjs';
import { stripRuby } from './lib/plain-text.mjs';

const AGENT = 'giga-school-build-devlog';
const DEVLOG_DIR = 'docs/devlog';

/**
 * このサイト自体の記録の置き場。
 *
 * 開発の半分は giga-school.com そのものへの変更で、それは data/apps.json に
 * 載らない（アプリではないので、カードにも一覧にも出ない）。
 * かといって適当なアプリの slug を借りると、そのアプリの「つくり方」に
 * 関係のない記録が混ざる。**専用の枠をここに 1 つだけ置く。**
 *
 * ⚠️ data/apps.json には足さない。足すとカード・分類・フィルタリングの
 *    一覧すべてに出てしまう。ここは開発記録の中だけの名前。
 */
const SITE_APP = { slug: 'site', name: 'giga-school.com', repo: 'GIGAyama.github.io', isSite: true };
const ROOT = new URL('..', import.meta.url);
const OUT = new URL('data/devlog.json', ROOT);

/** ⚠️ 公開ページに出してはいけないもの。lint と同じ形を見る */
const LEAKS = [
  [/claude\.ai\/code\/session_|\bsession_[0-9A-Za-z]{6,}/, 'セッションのリンク'],
  [/[^\s、。「」]{2,10}(小学校|中学校)/, '学校名らしきもの'],
  [/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i, 'メールアドレス'],
];

/** front matter を読む。無ければ null */
function frontMatter(md) {
  const lines = String(md ?? '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return null;
  const data = {};
  for (const l of lines.slice(1, end)) {
    const m = /^([a-zA-Z_]+)\s*:\s*(.*)$/.exec(l.trim());
    if (m) data[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return { data, body: lines.slice(end + 1).join('\n') };
}

/** 一覧に出す 1〜2 文。最初の段落から取る */
function summaryOf(body) {
  const para = body.split(/\n\s*\n/).find((p) => p.trim() && !/^#/.test(p.trim()) && !/^```/.test(p.trim()));
  if (!para) return '';
  /* ⚠️ 空白をまとめて消さない。「31 本」が「31本」になる。
     このサイトは日本語と数字・英字のあいだに空白を入れる書き方でそろえてある。
     改行だけを畳みたいので、日本語どうしに挟まれた空白だけを取る。 */
  /* ⚠️ ふりがなを外してから切る。開発記録はふりがなの話を書くことがあり
     （この一件の記録がまさにそう）、外さないと素の 20 字が 90 字を超えて、
     切れ目がタグの途中に落ちる（`<ruby>計算<rt>けい…` の形で止まる）。 */
  const t = stripRuby(para).replace(/\s+/g, ' ')
    .replace(/([^\x00-\x7F]) (?=[^\x00-\x7F])/g, '$1')
    .replace(/`/g, '')
    .trim();
  return t.length > 90 ? `${t.slice(0, 88)}…` : t;
}

/** 記録として読む名前か。README.md は置き場の説明なので外す */
const isRecord = (name) => name.endsWith('.md') && name !== 'README.md';

/** PR の差分の規模。取れなければ null（無くても記事は出せる） */
async function prStat(repo, pr) {
  try {
    const res = await ghApi(`${repo}/pulls/${pr}`, AGENT);
    if (!res.ok) return null;
    const j = await res.json();
    return { additions: j.additions ?? 0, deletions: j.deletions ?? 0, files: j.changed_files ?? 0 };
  } catch {
    return null;
  }
}

/** その置き場の中のディレクトリ名。置き場が無ければ空 */
const dirsIn = async (url) => (await readdir(url, { withFileTypes: true }).catch(() => []))
  .filter((d) => d.isDirectory()).map((d) => d.name);

async function main() {
  const local = process.argv.includes('--local');
  const apps = (await readLedger('data/apps.json')).items.filter((a) => a.slug && a.hidden !== true);
  const bySlug = new Map(apps.map((a) => [a.slug, a]));
  bySlug.set(SITE_APP.slug, SITE_APP);

  /* 紹介記事があるかどうか。記事ページへのリンクを出すかの判断に使う */
  const withArticle = new Set(((await readLedger('data/articles.json')).items ?? []).map((x) => x.slug));

  /* 公開ずみの記録。取れなかったもの・出せなくなったものは、この行とページを残す */
  const before = local ? [] : ((await readLedger('data/devlog.json')).items ?? []);
  const keyOf = (row) => `${row.slug}/${row.name}`;
  const held = heldList('開発記録', before, keyOf);
  const holdFile = (repo, file, why) => {
    const row = before.find((x) => x.repo === repo && `${x.name}.md` === file);
    held.add(row ? keyOf(row) : `${repo}/${file}`, row?.title ?? file, why);
  };
  const holdRepo = ({ repo, name }, why) => {
    const rows = before.filter((x) => x.repo === repo);
    for (const row of rows) held.add(keyOf(row), row.title, why);
    if (!rows.length) held.add(repo, name, why);
  };

  const sources = [];
  if (local) {
    /* 手元で試すとき。GitHub を見に行かず、このリポジトリの docs/devlog/ だけ読む */
    const names = await readdir(new URL(`${DEVLOG_DIR}/`, ROOT)).catch(() => []);
    for (const n of names.filter(isRecord)) {
      sources.push({ repo: '(local)', file: n, md: await readFile(new URL(`${DEVLOG_DIR}/${n}`, ROOT), 'utf8') });
    }
  } else {
    /* このサイト自身の docs/devlog/ も見る。開発の半分はここへの変更なので、
       アプリのリポジトリだけ見ていると記録の置き場が無くなる */
    for (const app of [...apps, SITE_APP]) {
      const { repo } = app;
      try {
        const names = (await ghListMarkdown(repo, DEVLOG_DIR, AGENT)).filter(isRecord);
        /* きのうまで在ったなら、消す前に確かめる。リポジトリごと見えないのは
           「取り下げた」ではない */
        if (!names.length && before.some((x) => x.repo === repo) && !(await repoVisible(repo, AGENT))) {
          throw new Error('リポジトリごと見えません（非公開にした・名前を変えた・消した？）');
        }
        for (const file of names) {
          try {
            const { markdown } = await ghReadDoc(repo, `${DEVLOG_DIR}/${file}`, AGENT);
            sources.push({ repo, file, md: markdown });
          } catch (e) {
            holdFile(repo, file, e.message);
          }
        }
      } catch (e) {
        holdRepo(app, e.message);
      }
    }
  }

  const entries = [];
  let drafts = 0;
  for (const { repo, file, md } of sources) {
    const fm = frontMatter(md);
    if (!fm) { console.warn(`  front matter が無い ${repo}/${file}`); drafts++; continue; }
    const { data, body } = fm;
    if (String(data.published).toLowerCase() !== 'true') { drafts++; continue; }

    /* ここから先は、書いた人が「公開する」と決めたもの。出せないなら、黙って飛ばさない */
    const blank = ['app', 'title', 'date'].filter((key) => !data[key]);
    const app = bySlug.get(data.app);
    /* 題も見る。ページの見出しと一覧にそのまま出る */
    const leak = LEAKS.find(([re]) => re.test(`${data.title}\n${body}`));
    const article = renderArticle(body, { imageUrl: (t) => t });
    const why = (blank.length && `${blank.join('・')} が書いてありません`)
      || (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) && 'date が YYYY-MM-DD の形ではありません')
      || (!app && `${data.app} というアプリは data/apps.json にありません`)
      /* ⚠️ 何が当たったかまでは言わない。この行は公開の Issue に載る */
      || (leak && `公開できないもの（${leak[1]}）が入っています`)
      || whyOutside(article.html);
    if (why) { holdFile(repo, file, why); continue; }

    const { html, headings } = withAnchors(article.html);
    const row = {
      repo: repo === '(local)' ? app.repo : repo,
      slug: data.app,
      appName: app.name,
      name: file.replace(/\.md$/, ''),
      title: data.title,
      date: data.date,
      pr: data.pr ? Number(data.pr) : null,
      summary: summaryOf(body),
      hasArticle: withArticle.has(data.app),
      isSite: app.isSite === true,
      stat: null,
    };
    /* PR の差分の規模を添える。書いてあるものだけ。取れなければ前の値を残す */
    if (!local && row.pr) row.stat = (await prStat(row.repo, row.pr)) ?? held.rowOf(keyOf(row))?.stat ?? null;
    entries.push({ row, html, headings });
  }

  /* 公開される記録のぜんぶ。据え置いたものは、前の日の行のまま入る */
  const rows = held.carry(entries.map((e) => e.row)).sort((a, b) => b.date.localeCompare(a.date));
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.slug)) {
      groups.set(row.slug, {
        slug: row.slug, appName: row.appName, hasArticle: row.hasArticle, isSite: row.isSite, entries: [],
      });
    }
    groups.get(row.slug).entries.push(row);
  }
  const byApp = [...groups.values()].sort((a, b) => a.appName.localeCompare(b.appName, 'ja'));

  /* ⚠️ 0 本でも /devlog/ は書く。全ページのフッターがここへ張ってあるので、
     ディレクトリごと消すと、サイト中のフッターから 404 に飛ぶことになる。 */
  const dir = new URL(`${DEVLOG_BASE}/`, ROOT);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('index.html', dir), devlogIndex({ entries: rows, byApp }));
  for (const g of byApp) {
    await mkdir(new URL(`${g.slug}/`, dir), { recursive: true });
    await writeFile(new URL(`${g.slug}/index.html`, dir), devlogApp(g));
  }
  for (const { row, html, headings } of entries) {
    /* 前後の記録。古い順にたどれるようにする */
    const asc = [...groups.get(row.slug).entries].sort((a, b) => a.date.localeCompare(b.date));
    const i = asc.indexOf(row);
    await mkdir(new URL(`${keyOf(row)}/`, dir), { recursive: true });
    await writeFile(new URL(`${keyOf(row)}/index.html`, dir),
      devlogPost({ entry: row, html, headings, prev: asc[i - 1], next: asc[i + 1] }));
  }

  /* 取り下げた記録のページを消す。据え置いたものは rows に入っているので残る */
  const live = new Set(rows.map(keyOf));
  for (const slug of await dirsIn(dir)) {
    if (!groups.has(slug)) { await rm(new URL(`${slug}/`, dir), { recursive: true }); continue; }
    for (const name of await dirsIn(new URL(`${slug}/`, dir))) {
      if (!live.has(`${slug}/${name}`)) await rm(new URL(`${slug}/${name}/`, dir), { recursive: true });
    }
  }

  /* 索引。sitemap と検査がこれを読む。
     ⚠️ ここに「今日」を書かない。data/devlog.json は朝の流れの PATHS に入って
        いるので、実行日を入れると**記事が 1 本も増えていない朝でも必ず差分が出る**。
        そうなると sync-updates.yml の「変更なし。コミットしない。」が永久に
        発火せず、毎朝の commit が止まらない。載っている記事のいちばん新しい日付にする。 */
  await writeFile(OUT, `${JSON.stringify({
    _comment: 'tools/build-devlog.mjs が書き出す。手で直さない。'
      + ' generatedAt は載っている記録のいちばん新しい日付（実行日ではない）。',
    generatedAt: rows[0]?.date ?? '',
    items: rows,
  }, null, 1)}\n`);

  console.log(`開発記録：公開 ${rows.length} 本 / アプリ ${byApp.length} 本（下書き ${drafts} 本）`);
  for (const line of held.lines()) console.log(line);
  if (held.size) process.exitCode = HELD_EXIT;
}

/* ⚠️ 取りこんだだけで走らせない。書き出しも削除もする道具なので */
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
