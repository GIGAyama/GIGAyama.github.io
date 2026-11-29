#!/usr/bin/env node
/**
 * 艦隊ぜんぶの枝を見まわり、作業済みの枝を消す。
 *
 *   node tools/fleet-branches.mjs              何を消すかを出すだけ（GitHub に書かない）
 *   node tools/fleet-branches.mjs --delete     作業済みの枝を消す
 *   node tools/fleet-branches.mjs --repo Typa  1 本だけ
 *   node tools/fleet-branches.mjs --json       機械が読む形
 *
 * ── なぜ要るのか ──────────────────────────────────────
 *
 * 2026-11-29 に数えたら、艦隊の 44 本に枝が 721 本あり、そのうち 659 本は
 * 中身がもう既定の枝に入っている作業済みの枝だった（Claude のセッションの枝が 646 本、
 * Dependabot の枝が 10 本、fix/ が 3 本）。PR をマージしても枝は残るので、
 * 消す人がいなければ毎日増える。GitHub の画面で枝を選ぶたびに、作業中の枝が埋もれる。
 *
 * ⚠️ Claude のセッションからは消せない。セッションの git は作業用の枝にしか書けない
 *    （ほかの枝を消す push は 403 で断られる）。だからポータルの PAT で、夜に消す。
 *
 * ── 消す枝 ────────────────────────────────────────────
 *
 * 作業用の名前の枝（claude/… や fix/… のように / で区切った名前と、Claude のセッションの
 * ccr-…）のうち、次のどれか 1 つに当てはまるもの。
 *
 *   1. マージ済みの PR の枝で、枝の先頭がマージしたときの PR の先頭と同じもの
 *      （squash でマージした枝は、コミットが既定の枝に無くても中身は入っている。
 *       コミットそのものは PR に残る refs/pull/N/head から、いつでも取り出せる）
 *   2. Dependabot の枝で、閉じた PR の先頭と同じもの。Dependabot は自分で閉じた
 *      PR の枝は消すが、人が閉じた PR の枝は残す
 *   3. 既定の枝に無いコミットが 0 本で（中身がすべて入っている）、先頭のコミットが
 *      2 日以上前のもの。いま手を入れている枝を、push の合間に消さないため
 *
 * ── 消さない枝 ────────────────────────────────────────
 *
 *   既定の枝・gh-pages・Pages の配信元の枝・保護された枝・開いている PR の枝と、
 *   そのマージ先の枝（消すと、その PR が閉じる）。
 *   名前に / の無い枝（develop・staging のように、わざと残してある枝かもしれない。
 *   マージ済みの PR があっても、次の作業でまた使う枝はふつうこの形をしている）。
 *   既定の枝に無いコミットがある枝（PR が無いもの、マージされずに閉じた人の PR のもの）。
 *   最後のものは、まだ要る作業かどうかを機械では決められないので、人に知らせもしない。
 *   （2026-11-29 に、人が見るものが多すぎて回らないと運営者から言われている）
 *
 * ── 1 回に消す本数 ────────────────────────────────────
 *
 * GitHub には「書きこみは 1 時間に 500 回まで」という上限がある（同じ PAT で
 * PR のマージも書く）。上限に当たると、その PAT はしばらく何も書けなくなる。
 * だから 1 回に消すのは DELETE_BUDGET 本までにし、1 本ごとに少し待つ。
 * 残りは次の晩に回す（失敗ではないので、Issue にはしない）。
 *
 * ⚠️ 消した枝は、名前と先頭の SHA を標準出力に出す（実行の記録に残る）。
 *    戻すときは、その SHA から同じ名前の枝を作りなおせばよい。
 * ⚠️ この道具は配布先のコードを 1 行も動かさない（GitHub API だけを読む・書く）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fleetRepos } from './fleet-status.mjs';
import { todayJst } from './lib/dates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT = 'giga-fleet-branches';
const API = 'https://api.github.com';
export const DEPENDABOT = 'dependabot[bot]';
/** 中身がすべて入っている枝でも、先頭のコミットからこれだけたつまでは消さない */
export const GRACE_DAYS = 2;
/** 1 回に消す本数の上限。GitHub の書きこみの上限（1 時間に 500 回）より十分に下 */
export const DELETE_BUDGET = 300;
/** 1 本消すごとに待つ時間（書きこみの上限は 1 分にも 80 回まで、がある） */
export const PAUSE_MS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ── 純粋な関数（テストから直に呼ぶ）─────────────────────── */

/**
 * 作業用の名前の枝か。/ で区切った名前（claude/… fix/… dependabot/…）と、
 * Claude のセッションの枝（ccr-<8 桁の 16 進>-…）だけを作業用と見る。
 */
export function isWorkBranch(name) {
  return String(name).includes('/') || /^ccr-[0-9a-f]{8}-/.test(String(name));
}

/**
 * 1 本の枝を、消すか残すか決める。
 *
 * @param {{name: string, sha: string, protected?: boolean}} branch
 * @param {object} ctx
 * @param {string} ctx.defaultBranch
 * @param {string|null} ctx.pagesBranch Pages の配信元の枝（無い・読めないときは null）
 * @param {Array<{number: number, state: string, merged_at: string|null, head: {ref: string, sha: string}, user?: {login?: string}}>} ctx.pulls
 *        この枝を head とする PR（同じリポジトリから出たものだけ）
 * @param {Iterable<string>} [ctx.openBases] 開いている PR のマージ先の枝の名前
 * @param {{status?: string, ahead_by?: number}|null} ctx.compare 既定の枝と比べた結果（要るときだけ）
 * @param {string|null} ctx.tipDate 先頭のコミットの日時（ISO）
 * @param {Date} now
 * @returns {{action: 'delete'|'keep', reason: string, needsCompare?: boolean}}
 */
export function classifyBranch(branch, ctx, now) {
  const name = branch.name;
  if (name === ctx.defaultBranch) return { action: 'keep', reason: '既定の枝' };
  if (name === 'gh-pages') return { action: 'keep', reason: 'gh-pages（配信用の枝）' };
  if (ctx.pagesBranch && name === ctx.pagesBranch) return { action: 'keep', reason: 'Pages の配信元' };
  if (branch.protected) return { action: 'keep', reason: '保護されている' };
  if (new Set(ctx.openBases ?? []).has(name)) return { action: 'keep', reason: '開いている PR のマージ先' };

  const pulls = Array.isArray(ctx.pulls) ? ctx.pulls : [];
  if (pulls.some((p) => p.state === 'open')) return { action: 'keep', reason: '開いている PR の枝' };
  if (!isWorkBranch(name)) return { action: 'keep', reason: '作業用の名前ではない（develop のように、残してある枝かもしれない）' };

  const sameTip = pulls.filter((p) => p.head?.sha === branch.sha);
  const merged = sameTip.find((p) => p.merged_at);
  if (merged) return { action: 'delete', reason: `PR #${merged.number} でマージ済み` };
  const closedBot = sameTip.find((p) => p.state === 'closed' && p.user?.login === DEPENDABOT);
  if (closedBot && name.startsWith('dependabot/')) return { action: 'delete', reason: `閉じた Dependabot の PR #${closedBot.number} の枝` };

  if (!ctx.compare) return { action: 'keep', reason: '既定の枝と比べていない', needsCompare: true };
  const status = ctx.compare.status;
  if (status === 'identical' || status === 'behind') {
    const age = ctx.tipDate ? (now.getTime() - Date.parse(ctx.tipDate)) / DAY_MS : NaN;
    if (!Number.isFinite(age)) return { action: 'keep', reason: '先頭のコミットの日付を読めない' };
    if (age < GRACE_DAYS) return { action: 'keep', reason: `中身は入っているが、先頭のコミットから ${GRACE_DAYS} 日たっていない` };
    return { action: 'delete', reason: `中身はすべて ${ctx.defaultBranch} に入っている` };
  }
  return { action: 'keep', reason: `${ctx.defaultBranch} に無いコミットが ${ctx.compare.ahead_by ?? '?'} 本ある` };
}

/**
 * 結果を人が読む形にする。Issue に貼るのは、消しそこねたものと読めなかったものだけ
 * （消した一覧は毎晩変わる。Issue に貼ると、毎晩「中身が変わった」コメントが付く）。
 * 次の回に回したものも貼らない（上限で止めただけで、次の晩に消える）。
 */
export function summarize(rows, unmeasured, { repos, today, dryRun }) {
  const del = rows.filter((r) => r.action === 'delete');
  const later = rows.filter((r) => r.action === 'later');
  const failed = rows.filter((r) => r.action === 'failed');
  const kept = rows.filter((r) => r.action === 'keep' && !/既定の枝$|gh-pages|開いている PR/.test(r.reason));
  const will = dryRun ? '（--delete を付けていないので、実際にはしていない）' : '';
  const lines = [
    `艦隊 ${repos} 本の枝（${today}）${will}`,
    '',
    `🧹 消した枝（${del.length} 本）${will}`,
    ...del.map((r) => `  ${r.repo}  ${r.branch}  ${r.sha}  — ${r.reason}`),
  ];
  if (later.length) {
    const byRepo = new Map();
    for (const r of later) byRepo.set(r.repo, (byRepo.get(r.repo) ?? 0) + 1);
    lines.push('', `⏳ 次の回に回した枝（${later.length} 本）— ${later[0].reason}`,
      `  ${[...byRepo].map(([repo, n]) => `${repo} ${n}`).join(' / ')}`);
  }
  lines.push('', `🔖 残した枝（既定・gh-pages・開いている PR の枝を除く ${kept.length} 本）`,
    ...kept.map((r) => `  ${r.repo}  ${r.branch}  — ${r.reason}`));
  const problems = [
    ...failed.map((r) => `  ${r.repo}  ${r.branch}  — 消せなかった: ${r.reason}`),
    ...unmeasured.map((u) => `  ${u.repo}: GitHub を読めなかった（${u.error}）`),
  ];
  if (problems.length) lines.push('', `❌ うまくいかなかったもの（${problems.length} 件）`, ...problems);
  return {
    lines,
    report: problems.length ? [`作業済みの枝の片づけで、うまくいかなかったものがあります（${today}）`, '', ...problems] : [],
    code: problems.length ? 1 : 0,
  };
}

/* ── GitHub を読む・書くところ ────────────────────────── */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method, p) {
  const token = process.env.GITHUB_TOKEN;
  const headers = { accept: 'application/vnd.github+json', 'user-agent': AGENT, ...(token ? { authorization: `Bearer ${token}` } : {}) };
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${p}`, { method, headers });
    /* GitHub は 1 回だけこけることがある。読むときだけ 1 回やり直す（消すときはやり直さない） */
    if (res.status >= 500 && method === 'GET' && i === 0) continue;
    if (method === 'GET' && res.status === 404) return null;
    if (!res.ok) {
      const error = new Error(`${method} ${p}: HTTP ${res.status} ${(await res.text()).slice(0, 160).replace(/\s+/g, ' ')}`);
      error.status = res.status;
      throw error;
    }
    return res.status === 204 ? null : res.json();
  }
}

async function pages(p, max = 10) {
  const all = [];
  for (let page = 1; page <= max; page++) {
    const body = await api('GET', `${p}${p.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    if (!Array.isArray(body)) break;
    all.push(...body);
    if (body.length < 100) break;
  }
  return all;
}

/**
 * Pages の配信元の枝。PAT に Pages の読み取り権限が無いと 403 になる（いまの PAT には無い）。
 * そのときは null を返して先へ進む。配信元はこの艦隊ではどれも既定の枝か gh-pages で
 * （2026-11-29 に 44 本の配信の仕方を読んで確かめた）、どちらも名前で守っている。
 * ほかの名前の枝を配信元にしても、/ の無い名前なら「作業用の名前ではない」で残る。
 */
async function pagesSource(owner, repo) {
  try { return (await api('GET', `/repos/${owner}/${repo}/pages`))?.source?.branch ?? null; }
  catch { return null; }
}

/** 書きこみの上限に当たったか（当たったら、その回はもう書かない） */
function rateLimited(error) {
  return error.status === 429 || (error.status === 403 && /rate limit/i.test(error.message));
}

/**
 * 1 本のリポジトリの枝を見る（del のときは消す）。
 * budget は艦隊ぜんぶで 1 つを分けあう: { left, size, stopped }。
 */
export async function inspectRepo(owner, repo, { del, now, budget = { left: Infinity, size: Infinity, stopped: null }, pauseMs = PAUSE_MS }) {
  const info = await api('GET', `/repos/${owner}/${repo}`);
  if (!info || info.archived) return [];
  const branches = await pages(`/repos/${owner}/${repo}/branches`);
  const pagesBranch = await pagesSource(owner, repo);
  /* PR は 1 回で読んで、枝の名前で引く（枝ごとに PR を問い合わせると 700 回になる）。
     開いている PR は別に読む。古い PR が多くて読みきれなくても、開いているものを取りこぼさない */
  const byNumber = new Map();
  for (const p of await pages(`/repos/${owner}/${repo}/pulls?state=all&sort=updated&direction=desc`, 20)) byNumber.set(p.number, p);
  for (const p of await pages(`/repos/${owner}/${repo}/pulls?state=open`)) byNumber.set(p.number, p);
  const pulls = [...byNumber.values()];
  const openBases = new Set(pulls.filter((p) => p.state === 'open').map((p) => p.base?.ref).filter(Boolean));
  const byHead = new Map();
  for (const p of pulls) {
    if (p.head?.repo?.full_name !== `${owner}/${repo}`) continue;
    byHead.set(p.head.ref, [...(byHead.get(p.head.ref) ?? []), p]);
  }
  const rows = [];
  for (const b of branches) {
    const branch = { name: b.name, sha: b.commit?.sha, protected: Boolean(b.protected) };
    const ctx = { defaultBranch: info.default_branch, pagesBranch, openBases, pulls: byHead.get(b.name) ?? [], compare: null, tipDate: null };
    let verdict = classifyBranch(branch, ctx, now);
    if (verdict.needsCompare) {
      ctx.compare = await api('GET', `/repos/${owner}/${repo}/compare/${encodeURIComponent(info.default_branch)}...${branch.sha}`);
      const commit = await api('GET', `/repos/${owner}/${repo}/commits/${branch.sha}`);
      ctx.tipDate = commit?.commit?.committer?.date ?? null;
      verdict = classifyBranch(branch, ctx, now);
    }
    const row = { repo, branch: branch.name, sha: branch.sha, action: verdict.action, reason: verdict.reason };
    if (row.action === 'delete') await removeBranch(owner, repo, branch, row, { del, budget, pauseMs });
    rows.push(row);
  }
  return rows;
}

async function removeBranch(owner, repo, branch, row, { del, budget, pauseMs }) {
  if (budget.stopped) return Object.assign(row, { action: 'later', reason: `GitHub に書きこみを止められた（${budget.stopped}）。次の回に消す` });
  if (budget.left <= 0) return Object.assign(row, { action: 'later', reason: `1 回に消すのは ${budget.size} 本まで。次の回に消す` });
  /* 見るだけの回も、上限で区切った結果を出す（実際の回と同じ本数が並ぶように） */
  if (!del) { budget.left--; return row; }
  /* 枝の名前の / はそのまま残す（%2F にすると、GitHub は別の枝を探す） */
  const ref = branch.name.split('/').map(encodeURIComponent).join('/');
  try {
    /* 消す直前に先頭を見なおす。読んだあとに push された枝は消さない */
    const fresh = await api('GET', `/repos/${owner}/${repo}/git/ref/heads/${ref}`);
    if (fresh?.object?.sha !== branch.sha) return Object.assign(row, { action: 'keep', reason: '読んだあとに先頭が動いた（次の回に見る）' });
    budget.left--;
    await api('DELETE', `/repos/${owner}/${repo}/git/refs/heads/${ref}`);
    if (pauseMs) await sleep(pauseMs);
  } catch (error) {
    if (rateLimited(error)) {
      budget.stopped = `HTTP ${error.status}`;
      return Object.assign(row, { action: 'later', reason: `GitHub に書きこみを止められた（${budget.stopped}）。次の回に消す` });
    }
    /* 422 は、GitHub の決まり（ruleset など）で消せない枝。わざと守ってあるので、知らせずに残す */
    if (error.status === 422) return Object.assign(row, { action: 'keep', reason: `GitHub の決まりで消せない（${error.message.slice(0, 80)}）` });
    return Object.assign(row, { action: 'failed', reason: error.message });
  }
  return row;
}

async function main(argv) {
  const ledger = JSON.parse(fs.readFileSync(path.join(HERE, 'distribution.json'), 'utf8'));
  const del = argv.includes('--delete');
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const only = at('--repo');
  const reportPath = at('--report');
  const repos = [...new Set([...fleetRepos(ledger), ledger.self])]
    .filter((r) => !only || r.toLowerCase() === String(only).toLowerCase())
    .sort();
  if (repos.length === 0) { console.error(`❌ 見るリポジトリがありません${only ? `（--repo ${only} は台帳にありません）` : ''}`); return 1; }
  if (del && !process.env.GITHUB_TOKEN) {
    console.error('❌ GITHUB_TOKEN がありません。枝を消すには艦隊ぜんぶに書けるトークン（PAT_TOKEN）が要ります。');
    return 1;
  }
  const now = new Date();
  const budget = { left: DELETE_BUDGET, size: DELETE_BUDGET, stopped: null };
  const rows = [];
  const unmeasured = [];
  for (const repo of repos) {
    try { rows.push(...await inspectRepo(ledger.owner, repo, { del, now, budget })); }
    catch (error) { unmeasured.push({ repo, error: error.message }); }
  }
  const out = summarize(rows, unmeasured, { repos: repos.length, today: todayJst(now), dryRun: !del });
  if (argv.includes('--json')) console.log(JSON.stringify({ rows, unmeasured }, null, 2));
  else for (const l of out.lines) console.log(l);
  if (reportPath) fs.writeFileSync(reportPath, out.report.join('\n') + (out.report.length ? '\n' : ''), 'utf8');
  return out.code;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
    .catch((error) => { console.error(`❌ ${error.stack ?? error.message}`); process.exit(1); });
}
