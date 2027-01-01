/**
 * アプリのリポジトリに置いた文書を、ページにできる形まで持ってくるところ。
 * 紹介記事（tools/build-articles.mjs）と使い方マニュアル（tools/build-manuals.mjs）が使う。
 *
 * 順番は「全部取ってくる → 足りない写真の控えを作る → ページの材料にする」。
 * 写真を足した文書も、その回のうちに控えを指すページになる。
 *
 * ⚠️ 2 つの道具に分けて書かない。分けると、片方だけ直したときに「記事は出るのに
 *    マニュアルだけ止まる朝」が生まれる（tools/lib/gh.mjs を 1 本に寄せたのと同じ理由）。
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { renderArticle } from './article-md.mjs';
import { pickImageUrl } from './article-images.mjs';
import { imageResolvers, repoVisible, servesFromDocs, servesPictures, RAW } from './gh.mjs';
import { HELD_EXIT, heldList, whyOutside } from './held.mjs';
import { makeCopies } from './make-pictures.mjs';

const ROOT = new URL('../../', import.meta.url);

/**
 * JSON の台帳を読む。まだ無ければ空（初めての回）。
 *
 * ⚠️ 空にするのは「無い」ときだけ。中身が壊れているのに空として進むと、
 *    据え置くはずの行を「前は 1 本も無かった」と読んで落とす。
 */
export async function readLedger(rel) {
  try {
    return JSON.parse(await readFile(new URL(rel, ROOT), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

/**
 * 見に行くアプリを決める。--repo で 1 本に絞れる。
 *
 * ⚠️ indexOf は見つからないと -1 を返す。そのまま +1 すると argv[0]（node 自身の道）を
 *    リポジトリの名前として読み、どのアプリにも当たらないので「0 本」になる。
 *    静かに何もしない道具になる。実際そうなっていた。
 *
 * @param {object[]} items data/apps.json の items
 * @param {string[]} argv
 */
export function pickApps(items, argv) {
  const at = argv.indexOf('--repo');
  const only = at === -1 ? '' : (argv[at + 1] ?? '');
  const apps = items.filter((a) => a.hidden !== true && a.slug && a.publishedAt && a.updatedAt
    && (at === -1 || a.repo === only || a.slug === only));
  if (at !== -1 && !apps.length) throw new Error(`--repo ${only} は data/apps.json にありません`);
  return { apps, only: at !== -1, dry: argv.includes('--dry-run') };
}

/**
 * 1 本も組めなかったときの終わりかた。**何も書かず、何も消さない。**
 *
 * ⚠️ ここは以前、組めた本数に関わらず後始末をしていた。GitHub が見えない朝
 *    （API の不調、トークンの失効）には全部が「記事なし」になるので、
 *    **32 本の紹介ページを削除して、その削除をそのままコミットしていた。**
 *    実際、手元で GitHub API に届かない状態で 1 回走らせただけで、
 *    32 本が消えた（2026-08-29）。朝の流れは push まで自動なので、
 *    本番でこれが起きると、誰も見ていない時間に全部消える。
 */
export function endUntouched({ label, held, before, only }) {
  for (const line of held.lines()) console.log(line);
  const vanished = !held.size && before.length > 0 && !only;
  if (vanished) {
    console.log(`❌ ${label}が 1 本も見つかりません（前は ${before.length} 本）。いまあるページを残しました`);
  }
  console.log(`\n${label} 0 本。いまあるページには触っていません`);
  if (held.size || vanished) process.exitCode = HELD_EXIT;
}

/** ふだんの終わりかた。据え置いたものがあれば、名前と理由を言って HELD_EXIT で終わる */
export function endWithReport({ label, built, missing, held, behind, dry }) {
  console.log(`\n${label} ${built.length} 本 / 置いていないアプリ ${missing} 本 / 据え置き ${held.size} 本`
    + (dry ? '（--dry-run のため書いていない）' : ''));
  for (const line of held.lines()) console.log(line);
  if (held.size || behind) process.exitCode = HELD_EXIT;
}

/**
 * @param {object} o
 * @param {'article'|'manual'} o.kind  控えの置き場（assets/<kind>/）と台帳（data/<kind>-images.json）
 * @param {string} o.label             人に見せる呼び名（「紹介記事」）
 * @param {string} o.builder           台帳に書く、書き手の名前
 * @param {object[]} o.apps            見に行くアプリ
 * @param {object[]} o.before          前の台帳の行
 * @param {(repo: string) => Promise<{path: string, markdown: string}|null>} o.find
 *        置いていなければ null。取れなければ例外
 * @param {(doc: object) => string} o.lacking 公開するには足りないところ。足りていれば空文字
 * @param {string} o.agent
 * @param {string} o.generatedAt
 * @param {boolean} o.only             1 本だけ組んでいるか（--repo）
 * @param {boolean} o.dry
 * @returns {Promise<{docs: {app, path, doc, imageHost}[], held: object, missing: number, behind: boolean}>}
 *          behind … 撮り直された写真を取れず、前の控えのまま出すものがある
 */
export async function gatherDocs({
  kind, label, builder, apps, before, find, lacking, agent, generatedAt, only, dry,
}) {
  const needsFile = `data/${kind}-images.json`;
  const beforeNeeds = (await readLedger(needsFile)).apps ?? {};
  const held = heldList(label, before);
  const found = [];
  const needs = {};            // 控えが要る文書と、その元の URL（build-article-images.py が読む）
  let missing = 0;

  /* ---------- 取ってくる ----------
     ⚠️ 1 本ぶんを丸ごと try で包む。取り方だけを包んでいたころは、そのあとの
        1 回の通信エラーや、書き方の変わった文書 1 本で、道具ごと落ちていた。 */
  for (const app of apps) {
    try {
      const got = await find(app.repo);
      if (!got) {
        /* きのうまで在ったなら、消す前に確かめる。リポジトリごと見えないのは
           「取り下げた」ではない。 */
        if (held.rowOf(app.slug) && !(await repoVisible(app.repo, agent))) {
          throw new Error('リポジトリごと見えません（非公開にした・名前を変えた・消した？）');
        }
        missing++;
        continue;
      }

      /* 画像は文書と同じ置き場の images/ を相対で指している。配信元が docs/ なら
         note/ から、リポジトリ全体なら docs/note/ から見える。
           onSubdomain  アプリ自身のサイト。読み手にとってはこれが本筋
           onMirror     WebP にして自分のドメインへ移した控え。学校が GitHub を
                        塞いでいても画面写真が出る
           onRaw        控えの元。**公開するページには出さない** */
      const docsIsRoot = await servesFromDocs(app.repo, agent);
      const urls = imageResolvers({
        repo: app.repo, slug: app.slug, docsIsRoot,
        dir: got.path.replace(/\/[^/]*$/, ''), mirrorDir: `/assets/${kind}`,
      });

      const targets = [];      // 出てきた順に、文書の中での指し先
      const draft = renderArticle(got.markdown,
        { imageUrl: (target) => { targets.push(target); return urls.onSubdomain(target); } });
      const short = lacking(draft);
      if (short) throw new Error(short);

      /* 1 枚たたいて、アプリのサイトから読めるかを確かめる。推測では決めない */
      const first = draft.images[0]?.src;
      const copied = Boolean(first) && !(await servesPictures(first, held.rowOf(app.slug)?.imageHost));
      if (copied) {
        needs[app.slug] = {
          repo: app.repo, images: targets.map(urls.onRaw).filter((url) => url.startsWith(RAW)),
        };
      }
      found.push({ app, got, urls, copied });
    } catch (e) {
      held.add(app.slug, app.name, e.message);
    }
  }

  /* ---------- 控えが要るものの一覧を書いて、足りない分を作る ----------
     ページから raw の URL を拾う作りだと、いちど控えに載った文書は raw が 1 つも
     出なくなり、足した画像も撮り直した画像も対象から外れる。だから台帳で渡す。 */
  let behind = false;
  if (!dry) {
    const kept = Object.entries(beforeNeeds).filter(([slug]) => only || held.has(slug));
    await writeFile(new URL(needsFile, ROOT), `${JSON.stringify({
      _comment: `${builder} が書き出す。手で書き足さない。`
        + ` サブドメインから画像が読めない${label}と、その元の URL。`,
      generatedAt,
      apps: Object.fromEntries(Object.entries({ ...Object.fromEntries(kept), ...needs })
        .sort(([a], [b]) => a.localeCompare(b))),
    }, null, 1)}\n`);
    behind = !makeCopies(kind, Object.keys(needs));
  }

  /* ---------- ページの材料にする ----------
     外を指したままのものは、ここで据え置く。書き出すと最後の検査（Zero-CDN）が
     必ず落ち、関係のないアプリの更新まで道連れになる。 */
  const docs = [];
  for (const { app, got, urls, copied } of found) {
    const inMirror = copied
      ? new Set(await readdir(new URL(`assets/${kind}/${app.slug}/`, ROOT)).catch(() => []))
      : null;
    const doc = renderArticle(got.markdown,
      { imageUrl: copied ? pickImageUrl({ inMirror, ...urls }) : urls.onSubdomain });
    const outside = whyOutside(doc.html);
    if (outside) {
      held.add(app.slug, app.name, outside);
      continue;
    }
    docs.push({ app, path: got.path, doc, imageHost: copied ? 'mirror' : 'subdomain' });
  }
  return { docs, held, missing, behind };
}
