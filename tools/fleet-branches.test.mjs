import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEPENDABOT, GRACE_DAYS, classifyBranch, inspectRepo, isWorkBranch, summarize } from './fleet-branches.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-11-30T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 3600e3).toISOString();
const ctx = (over = {}) => ({ defaultBranch: 'main', pagesBranch: null, openBases: [], pulls: [], compare: null, tipDate: null, ...over });
const pr = (over = {}) => ({ number: 7, state: 'closed', merged_at: null, head: { ref: 'claude/x', sha: 'aaa' }, user: { login: 'GIGAyama' }, ...over });
const decide = (branch, over) => classifyBranch({ sha: 'aaa', protected: false, ...branch }, ctx(over), NOW);

test('既定の枝・gh-pages・Pages の配信元・保護された枝は、中身が入っていても消さない', () => {
  const merged = { compare: { status: 'identical' }, tipDate: daysAgo(30) };
  assert.equal(decide({ name: 'main' }, merged).action, 'keep');
  assert.equal(decide({ name: 'gh-pages' }, merged).action, 'keep');
  assert.equal(decide({ name: 'site/main' }, { ...merged, pagesBranch: 'site/main' }).action, 'keep');
  assert.equal(decide({ name: 'claude/release', protected: true }, merged).action, 'keep');
});

test('開いている PR の枝と、そのマージ先の枝は消さない（消すと PR が閉じる）', () => {
  const r = decide({ name: 'claude/x' }, { pulls: [pr({ merged_at: daysAgo(3) }), pr({ number: 9, state: 'open' })] });
  assert.deepEqual(r, { action: 'keep', reason: '開いている PR の枝' });
  /* 重ねた PR の土台。自分の PR はマージ済みでも、上に載った PR が開いている */
  const base = decide({ name: 'claude/x' }, { openBases: ['claude/x'], pulls: [pr({ merged_at: daysAgo(3) })] });
  assert.deepEqual(base, { action: 'keep', reason: '開いている PR のマージ先' });
});

test('作業用の名前（/ で区切った名前と ccr-…）の枝だけを消す。develop のような枝は、マージ済みでも残す', () => {
  assert.equal(isWorkBranch('claude/fix-ruby-x7k2'), true);
  assert.equal(isWorkBranch('dependabot/npm_and_yarn/vite-7'), true);
  assert.equal(isWorkBranch('ccr-61aeb49f-kme0zj'), true);
  assert.equal(isWorkBranch('develop'), false);
  assert.equal(isWorkBranch('ccr-notes'), false);
  const develop = decide({ name: 'develop' }, { pulls: [pr({ merged_at: daysAgo(3), head: { ref: 'develop', sha: 'aaa' } })] });
  assert.equal(develop.action, 'keep');
  assert.match(develop.reason, /作業用の名前ではない/);
  assert.equal(decide({ name: 'staging' }, { compare: { status: 'identical' }, tipDate: daysAgo(30) }).action, 'keep');
  const session = decide({ name: 'ccr-61aeb49f-kme0zj' }, { pulls: [pr({ merged_at: daysAgo(3), head: { ref: 'ccr-61aeb49f-kme0zj', sha: 'aaa' } })] });
  assert.equal(session.action, 'delete');
});

test('マージ済みの PR の枝は、先頭が同じなら消す（squash でコミットが無くても）', () => {
  assert.deepEqual(decide({ name: 'claude/x' }, { pulls: [pr({ merged_at: daysAgo(3) })] }),
    { action: 'delete', reason: 'PR #7 でマージ済み' });
});

test('マージしたあとにコミットが足された枝は、比べてから決める（足したものが残っていれば消さない）', () => {
  const pulls = [pr({ merged_at: daysAgo(3), head: { ref: 'claude/x', sha: 'old' } })];
  assert.equal(decide({ name: 'claude/x' }, { pulls }).needsCompare, true);
  const r = decide({ name: 'claude/x' }, { pulls, compare: { status: 'diverged', ahead_by: 1 }, tipDate: daysAgo(1) });
  assert.deepEqual(r, { action: 'keep', reason: 'main に無いコミットが 1 本ある' });
});

test('人が閉じた Dependabot の PR の枝は消す。人の PR がマージされずに閉じたものは消さない', () => {
  const bot = pr({ user: { login: DEPENDABOT }, head: { ref: 'dependabot/npm_and_yarn/vite-7', sha: 'aaa' } });
  assert.equal(decide({ name: 'dependabot/npm_and_yarn/vite-7' }, { pulls: [bot] }).action, 'delete');
  const human = decide({ name: 'claude/x' }, { pulls: [pr()], compare: { status: 'ahead', ahead_by: 3 }, tipDate: daysAgo(40) });
  assert.equal(human.action, 'keep');
});

test('PR の無い枝: 中身がすべて入っていて、先頭のコミットから 2 日たったものだけ消す', () => {
  assert.equal(decide({ name: 'claude/y' }, { compare: { status: 'behind' }, tipDate: daysAgo(GRACE_DAYS + 1) }).action, 'delete');
  assert.equal(decide({ name: 'claude/y' }, { compare: { status: 'identical' }, tipDate: daysAgo(GRACE_DAYS + 1) }).action, 'delete');
  /* いま手を入れている枝 */
  assert.equal(decide({ name: 'claude/y' }, { compare: { status: 'identical' }, tipDate: daysAgo(0.5) }).action, 'keep');
  assert.equal(decide({ name: 'claude/y' }, { compare: { status: 'behind' }, tipDate: null }).action, 'keep');
});

test('既定の枝に無いコミットがある枝は、古くても消さない（要る作業かどうかは機械で決めない）', () => {
  const r = decide({ name: 'feat/add-antigravity-agents-config' }, { compare: { status: 'diverged', ahead_by: 1 }, tipDate: daysAgo(90) });
  assert.deepEqual(r, { action: 'keep', reason: 'main に無いコミットが 1 本ある' });
});

test('Issue に貼るのは、消しそこねたものと読めなかったものだけ（次の回に回したものは貼らない）', () => {
  const rows = [
    { repo: 'Typa', branch: 'claude/a', sha: 'aaa', action: 'delete', reason: 'PR #1 でマージ済み' },
    { repo: 'Typa', branch: 'claude/b', sha: 'bbb', action: 'failed', reason: 'HTTP 403' },
    { repo: 'Typa', branch: 'feat/c', sha: 'ccc', action: 'keep', reason: 'main に無いコミットが 1 本ある' },
    { repo: 'Qalc', branch: 'claude/d', sha: 'ddd', action: 'later', reason: '1 回に消すのは 300 本まで。次の回に消す' },
  ];
  const out = summarize(rows, [{ repo: 'Quarto', error: 'HTTP 502' }], { repos: 44, today: '2026-11-30', dryRun: false });
  assert.equal(out.code, 1);
  const report = out.report.join('\n');
  assert.match(report, /claude\/b {2}— 消せなかった: HTTP 403/);
  assert.match(report, /Quarto: GitHub を読めなかった/);
  assert.doesNotMatch(report, /claude\/a|feat\/c|claude\/d/);
  /* 消した枝は、戻せるように SHA ごと記録に出す */
  const log = out.lines.join('\n');
  assert.match(log, /Typa {2}claude\/a {2}aaa {2}— PR #1 でマージ済み/);
  assert.match(log, /次の回に回した枝（1 本）[\s\S]*Qalc 1/);
  assert.equal(summarize([rows[0], rows[3]], [], { repos: 44, today: '2026-11-30', dryRun: false }).code, 0);
});

/* ── 1 本のリポジトリを片づける流れ（GitHub を偽物に差し替える）──────── */

function fakeGitHub(routes) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method ?? 'GET';
    const p = String(url).replace('https://api.github.com', '');
    calls.push({ method, path: p });
    const hit = routes[`${method} ${p}`] ?? routes[`${method} ${p.split('?')[0]}`];
    const [status, json] = hit ?? [404, { message: 'Not Found' }];
    return { ok: status < 400, status, json: async () => json, text: async () => JSON.stringify(json) };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const merged = (number, ref, sha) => ({ number, state: 'closed', merged_at: '2026-11-01T00:00:00Z', head: { ref, sha, repo: { full_name: 'GIGAyama/Typa' } }, base: { ref: 'main' }, user: { login: 'GIGAyama' } });

async function sweep({ del, tipNow = 'aaa', budget, deleteReply = [204, null], pagesReply = [404, { message: 'Not Found' }] }) {
  const gh = fakeGitHub({
    'GET /repos/GIGAyama/Typa': [200, { archived: false, default_branch: 'main' }],
    'GET /repos/GIGAyama/Typa/pages': pagesReply,
    'GET /repos/GIGAyama/Typa/branches': [200, [
      { name: 'main', commit: { sha: 'm1' }, protected: false },
      { name: 'claude/done', commit: { sha: 'aaa' }, protected: false },
      { name: 'claude/done-too', commit: { sha: 'bbb' }, protected: false },
      { name: 'feat/wip', commit: { sha: 'www' }, protected: false },
    ]],
    'GET /repos/GIGAyama/Typa/pulls': [200, [merged(5, 'claude/done', 'aaa'), merged(6, 'claude/done-too', 'bbb')]],
    'GET /repos/GIGAyama/Typa/compare/main...www': [200, { status: 'ahead', ahead_by: 2 }],
    'GET /repos/GIGAyama/Typa/commits/www': [200, { commit: { committer: { date: '2026-08-27T00:00:00Z' } } }],
    'GET /repos/GIGAyama/Typa/git/ref/heads/claude/done': [200, { object: { sha: tipNow } }],
    'GET /repos/GIGAyama/Typa/git/ref/heads/claude/done-too': [200, { object: { sha: 'bbb' } }],
    'DELETE /repos/GIGAyama/Typa/git/refs/heads/claude/done': deleteReply,
    'DELETE /repos/GIGAyama/Typa/git/refs/heads/claude/done-too': [204, null],
  });
  try {
    const rows = await inspectRepo('GIGAyama', 'Typa', { del, now: NOW, pauseMs: 0, ...(budget ? { budget } : {}) });
    const act = Object.fromEntries(rows.map((r) => [r.branch, r.action]));
    return { rows, act, writes: gh.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`) };
  } finally { gh.restore(); }
}

const DEL_DONE = 'DELETE /repos/GIGAyama/Typa/git/refs/heads/claude/done';
const DEL_DONE_TOO = 'DELETE /repos/GIGAyama/Typa/git/refs/heads/claude/done-too';

test('作業済みの枝だけを消し、作業中の枝と既定の枝は残す', async () => {
  const { act, writes } = await sweep({ del: true });
  assert.deepEqual(act, { main: 'keep', 'claude/done': 'delete', 'claude/done-too': 'delete', 'feat/wip': 'keep' });
  /* 枝の名前の / はそのまま（%2F にすると別の枝を指す） */
  assert.deepEqual(writes, [DEL_DONE, DEL_DONE_TOO]);
});

test('--delete を付けなければ、GitHub に 1 つも書かない', async () => {
  const { act, writes } = await sweep({ del: false });
  assert.equal(act['claude/done'], 'delete');
  assert.deepEqual(writes, []);
});

test('読んだあとに先頭が動いた枝は消さない（そのあいだに push されたものを消さない）', async () => {
  const { act, writes } = await sweep({ del: true, tipNow: 'new' });
  assert.equal(act['claude/done'], 'keep');
  assert.deepEqual(writes, [DEL_DONE_TOO]);
});

test('1 回に消す本数には上限があり、残りは次の回に回す', async () => {
  const budget = { left: 1, size: 1, stopped: null };
  const { act, writes } = await sweep({ del: true, budget });
  assert.equal(act['claude/done'], 'delete');
  assert.equal(act['claude/done-too'], 'later');
  assert.deepEqual(writes, [DEL_DONE]);
});

test('GitHub に書きこみの上限で止められたら、その回はもう消さない（失敗にはしない）', async () => {
  const budget = { left: 300, size: 300, stopped: null };
  const { act, writes } = await sweep({ del: true, budget, deleteReply: [403, { message: 'You have exceeded a secondary rate limit.' }] });
  assert.equal(act['claude/done'], 'later');
  assert.equal(act['claude/done-too'], 'later');
  assert.deepEqual(writes, [DEL_DONE]);
  assert.equal(budget.stopped, 'HTTP 403');
});

test('権限が足りずに消せなかった枝は、失敗として残す（Issue で知らせる）', async () => {
  const { act } = await sweep({ del: true, deleteReply: [403, { message: 'Resource not accessible by personal access token' }] });
  assert.equal(act['claude/done'], 'failed');
  assert.equal(act['claude/done-too'], 'delete');
});

test('GitHub の決まり（ruleset）で守られた枝は、知らせずに残す', async () => {
  const { act } = await sweep({ del: true, deleteReply: [422, { message: 'Cannot delete this branch' }] });
  assert.equal(act['claude/done'], 'keep');
});

test('Pages の配信元を読めなくても（PAT に権限が無い）、見まわりは止めない', async () => {
  const { act } = await sweep({ del: true, pagesReply: [403, { message: 'Resource not accessible by personal access token' }] });
  assert.equal(act['claude/done'], 'delete');
});

test('PAT を持つこの道具は、配布先のコードを動かさない', () => {
  const src = fs.readFileSync(path.join(HERE, 'fleet-branches.mjs'), 'utf8');
  assert.doesNotMatch(src, /node:child_process|execSync|execFile|spawn\(/);
});
