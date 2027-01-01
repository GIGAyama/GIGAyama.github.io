/**
 * GitHub から、各アプリのリポジトリの中身を取ってくるところ。
 *
 * ── なぜ 1 本に寄せたのか ────────────────────────
 *
 * まったく同じ「トークンで断られたら匿名でもう一度」の処理が
 * tools/build-articles.mjs と tools/build-devlog.mjs に 2 つあった。
 * マニュアルを足すと 3 つ目になる。
 *
 * 3 つに分かれていると、片方だけ直したときに「記事は取れるのに
 * マニュアルだけ取れない朝」が生まれる。しかも組み立ては
 * 「置いていないアプリ」と区別がつかないので、黙って飛ばす。
 * **誰も気づけない形で 1 本だけ落ちる。**
 *
 * ── 匿名で試し直す理由 ──────────────────────────
 *
 * 手元のトークンが他のリポジトリを読めないことがある。艦隊はどれも公開
 * リポジトリなので、認証を外せば読める。断られたときだけ 1 回やり直す。
 *
 * ── 「置いていない」と「取れなかった」を、必ず分けて返す ──────
 *
 * ⚠️ この 2 つを同じ値で返すと、呼ぶ側は「無くなった」と読んで、公開ずみの
 *    ページを消す。2026-08-29 に 32 本が消えたのも、2026-12-31 に手元で見た
 *    「403 なのに記事なし 1 本」も、この形だった。
 *    404 だけが「置いていない」。それ以外は例外か failed で返すこと。
 */

import { jstDate } from './dates.mjs';

export const OWNER = 'GIGAyama';
const RAW = 'https://raw.githubusercontent.com/';

/**
 * 答えなかったときの、待ちかたとあきらめかた。
 *
 * 毎朝 400 回ほど聞くので、1 回の揺れで 1 本が落ちないよう少し待ってやり直す。
 * 反対に、相手がまるごと落ちている朝に 400 回ぶん待つと、時間切れでジョブごと
 * 止まり、ほかの更新まで捨てることになる。続けて答えない相手には、もう聞かない。
 * （値を書き替えてよいのはテストだけ）
 */
export const NET = {
  tries: 3,
  waitMs: [1000, 4000],
  timeoutMs: 15000,
  giveUpAfter: 3,
};

/** 相手ごとの「続けて答えなかった回数」。GitHub とアプリのサイトは、別々に落ちる */
const misses = new Map();
const peerOf = (url) => {
  const host = new URL(url).hostname;
  if (host === 'api.github.com') return 'GitHub';
  return host.endsWith('.giga-school.com') ? 'アプリのサイト' : host;
};
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** 少し待てば通るかもしれない断られかたか。403（枠切れ・権限）は待っても変わらない */
const worthRetry = (status) => status >= 500 || status === 429;

/**
 * 取りに行く。混みあっていれば少し待ってやり直す。
 *
 * つながらないのも、5xx のまま変わらないのも、ひとつの「答えませんでした」にして投げる。
 * 文をそろえてあるのは、まるごと落ちている朝に、同じわけを 1 行にまとめて言うため
 * （tools/lib/held.mjs の lines）。
 *
 * @returns {Promise<Response>}
 * @throws 答えないとき。続けて答えない相手には、もう聞かずに同じ文を投げる
 */
async function netFetch(url, init = {}) {
  const peer = peerOf(url);
  const was = misses.get(peer);
  if (was?.times >= NET.giveUpAfter) throw new Error(was.why);

  let code = '';
  for (let i = 0; i < NET.tries; i++) {
    if (i > 0) await sleep(NET.waitMs[Math.min(i, NET.waitMs.length) - 1]);
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(NET.timeoutMs) });
      if (!worthRetry(res.status)) { misses.delete(peer); return res; }
      code = `HTTP ${res.status}`;
    } catch (e) {
      code = e.cause?.code ?? e.name;
    }
  }
  const why = `${peer} が答えませんでした（${code}）`;
  misses.set(peer, { times: (was?.times ?? 0) + 1, why });
  throw new Error(why);
}

const headers = (agent) => {
  const token = process.env.GITHUB_TOKEN;
  return {
    accept: 'application/vnd.github+json',
    'user-agent': agent,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
};

/**
 * GitHub API を叩く。断られたら、認証なしでもう一度だけ試す。
 *
 * ⚠️ 認証なしの答えは、**はっきりしたもの（2xx か 404）だけ**を使う。
 *    認証なしは 1 時間 60 回までで、GitHub の機械ではその枠を知らない人と
 *    分けあっている。枠切れの 403 をそのまま返すと、トークンで聞いた
 *    「置いていない」（404）が「取れなかった」に化ける。
 *
 * @param {string} path `<repo>/contents/docs/note` のような、owner から下
 * @param {string} agent user-agent。どの道具が叩いたか分かるようにする
 * @returns {Promise<Response>}
 */
export async function ghApi(path, agent = 'giga-school-build') {
  const url = `https://api.github.com/repos/${OWNER}/${path}`;
  const h = headers(agent);
  const res = await netFetch(url, { headers: h });
  if (!h.authorization || ![401, 403, 404].includes(res.status)) return res;

  const { authorization, ...anon } = h;
  const again = await netFetch(url, { headers: anon }).catch(() => null);
  return again && (again.ok || again.status === 404) ? again : res;
}

/**
 * リポジトリの中のファイル 1 本を取ってくる。「置いていない」と「取れなかった」を分ける。
 *
 * ⚠️ **この 2 つを混ぜてはいけない。** ghText は両方を空文字で返すので、
 *    42 本ぶんをまとめて集める側から見ると、GitHub が見えない朝と
 *    「まだ誰も書いていない朝」の区別がつかない。区別できないまま台帳を
 *    書き替えると、**見えなかっただけの朝に全部を消してコミットする**。
 *    2026-08-29 に紹介ページ 32 本が消えたのと同じ型
 *    （tools/lib/doc-pages.mjs の endUntouched を見ること）。
 *
 * @param {string} repo
 * @param {string} path リポジトリの中での道（`docs/CHANGELOG.md` など）
 * @param {string} [agent]
 * @returns {Promise<{text: string, missing: boolean, failed: boolean}>}
 */
export async function ghDoc(repo, path, agent) {
  try {
    const res = await ghApi(`${repo}/contents/${path}`, agent);
    /* ghApi は 401/403/404 のとき匿名でもう一度試す。それでも 404 なら、
       本当に置いていない（どれも公開リポジトリなので隠れて見えないことはない）。 */
    if (res.status === 404) return { text: '', missing: true, failed: false };
    if (!res.ok) return { text: '', missing: false, failed: true };
    const json = await res.json();
    if (json.encoding !== 'base64') return { text: '', missing: false, failed: true };
    return {
      text: Buffer.from(json.content, 'base64').toString('utf8'),
      missing: false,
      failed: false,
    };
  } catch (e) {
    return { text: '', missing: false, failed: true };
  }
}

/**
 * リポジトリの中のファイル 1 本を、文字として取ってくる。無ければ空文字。
 *
 * 「置いていない」のか「取れなかった」のかを見分けたいときは ghDoc を使う。
 *
 * @param {string} repo
 * @param {string} path リポジトリの中での道（`docs/CHANGELOG.md` など）
 * @param {string} [agent]
 * @returns {Promise<string>}
 */
export async function ghText(repo, path, agent) {
  return (await ghDoc(repo, path, agent)).text;
}

/**
 * そのファイルが最後に変わった日（日本時間）。取れなければ空文字。
 *
 * ⚠️ アプリの最終 push（app.updatedAt）で代えない。コードを 1 行直しただけの
 *    朝に、マニュアルまで「今日現在の画面です」になる。紙に刷って配るものなので、
 *    そこは嘘をつかない。
 *
 * ⚠️ この「代えない」は、マニュアルだけの話ではなかった。紹介記事のほうは
 *    app.updatedAt をそのまま使っていたので、2026-08-30 の時点で
 *    **sitemap の 90 URL 中 88 が同じ日付**になっていた。正本配布
 *    （.github/workflows/auto-distribute.yml）が 42 本のリポジトリへ毎日
 *    push するため、全部の push 日が同じ日に揃うのが原因。
 *    Google は lastmod が実態と合わないと**まるごと無視する**ので、
 *    本当に更新した 1 本も区別されなくなっていた。
 *
 * @param {string} repo
 * @param {string} path リポジトリの中での道（`docs/note/xxx.md` など）
 * @param {string} [agent]
 * @returns {Promise<string>} YYYY-MM-DD。取れなければ空文字
 */
export async function ghFileChangedAt(repo, path, agent) {
  try {
    const res = await ghApi(
      `${repo}/commits?path=${encodeURIComponent(path)}&per_page=1`, agent);
    if (!res.ok) return '';
    const list = await res.json();
    const when = Array.isArray(list) ? list[0]?.commit?.committer?.date : null;
    return jstDate(when);
  } catch (e) {
    return '';
  }
}

/**
 * 正本配布を除いた、そのリポジトリの最後の更新日（日本時間）。分からなければ空文字。
 *
 * アプリ本体（<slug>.giga-school.com）の更新日には、リポジトリの push 日
 * （pushed_at）を使っていた。ところが正本配布は 42 本すべてへ同じ日に push するので、
 * **41 本ぜんぶが同じ updatedAt** になっていた。
 *
 * 配布のコミットは題で見分けられる（tools/lib/distribute-pr.mjs の BRANCH_NAME と PR_TITLE）。
 * 配布が書き替えるのは、道具（`.claude/` `.agents/` `tools/build-sw.mjs`）と、
 * 艦隊共通の写し（`web/giga-app-links.js`・`records-export.*`）と、それに合わせて
 * 刻み直す sw.js の版（2026-09-02 から）。公開されるファイルにも触れるが、どれも
 * 42 本に同じものが同じ日に入る**艦隊ぜんたいの手入れ**で、そのアプリを直した日では
 * ない。ここで欲しいのは後者なので、除いても取りこぼしは出ない。
 *
 * ⚠️ 落とすのはこの 2 つだけに絞る。`chore(sw)` や `chore(gate)` まで落とすと、
 *    Service Worker の版を刻み直した日＝**実際に配信物が変わった日**を見落とす。
 *    迷ったら残す側に倒す。
 *
 * ⚠️ 30 件ぜんぶが配布のコミットだったときは、嘘の日付を作らず空文字を返す。
 *    sitemap 側は空なら `<lastmod>` を出さない（省略は仕様どおり）。
 *
 * ⚠️ 取れなかったときは空文字ではなく **null**。空文字で返していたので、GitHub が
 *    1 回答えなかっただけの朝に、そのアプリの日付が台帳から消えていた。
 *    null なら、呼ぶ側は前の値を残す。
 *
 * @param {string} repo
 * @param {string} [agent]
 * @returns {Promise<string|null>} YYYY-MM-DD。分からなければ空文字。取れなければ null
 */
export async function ghContentChangedAt(repo, agent) {
  try {
    const res = await ghApi(`${repo}/commits?per_page=30`, agent);
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    const hit = list.find((c) => !isDistributionCommit(c?.commit?.message || ''));
    return jstDate(hit?.commit?.committer?.date);
  } catch (e) {
    return null;
  }
}

/**
 * 正本配布が作ったコミットか。
 *
 * 題は tools/lib/distribute-pr.mjs が定数で持っている（PR_TITLE / BRANCH_NAME）。
 * squash でマージしても題は残り、merge commit のほうは枝の名前が入る。
 */
export function isDistributionCommit(message) {
  const first = String(message).split('\n')[0];
  return first.startsWith('chore(standards): Sync with latest standards')
    || /^Merge pull request #\d+ from [\w.-]+\/chore\/sync-standards$/.test(first);
}

/**
 * その置き場にある Markdown の名前をぜんぶ。置き場ごと無ければ空の配列。
 *
 * ⚠️ **取れなかったときは例外を投げる。** ここは 2026-12-31 まで、403 でも 5xx でも
 *    「置いていない」と同じ値を返していた。組み立ては「記事が無くなった」と読むので、
 *    GitHub が 1 本ぶんだけ答えなかった朝に、そのアプリのページを消して公開する形だった。
 *
 * @param {string} repo
 * @param {string} dir `docs/note` や `docs/manual`
 * @param {string} [agent]
 * @returns {Promise<string[]>}
 */
export async function ghListMarkdown(repo, dir, agent) {
  const res = await ghApi(`${repo}/contents/${dir}`, agent);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`${dir} を見に行けませんでした（HTTP ${res.status}）`);
  const entries = await res.json();
  if (!Array.isArray(entries)) return [];
  return entries.filter((e) => e.type === 'file' && e.name.endsWith('.md')).map((e) => e.name);
}

/**
 * 在ると分かっている文書 1 本を取ってくる。取れなければ例外。
 *
 * 一覧には在ったのに 404 なのは食い違いなので、これも「無くなった」とは読まない。
 *
 * @returns {Promise<{path: string, markdown: string}>}
 */
export async function ghReadDoc(repo, path, agent) {
  const doc = await ghDoc(repo, path, agent);
  if (doc.failed || doc.missing) throw new Error(`${path} を取れませんでした`);
  return { path, markdown: doc.text };
}

/**
 * 置き場の中から Markdown を 1 本拾う。置いていなければ null。取れなければ例外。
 *
 * @param {string} repo
 * @param {string} dir `docs/note` や `docs/manual`
 * @param {(name: string) => boolean} pick 名前で選ぶ
 * @param {string} [agent]
 * @returns {Promise<{path: string, markdown: string} | null>}
 */
export async function ghFindDoc(repo, dir, pick, agent) {
  const name = (await ghListMarkdown(repo, dir, agent)).find(pick);
  return name ? ghReadDoc(repo, `${dir}/${name}`, agent) : null;
}

/**
 * そのリポジトリ自体が見えるか。
 *
 * 前の日まで在った記事が 404 になったとき、ページを消す前に確かめる。リポジトリごと
 * 見えないなら、取り下げたのではなく、非公開にした・名前を変えた・GitHub の不調のどれか。
 */
export async function repoVisible(repo, agent) {
  try {
    return (await ghApi(repo, agent)).ok;
  } catch (e) {
    return false;
  }
}

/**
 * そのリポジトリの Pages が docs/ を配っているか。画像の URL の形が変わる。
 *
 * ⚠️ 確かめられなかったときは例外を投げる。false を返すと、docs/ を配っている
 *    アプリの画像の URL を違う形で組み、全部が「届かない」と読まれる。
 */
export async function servesFromDocs(repo, agent) {
  const res = await ghApi(`${repo}/contents/docs/CNAME`, agent);
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw new Error(`docs/CNAME を見に行けませんでした（HTTP ${res.status}）`);
}

/**
 * その URL が実際に返ってくるか。画像 1 枚で配信の形を見分ける。
 *
 * ⚠️ 答えは 3 つある。「無い」（404）と「確かめられなかった」（つながらない・5xx）を
 *    まとめて「届かない」にすると、アプリのサイトが 1 分だけ落ちていた朝に、
 *    画面写真の読み先が丸ごと切り替わる。
 *
 * @returns {Promise<'yes'|'no'|'unknown'>}
 */
export async function probe(url) {
  try {
    const res = await netFetch(url, { method: 'HEAD', redirect: 'follow' });
    if (res.ok) return 'yes';
    return res.status === 404 || res.status === 410 ? 'no' : 'unknown';
  } catch (e) {
    return 'unknown';
  }
}

/** その URL が返ってくると確かめられたか。確かめられなければ「届かない」側に倒す */
export async function reachable(url) {
  return (await probe(url)) === 'yes';
}

/**
 * 画面写真を、アプリ自身のサイトから読めるか。
 *
 * ⚠️ **1 回の「届かない」で読み先を変えない。** 2026-10-03 の朝は、いつもは読める 3 本
 *    （KAKE_Master・Typa・Gobblet）のサイトが一瞬だけ答えず、104 枚の読み先が GitHub に
 *    切り替わって、その日の更新が全部止まった。
 *
 *      きのうまで読めていたのに「無い」 … 少し待って、もう 1 回だけ聞く
 *      確かめられなかった               … きのうと同じにする
 *
 * @param {string} url 画像 1 枚の、アプリのサイトでの URL
 * @param {string} [before] 前の台帳の imageHost（'subdomain' など）。無ければ初めての公開
 * @returns {Promise<boolean>}
 */
export async function servesPictures(url, before) {
  let seen = await probe(url);
  if (seen === 'no' && before === 'subdomain') {
    await sleep(NET.waitMs.at(-1));
    seen = await probe(url);
  }
  if (seen === 'unknown') return before === 'subdomain';
  return seen === 'yes';
}

/**
 * 文書の中の相対パスを、URL に変える 3 通りを組む。
 *
 * 記事もマニュアルも、画像はアプリのリポジトリに置いたままにしてある。
 * ページに出すのは上の 2 つで、どちらを指すかは呼ぶ側（doc-pages.mjs）が決める。
 *
 * @param {object} o
 * @param {string} o.repo
 * @param {string} o.slug
 * @param {string} o.dir        文書のある置き場（`docs/note`）
 * @param {boolean} o.docsIsRoot Pages が docs/ を配っているか
 * @param {string} o.mirrorDir  自分のドメインの控えの置き場（`/assets/article`）
 * @returns {{onSubdomain: Function, onMirror: Function, onRaw: Function}}
 */
export function imageResolvers({ repo, slug, dir, docsIsRoot, mirrorDir }) {
  const resolve = (target) => `${dir}/${String(target).replace(/^\.\//, '')}`;
  const under = (prefix) => (target) =>
    /^[a-z][a-z0-9+.-]*:/i.test(target)          // すでに絶対 URL のものは触らない
      ? target
      : prefix(resolve(target));

  return {
    /* まずは自分のドメインで組む。読み手にとってはこちらが本筋 */
    onSubdomain: under((path) =>
      `https://${slug}.giga-school.com/${docsIsRoot ? path.replace(/^docs\//, '') : path}`),
    /* サブドメインから読めないときの置き場。WebP にして自分のドメインへ移してある。
       ここにあれば、学校が GitHub を塞いでいても画面写真が出る。 */
    onMirror: under((path) => {
      const name = path.replace(/^.*\//, '').replace(/\.[a-z0-9]+$/i, '.webp');
      return `${mirrorDir}/${slug}/${name}`;
    }),
    /* 控えの元。**公開するページには出さない**（出ていれば held.mjs が据え置く）。
       HEAD は既定のブランチを指す。 */
    onRaw: under((path) => `${RAW}${OWNER}/${repo}/HEAD/${path}`),
  };
}

export { RAW };
