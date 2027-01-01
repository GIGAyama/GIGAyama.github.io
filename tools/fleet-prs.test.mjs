import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS_BOT, CATCH_UP_WAIT_MS, DEPENDABOT, REBUILT_PLACES, STALE_DAYS, bumpKind, catchUp, ciState, decide, fileAllowed,
  inPlaces, inSchoolHours, inspectRepo, parseUpdates, reposToRetry, statedCount, summarize, updatesFromFiles,
} from './fleet-prs.mjs';
import { fleetRepos } from './fleet-status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-01T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 3600e3).toISOString();

/* Dependabot の本文は、実物（KANJI_Town #126・#124）と同じ形にしてある */
const GROUPED = {
  title: 'chore(deps-dev): bump the npm-minor-patch group across 1 directory with 2 updates',
  body: 'Bumps the npm-minor-patch group with 2 updates in the / directory: [vite](https://github.com/vitejs/vite) and [globals](https://github.com/sindresorhus/globals).\n\n'
    + 'Updates `vite` from 7.1.0 to 7.2.1\n<details>\n<summary>Release notes</summary>\n</details>\n\n'
    + 'Updates `globals` from 17.13.0 to 17.14.0\n<details>\n</details>\n',
};
const SINGLE_ACTION = {
  title: 'build(deps): bump actions/deploy-pages from 4 to 5',
  body: 'Bumps [actions/deploy-pages](https://github.com/actions/deploy-pages) from 4 to 5.\n<details>\n',
};

/** 入れてよい形の Dependabot の PR と、その周り。上書きして崩す */
function eligible(prOver = {}, factOver = {}) {
  const pr = {
    number: 7, title: GROUPED.title, body: GROUPED.body, draft: false, labels: [],
    user: { login: DEPENDABOT }, created_at: daysAgo(1), ...prOver,
  };
  const facts = {
    isSelf: false,
    commits: [{ author: { login: DEPENDABOT } }],
    files: [{ filename: 'package.json' }, { filename: 'package-lock.json' }],
    ci: { state: 'green', failing: [] },
    mergeable: true, mergeableState: 'clean', behindBy: 0, lastRebaseAt: null,
    ...factOver,
  };
  return decide(pr, facts, NOW);
}

test('版の上がりかた: メジャー・マイナー・パッチと、読めないもの', () => {
  const table = [
    ['7.1.0', '7.2.1', 'minor'], ['17.13.0', '17.14.0', 'minor'], ['1.2.3', '1.2.4', 'patch'],
    ['4', '5', 'major'], ['v4.1.0', 'v5.0.0', 'major'], ['5.3.0-browser', '5.5.2-browser', 'minor'],
    ['0.4.1', '0.5.0', 'minor'], // 0.x の minor も minor（Dependabot と同じ。2026-11-29 に運営者が決めた）
    ['0.4.1', '0.4.2', 'patch'],
    ['2.0.0', '1.9.0', 'unknown'], // 下がる
    ['1.0.0', '1.0.1-beta.1', 'unknown'], // 試しの版
    ['8e5e7e5ab8b370d6c329ec480221332ada57f0ab', 'c85c95e3d7251135ab7dc9ce3241c5835cc595a9', 'unknown'], // コミット固定
    ['1.0.0', '1.0.0', 'unknown'], ['', '1.0.0', 'unknown'],
  ];
  for (const [from, to, kind] of table) assert.equal(bumpKind(from, to), kind, `${from} → ${to}`);
});

test('束ねた PR の本文から、更新をぜんぶ読む', () => {
  assert.deepEqual(parseUpdates(GROUPED), {
    updates: [{ name: 'vite', from: '7.1.0', to: '7.2.1' }, { name: 'globals', from: '17.13.0', to: '17.14.0' }],
    problem: null,
  });
});

test('1 本だけの PR の本文から読む（末尾の句点を版に混ぜない）', () => {
  assert.deepEqual(parseUpdates(SINGLE_ACTION).updates, [{ name: 'actions/deploy-pages', from: '4', to: '5' }]);
});

test('本文が切られて「with N updates」と数が合わなければ、読めないことにする', () => {
  const cut = { title: GROUPED.title.replace('2 updates', '3 updates'), body: GROUPED.body };
  assert.match(parseUpdates(cut).problem, /3 件の更新のうち 2 件しか読めない/);
});

test('版を読めない本文・依存を外す更新は、読めないことにする', () => {
  assert.match(parseUpdates({ title: 'x', body: 'なにか' }).problem, /版を読めない/);
  assert.match(parseUpdates({ title: 'x', body: `${GROUPED.body}Removes \`left-pad\`\n` }).problem, /外す/);
});

test('Dependabot が変えてよいのは、直下の package.json・lock・ワークフローだけ', () => {
  for (const f of ['package.json', 'package-lock.json', '.github/workflows/ci.yml', '.github/workflows/deploy.yaml']) {
    assert.equal(fileAllowed(f), true, f);
  }
  for (const f of ['app.html', 'Code.gs', 'sub/package.json', '.github/dependabot.yml', '.github/workflows/x/y.yml']) {
    assert.equal(fileAllowed(f), false, f);
  }
});

test('CI: 1 つでも落ちていれば赤。終わっていなければ途中', () => {
  const ok = { name: 'ci', status: 'completed', conclusion: 'success' };
  assert.equal(ciState([ok], {}).state, 'green');
  assert.deepEqual(ciState([ok, { name: 'check', status: 'completed', conclusion: 'failure' }], {}), { state: 'red', failing: ['check: failure'] });
  assert.equal(ciState([ok, { name: 'e2e', status: 'in_progress', conclusion: null }], {}).state, 'pending');
  assert.equal(ciState([ok], { statuses: [{ context: 'x', state: 'error' }] }).state, 'red');
  assert.equal(ciState([ok], { statuses: [{ context: 'x', state: 'pending' }] }).state, 'pending');
});

test('CI が 1 つも無い・ぜんぶ skipped は、緑に数えない（何も確かめていない）', () => {
  assert.equal(ciState([], { state: 'pending', statuses: [] }).state, 'none');
  assert.equal(ciState([{ name: 'ci', status: 'completed', conclusion: 'skipped' }], {}).state, 'none');
});

test('メジャーでない・CI が緑・main に追いついている Dependabot の PR は、マージする', () => {
  assert.equal(eligible().action, 'merge');
});

test('npm のメジャー更新は、CI が緑でもマージしない（人が見る。絶対安全規則 6）', () => {
  const r = eligible({ title: 'chore(deps): bump vite from 7.3.1 to 8.0.0', body: 'Bumps [vite](https://github.com/vitejs/vite) from 7.3.1 to 8.0.0.\n' });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /npm のメジャー更新（vite 7\.3\.1 → 8\.0\.0）/);
});

test('Actions のメジャー更新は、CI が緑ならマージする（2026-11-29 に運営者が決めた）', () => {
  const pr = { title: SINGLE_ACTION.title, body: SINGLE_ACTION.body, head: { ref: 'dependabot/github_actions/actions/deploy-pages-5', sha: 'x' } };
  const r = eligible(pr, { files: [{ filename: '.github/workflows/deploy.yml', patch: '-        uses: actions/deploy-pages@v4\n+        uses: actions/deploy-pages@v5\n' }] });
  assert.equal(r.action, 'merge');
  assert.equal(r.reason, 'actions/deploy-pages v4 → v5');
});

test('0.x の minor は、CI が緑ならマージする（Dependabot と同じ数えかた）', () => {
  const pr = { title: 'chore(deps): bump lucide-react from 0.468.0 to 0.577.0', body: 'Bumps [lucide-react](https://lucide.dev) from 0.468.0 to 0.577.0.\n' };
  assert.equal(eligible(pr).action, 'merge');
});

test('CI が赤ければマージしない。すぐ知らせる', () => {
  const r = eligible({}, { ci: { state: 'red', failing: ['check: failure'] } });
  assert.deepEqual(r, { action: 'attention', reason: 'CI が赤い（check: failure）' });
});

test('CI の途中は待つ。14 日たっても終わらなければ知らせる', () => {
  assert.equal(eligible({}, { ci: { state: 'pending', failing: [] } }).action, 'wait');
  assert.equal(eligible({ created_at: daysAgo(STALE_DAYS) }, { ci: { state: 'pending', failing: [] } }).action, 'attention');
});

test('main より遅れていれば、マージせず rebase を頼む。頼んだばかりなら待つ', () => {
  assert.equal(eligible({}, { behindBy: 3 }).action, 'rebase');
  assert.equal(eligible({}, { behindBy: 3, lastRebaseAt: new Date(NOW.getTime() - 2 * 3600e3).toISOString() }).action, 'wait');
  assert.equal(eligible({}, { behindBy: 3, lastRebaseAt: daysAgo(2) }).action, 'rebase');
});

test('頼んだ rebase に Dependabot が応えたあとで main がまた進んでいれば、20 時間たっていなくても頼みなおす', () => {
  const asked = new Date(NOW.getTime() - 17 * 3600e3).toISOString();
  /* 予約の遅れで、前の回から 17 時間しかたっていない晩。前に頼んだものには応えてもらっている */
  const answered = new Date(NOW.getTime() - 16.9 * 3600e3).toISOString();
  assert.equal(eligible({}, { behindBy: 2, lastRebaseAt: asked, headAt: answered }).action, 'rebase');
  /* まだ応えてもらっていなければ、重ねて頼まない */
  const before = new Date(NOW.getTime() - 18 * 3600e3).toISOString();
  assert.equal(eligible({}, { behindBy: 2, lastRebaseAt: asked, headAt: before }).action, 'wait');
});

test('同じ回のうちに見なおす値うちがあるものに印を付ける（追いつき待ち・CI の途中・計算中）', () => {
  assert.equal(eligible({}, { behindBy: 3 }).retry, true);
  assert.equal(eligible({}, { behindBy: 3, lastRebaseAt: new Date(NOW.getTime() - 600e3).toISOString() }).retry, true);
  assert.equal(eligible({}, { ci: { state: 'pending', failing: [] } }).retry, true);
  assert.equal(eligible({}, { mergeable: null }).retry, true);
  /* 積みなおした直後で CI がまだ始まっていないものは待つ。PR で CI が走らないリポジトリは待たない */
  assert.equal(eligible({}, { ci: { state: 'none', failing: [] }, headAt: new Date(NOW.getTime() - 120e3).toISOString() }).retry, true);
  assert.equal(eligible({}, { ci: { state: 'none', failing: [] }, headAt: daysAgo(1) }).retry, false);
  /* 待っても変わらないものには付けない */
  assert.ok(!eligible({}, { ci: { state: 'red', failing: ['ci'] } }).retry);
  assert.ok(!eligible({}, { mergeable: false, mergeableState: 'dirty' }).retry);
  assert.ok(!eligible().retry);
});

test('想定外のファイル（GAS の .html など）を変えていたら、マージしない', () => {
  const r = eligible({}, { files: [{ filename: 'package.json' }, { filename: 'vendor_js.html' }] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /vendor_js\.html/);
});

test('Dependabot 以外のコミットが乗っていたら、マージしない', () => {
  const r = eligible({}, { commits: [{ author: { login: DEPENDABOT } }, { author: { login: 'someone' } }] });
  assert.equal(r.action, 'attention');
});

test('読めなかったもの（ファイル・コミット）を「問題なし」に数えない', () => {
  assert.equal(eligible({}, { files: [] }).action, 'attention');
  assert.equal(eligible({}, { commits: [] }).action, 'attention');
});

test('hold ラベルで止めた PR は触らない（14 日たったら知らせる）', () => {
  assert.equal(eligible({ labels: [{ name: 'hold' }] }).action, 'skip');
  assert.equal(eligible({ labels: [{ name: '保留' }], created_at: daysAgo(20) }).action, 'attention');
});

test('ポータル自身の PR は、入れてよい形でも自動ではマージしない', () => {
  const r = eligible({}, { isSelf: true });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /ポータル自身/);
});

test('マージできるかを GitHub が計算中なら待つ。ぶつかっていれば Dependabot が直すのを待つ', () => {
  assert.equal(eligible({}, { mergeable: null, mergeableState: 'unknown' }).action, 'wait');
  assert.equal(eligible({}, { mergeable: false, mergeableState: 'dirty' }).action, 'wait');
});

test('人の PR は触らない。14 日以上開いていたら知らせる', () => {
  const human = { number: 9, title: 'feat: なにか', body: '', user: { login: 'GIGAyama' }, labels: [], draft: true };
  assert.equal(decide({ ...human, created_at: daysAgo(3) }, {}, NOW).action, 'skip');
  const r = decide({ ...human, created_at: daysAgo(30) }, {}, NOW);
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /14 日以上開いている（2026-11-01 から。作った人: GIGAyama）/);
});

test('Issue に貼るのは人が見るものだけ。マージした一覧は貼らない（毎晩変わるので）', () => {
  const rows = [
    { repo: 'Reversi', number: 70, title: 't', url: 'https://github.com/GIGAyama/Reversi/pull/70', action: 'merge', reason: 'vite 7.1.0 → 7.2.1', done: 'マージ済み' },
    { repo: 'Typa', number: 5, title: 't', url: 'https://github.com/GIGAyama/Typa/pull/5', action: 'attention', reason: 'CI が赤い（check: failure）' },
  ];
  const out = summarize(rows, [], { repos: 44, today: '2026-12-01', dryRun: false });
  assert.equal(out.code, 1);
  const report = out.report.join('\n');
  assert.match(report, /Typa#5  CI が赤い/);
  assert.doesNotMatch(report, /Reversi/);
  assert.match(out.lines.join('\n'), /✅ マージした（1 本）\n  Reversi#70/);
});

test('人が見るものが無ければ exit 0。読めなかったリポジトリがあれば exit 1（測れなかったものを緑にしない）', () => {
  const clean = summarize([], [], { repos: 44, today: '2026-12-01', dryRun: false });
  assert.equal(clean.code, 0);
  assert.deepEqual(clean.report, []);
  const blind = summarize([], [{ repo: 'Typa', error: 'HTTP 502' }], { repos: 44, today: '2026-12-01', dryRun: false });
  assert.equal(blind.code, 1);
  assert.match(blind.report.join('\n'), /Typa: HTTP 502/);
});

test('PAT を持つこの道具は、配布先のコードを動かさない（インストールもビルドもしない）', () => {
  const src = fs.readFileSync(path.join(HERE, 'fleet-prs.mjs'), 'utf8');
  assert.doesNotMatch(src, /node:child_process|execSync|execFile|spawn\(/);
});

/* ── 授業の時間帯の守り（予約は大きく遅れる）──────────────── */

/** 日本時間の日時を UTC の Date にする（2026-12-07 は月曜） */
const jst = (s) => new Date(`${s}+09:00`);

test('授業の時間帯は、日本時間の平日 7:30〜16:30（境目と、UTC では前の日になる朝も含めて）', () => {
  assert.equal(inSchoolHours(jst('2026-12-07T07:29:00')), false);
  assert.equal(inSchoolHours(jst('2026-12-07T07:30:00')), true);
  /* 月曜の 8:20（12/1 に見まわりが始まった時刻）。UTC ではまだ日曜の 23:20 */
  assert.equal(inSchoolHours(jst('2026-12-07T08:20:00')), true);
  assert.equal(inSchoolHours(jst('2026-12-11T16:29:00')), true);
  assert.equal(inSchoolHours(jst('2026-12-11T16:30:00')), false);
  /* 土日は授業が無い */
  assert.equal(inSchoolHours(jst('2026-12-05T10:00:00')), false);
  assert.equal(inSchoolHours(jst('2026-12-06T10:00:00')), false);
  /* 夜の予約の時刻 */
  assert.equal(inSchoolHours(jst('2026-12-07T22:07:00')), false);
});

test('予約で始まった回が授業の時間帯なら、マージも rebase の依頼もせず、知らせるだけにする', () => {
  const src = fs.readFileSync(path.join(HERE, 'fleet-prs.mjs'), 'utf8');
  const main = src.slice(src.indexOf('async function main('));
  assert.match(main, /const schoolHours = argv\.includes\('--respect-school-hours'\) && inSchoolHours\(new Date\(\)\);/);
  assert.match(main, /const dryRun = argv\.includes\('--dry-run'\) \|\| schoolHours;/);
  const out = summarize([{ repo: 'Typa', number: 1, title: 't', url: 'u', action: 'merge', reason: 'r' }], [], {
    repos: 1, today: '2026-12-07', dryRun: true, dryRunWhy: '授業の時間帯な',
  });
  assert.match(out.lines.join('\n'), /授業の時間帯なので、実際にはしていない/);
  /* 守りを付けるのは予約の回だけ（手で走らせた回は、押した人の判断に任せる）。予約は 2 回置く */
  const wf = fs.readFileSync(path.join(HERE, '..', '.github', 'workflows', 'fleet-prs.yml'), 'utf8');
  assert.match(wf, /SCHOOL_HOURS: \$\{\{ github\.event_name == 'schedule' && '--respect-school-hours' \|\| '' \}\}/);
  assert.match(wf, /node tools\/fleet-prs\.mjs \$DRY_RUN \$SCHOOL_HOURS /);
  assert.equal((wf.match(/^\s+- cron: '/gm) ?? []).length, 2, '予約は 2 回（片方が落ちても、もう片方が走る）');
});

test('本番の回は、追いつきを頼んだものを同じ回のうちに見なおす。--dry-run では頼んでいないので待たない', () => {
  const src = fs.readFileSync(path.join(HERE, 'fleet-prs.mjs'), 'utf8');
  const main = src.slice(src.indexOf('async function main('));
  assert.match(main, /if \(!dryRun && reposToRetry\(rows\)\.length\) \{[\s\S]*?rows = await catchUp\(rows,/);
  /* 待つ上限は、ワークフローの時間の上限に収まっていること（収まらないと、入れる前に止められる） */
  const wf = fs.readFileSync(path.join(HERE, '..', '.github', 'workflows', 'fleet-prs.yml'), 'utf8');
  const prsJob = wf.slice(wf.indexOf('  prs:'), wf.indexOf('  branches:'));
  const minutes = Number(prsJob.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  assert.ok(minutes * 60e3 >= CATCH_UP_WAIT_MS + 10 * 60e3, `prs ジョブの timeout-minutes（${minutes}）が、見なおしの上限に足りない`);
});

/* ── 1 本のリポジトリを見まわる流れ（GitHub を偽物に差し替える）──────── */

/** 偽の GitHub。道ごとに返すものを決め、書いた呼び出しを控える */
function fakeGitHub(routes) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method ?? 'GET';
    const p = String(url).replace('https://api.github.com', '');
    calls.push({ method, path: p, body: opts.body ? JSON.parse(opts.body) : null });
    const hit = routes[`${method} ${p}`] ?? routes[`${method} ${p.split('?')[0]}`];
    const [status, json] = typeof hit === 'function' ? hit() : hit ?? [404, { message: 'Not Found' }];
    return { ok: status < 400, status, json: async () => json, text: async () => JSON.stringify(json) };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

function greenDependabotPr(n, sha, created) {
  return {
    [`GET /repos/GIGAyama/Typa/pulls/${n}`]: [200, { mergeable: true, mergeable_state: 'clean' }],
    [`GET /repos/GIGAyama/Typa/pulls/${n}/commits`]: [200, [{ author: { login: DEPENDABOT } }]],
    [`GET /repos/GIGAyama/Typa/pulls/${n}/files`]: [200, [{ filename: 'package.json' }, { filename: 'package-lock.json' }]],
    [`GET /repos/GIGAyama/Typa/commits/${sha}/check-runs`]: [200, { check_runs: [{ name: 'ci', status: 'completed', conclusion: 'success' }] }],
    [`GET /repos/GIGAyama/Typa/commits/${sha}/status`]: [200, { state: 'pending', statuses: [] }],
    [`GET /repos/GIGAyama/Typa/compare/main...${sha}`]: [200, { behind_by: 0 }],
    pr: {
      number: n, title: GROUPED.title, body: GROUPED.body, html_url: `https://github.com/GIGAyama/Typa/pull/${n}`,
      user: { login: DEPENDABOT }, labels: [], draft: false, created_at: created, head: { sha },
    },
  };
}

async function patrol({ dryRun, mergeStatus = 200 }) {
  const a = greenDependabotPr(1, 'aaa1111', daysAgo(2));
  const b = greenDependabotPr(2, 'bbb2222', daysAgo(1));
  const human = { number: 3, title: 'feat', body: '', html_url: 'u', user: { login: 'GIGAyama' }, labels: [], created_at: daysAgo(1), head: { sha: 'ccc' } };
  const { pr: prA, ...routesA } = a;
  const { pr: prB, ...routesB } = b;
  const gh = fakeGitHub({
    'GET /repos/GIGAyama/Typa': [200, { archived: false, default_branch: 'main', allow_merge_commit: true }],
    'GET /repos/GIGAyama/Typa/pulls': [200, [prA, prB, human]],
    ...routesA, ...routesB,
    'GET /repos/GIGAyama/Typa/issues/2/comments': [200, []],
    'PUT /repos/GIGAyama/Typa/pulls/1/merge': [mergeStatus, mergeStatus === 200 ? { merged: true } : { message: 'Pull Request is not mergeable' }],
    'PUT /repos/GIGAyama/Typa/pulls/2/merge': [200, { merged: true }],
    'POST /repos/GIGAyama/Typa/issues/2/comments': [201, { id: 1 }],
  });
  try {
    const rows = await inspectRepo('GIGAyama', 'Typa', { isSelf: false, dryRun, me: null, now: NOW });
    return { rows, writes: gh.calls.filter((c) => c.method !== 'GET') };
  } finally { gh.restore(); }
}

test('入れてよい PR が同じリポジトリに 2 本あれば、1 本だけマージし、もう 1 本には rebase を頼む', async () => {
  const { rows, writes } = await patrol({ dryRun: false });
  assert.deepEqual(rows.map((r) => [r.number, r.action]), [[1, 'merge'], [2, 'rebase'], [3, 'skip']]);
  assert.deepEqual(writes.map((w) => `${w.method} ${w.path}`), [
    'PUT /repos/GIGAyama/Typa/pulls/1/merge',
    'POST /repos/GIGAyama/Typa/issues/2/comments',
  ]);
  /* 先頭の SHA を添えてマージする（見たあとに push されたものを入れない） */
  assert.equal(writes[0].body.sha, 'aaa1111');
  /* Dependabot は余計な字のついたコメントを命令として読まない */
  assert.deepEqual(writes[1].body, { body: '@dependabot rebase' });
});

test('同じリポジトリで先に 1 本入れたら、残りには追いつきを頼み、同じ回の見なおしに回す', async () => {
  const { rows } = await patrol({ dryRun: false });
  assert.equal(rows[1].retry, true);
  assert.ok(!rows[0].retry);
  assert.ok(!rows[2].retry);
});

/* ── 同じ回のうちの見なおし（catchUp）──────────────────── */

/** 呼ばれるたびに、決めた順に結果を返す偽の見なおし */
function scripted(byRepo) {
  const calls = [];
  const inspect = async (repo) => {
    calls.push(repo);
    const queue = byRepo[repo];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next;
  };
  return { inspect, calls };
}
const fakeTime = () => {
  let t = 0;
  return { clock: () => t, sleep: async (ms) => { t += ms; } };
};
const row = (repo, number, action, extra = {}) => ({ repo, number, title: 't', url: 'u', action, reason: 'r', ...extra });

test('追いつきを頼んだ PR は、積みなおして CI が緑になったところで、同じ回のうちに入れる', async () => {
  const first = [row('Typa', 2, 'rebase', { retry: true }), row('Gobblet', 9, 'skip')];
  const { inspect, calls } = scripted({
    Typa: [
      [row('Typa', 2, 'wait', { retry: true })],                  // まだ積みなおしていない
      [row('Typa', 2, 'wait', { retry: true, reason: 'CI の途中' })], // 積みなおして CI が走っている
      [row('Typa', 2, 'merge', { done: 'マージ済み' })],           // 追いついて緑
      [],                                                         // 入れたので、もう open な PR は無い
    ],
  });
  const t = fakeTime();
  const out = await catchUp(first, inspect, { ...t, waitMs: 30 * 60e3, pollMs: 90e3 });
  assert.deepEqual(calls, ['Typa', 'Typa', 'Typa']);
  assert.deepEqual(out.map((r) => [r.repo, r.number, r.action]), [['Gobblet', 9, 'skip'], ['Typa', 2, 'merge']]);
  assert.ok(t.clock() < 30 * 60e3, '片づいたら上限まで待たない');
});

test('入れた PR は、見なおしのときに open な一覧から消えても、結果から消さない', async () => {
  const first = [row('Typa', 1, 'merge', { done: 'マージ済み' }), row('Typa', 2, 'rebase', { retry: true })];
  const { inspect } = scripted({ Typa: [[row('Typa', 2, 'merge', { done: 'マージ済み' })]] });
  const out = await catchUp(first, inspect, { ...fakeTime(), waitMs: 10 * 60e3, pollMs: 60e3 });
  assert.deepEqual(out.map((r) => [r.number, r.action]), [[1, 'merge'], [2, 'merge']]);
});

test('上限まで待っても追いつかなければ、待っているまま返す（次の回に見る）', async () => {
  const first = [row('Typa', 2, 'rebase', { retry: true })];
  const { inspect, calls } = scripted({ Typa: [[row('Typa', 2, 'wait', { retry: true })]] });
  const t = fakeTime();
  const out = await catchUp(first, inspect, { ...t, waitMs: 30 * 60e3, pollMs: 90e3 });
  assert.equal(out[0].action, 'wait');
  assert.equal(calls.length, 20);
  assert.ok(t.clock() <= 30 * 60e3);
});

test('見なおしで読めなかったリポジトリは、1 回目の結果のまま、それ以上は見ない', async () => {
  const first = [row('Typa', 2, 'rebase', { retry: true })];
  const { inspect, calls } = scripted({ Typa: [new Error('HTTP 502')] });
  const out = await catchUp(first, inspect, { ...fakeTime(), waitMs: 30 * 60e3, pollMs: 90e3 });
  assert.equal(calls.length, 1);
  assert.deepEqual(out.map((r) => r.action), ['rebase']);
});

test('待つものが無ければ、1 秒も待たない', async () => {
  const t = fakeTime();
  const { inspect, calls } = scripted({});
  await catchUp([row('Typa', 1, 'merge', { done: 'マージ済み' }), row('Typa', 3, 'attention')], inspect, t);
  assert.equal(calls.length, 0);
  assert.equal(t.clock(), 0);
  assert.deepEqual(reposToRetry([row('A', 1, 'wait', { retry: true }), row('A', 2, 'wait', { retry: true }), row('B', 3, 'wait')]), ['A']);
});

test('--dry-run では GitHub に 1 つも書かない', async () => {
  const { rows, writes } = await patrol({ dryRun: true });
  assert.deepEqual(rows.map((r) => r.action), ['merge', 'rebase', 'skip']);
  assert.deepEqual(writes, []);
});

test('マージに失敗したら「マージした」に数えず、人に知らせる', async () => {
  const { rows } = await patrol({ dryRun: false, mergeStatus: 405 });
  assert.equal(rows[0].action, 'attention');
  assert.match(rows[0].reason, /マージできなかった/);
});

/* ── 本文が切られた束ねた PR（2026-11-29 に、実物の 5 本がこうだった）──────── */

/* Qalc #114 の package.json の差分（本文は 9 件のうち 5 件しか読めなかった） */
const QALC_PATCH = [
  '@@ -10,8 +10,8 @@',
  '-    "lucide-react": "^1.28.0",',
  '+    "lucide-react": "^1.77.0",',
  '-    "react": "^19.2.8",',
  '-    "react-dom": "^19.2.8"',
  '+    "react": "^19.3.1",',
  '+    "react-dom": "^19.3.1"',
  '   },',
  '-    "eslint-plugin-react-refresh": "^0.4.6",',
  '+    "eslint-plugin-react-refresh": "^0.5.8",',
].join('\n');
const CUT = {
  title: 'chore(deps): Bump the npm-minor-patch group with 9 updates',
  body: 'Bumps the npm-minor-patch group with 9 updates in the / directory: …\n\nUpdates `lucide-react` from 1.28.0 to 1.77.0\n<details>…（ここで切られている）',
};

test('package.json の差分から版を読む（範囲の記号は落とす）', () => {
  const { updates, npmPatch } = updatesFromFiles([{ filename: 'package.json', patch: QALC_PATCH }, { filename: 'package-lock.json' }]);
  assert.equal(npmPatch, true);
  assert.deepEqual(updates, [
    { name: 'lucide-react', from: '1.28.0', to: '1.77.0' },
    { name: 'react', from: '19.2.8', to: '19.3.1' },
    { name: 'react-dom', from: '19.2.8', to: '19.3.1' },
    { name: 'eslint-plugin-react-refresh', from: '0.4.6', to: '0.5.8' },
  ]);
});

test('ワークフローの差分から Actions の版を読む', () => {
  const patch = '@@ -1 +1 @@\n-      - uses: actions/checkout@v5\n+      - uses: actions/checkout@v7\n       - uses: actions/setup-node@v7\n';
  assert.deepEqual(updatesFromFiles([{ filename: '.github/workflows/ci.yml', patch }]).updates,
    [{ name: 'actions/checkout', from: 'v5', to: 'v7' }]);
  assert.equal(statedCount({ title: 'bump the actions-major group with 2 updates' }), 2);
  assert.equal(statedCount({ title: 'bump vite from 1.0.0 to 1.0.1' }), null);
});

test('本文が切られていても、package.json の差分ぜんぶが minor / patch ならマージする', () => {
  const patch = QALC_PATCH.split('\n').filter((l) => !/eslint-plugin-react-refresh/.test(l)).join('\n');
  const r = eligible(CUT, { files: [{ filename: 'package.json', patch }, { filename: 'package-lock.json' }] });
  assert.equal(r.action, 'merge');
  assert.equal(r.reason, 'lucide-react 1.28.0 → 1.77.0、react 19.2.8 → 19.3.1、react-dom 19.2.8 → 19.3.1');
});

test('本文に出ていない npm のメジャー更新も、差分から見つけて止める', () => {
  const patch = `${QALC_PATCH}\n-    "vite": "^7.3.1",\n+    "vite": "^8.0.0",`;
  const r = eligible(CUT, { files: [{ filename: 'package.json', patch }, { filename: 'package-lock.json' }] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /npm のメジャー更新（vite 7\.3\.1 → 8\.0\.0）/);
});

test('本文に出ていない 0.x の minor は、差分から読んだうえで minor として入れる', () => {
  const r = eligible(CUT, { files: [{ filename: 'package.json', patch: QALC_PATCH }, { filename: 'package-lock.json' }] });
  assert.equal(r.action, 'merge');
  assert.match(r.reason, /eslint-plugin-react-refresh 0\.4\.6 → 0\.5\.8/);
});

test('Actions の束ねた PR は、本文と差分を合わせても数が足りなければマージしない', () => {
  const pr = { title: 'chore(deps): bump the actions-minor-patch group with 3 updates', body: 'Bumps the actions-minor-patch group with 3 updates…（切られている）' };
  const patch = '-  uses: foo/bar@v1.1.0\n+  uses: foo/bar@v1.2.0\n-  uses: baz/qux@v2.0.1\n+  uses: baz/qux@v2.0.2\n';
  const r = eligible(pr, { files: [{ filename: '.github/workflows/ci.yml', patch }] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /3 件の更新のうち 2 件しか読めない/);
});

test('範囲の書きかたが版でないもの（>= や ||）は、読めないものとして止める', () => {
  const patch = '-    "vite": ">=6 <7",\n+    "vite": ">=6.4 <7",\n';
  const r = eligible({ title: 't', body: '' }, { files: [{ filename: 'package.json', patch }, { filename: 'package-lock.json' }] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /版の上がりかたを読めない/);
});

/* ── 作り直したファイルを認めるアプリ（オンライン原稿用紙 Lite）──────────── */

const LITE = 'online-manuscript-paper-lite';
const minutesAgo = (n) => new Date(NOW.getTime() - n * 60e3).toISOString();

/* アプリの側のワークフローが積むコミット。形は、2027-01-02 に GitHub の上でためした実物と同じ */
const REBUILD_COMMIT = {
  author: { login: ACTIONS_BOT }, committer: { login: ACTIONS_BOT },
  commit: {
    author: { name: ACTIONS_BOT },
    message: 'chore: 部品の更新に合わせて、配るファイルを作り直す [dependabot skip]\n\n.github/workflows/rebuild-generated.yml が、ビルドし直した結果を足した。',
  },
};
const REBUILT_FILES = [{ filename: 'sw.js', status: 'modified' }, { filename: 'vendor/sweetalert2.js', status: 'modified' }];

/** 作り直しが 1 つ足された、入れてよい形の PR。上書きして崩す */
function rebuilt(factOver = {}, prOver = {}) {
  return eligible(prOver, {
    rebuiltPlaces: REBUILT_PLACES[LITE],
    commits: [{ author: { login: DEPENDABOT } }, REBUILD_COMMIT],
    files: [{ filename: 'package-lock.json' }, { filename: 'package.json' }, ...REBUILT_FILES],
    changedFiles: 4,
    rebuiltFiles: REBUILT_FILES,
    headAt: minutesAgo(60),
    ...factOver,
  });
}

test('作り直しを認めるアプリでは、作り直したファイルが 1 つのコミットで足されただけの PR は、マージする', () => {
  const r = rebuilt();
  assert.equal(r.action, 'merge');
  assert.equal(r.reason, 'vite 7.1.0 → 7.2.1、globals 17.13.0 → 17.14.0（作り直したファイル 2 個を含む）');
});

test('作り直しを認めていないアプリでは、同じ形の PR でもマージしない', () => {
  const r = rebuilt({ rebuiltPlaces: [], rebuiltFiles: [] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /Dependabot 以外のコミットが乗っている/);
});

test('作り直しのコミットが、決まった置き場のファイルの中身のほかも変えていたら、マージしない', () => {
  const table = [
    [{ filename: 'index.html', status: 'modified' }, '置き場の外'],
    [{ filename: 'package.json', status: 'modified' }, 'Dependabot が変えてよいファイルでも、作り直しは変えない'],
    [{ filename: 'src/vendor/a.js', status: 'modified' }, '途中に同じ名前のフォルダーがあるだけ'],
    [{ filename: 'sw.js.html', status: 'modified' }, '名前の頭が同じだけ'],
    [{ filename: 'vendor/new.js', status: 'added' }, '増えた'],
    [{ filename: 'vendor/react.js', status: 'removed' }, '消えた'],
    [{ filename: 'vendor/b.js', status: 'renamed', previous_filename: 'src/b.js' }, '名前が変わった'],
  ];
  for (const [odd, why] of table) {
    const r = rebuilt({
      rebuiltFiles: [...REBUILT_FILES, odd],
      files: [{ filename: 'package.json' }, ...REBUILT_FILES, { filename: odd.filename }], changedFiles: 4,
    });
    assert.equal(r.action, 'attention', why);
    assert.ok(r.reason.includes(`中身のほかも変えている（${odd.filename}）`), `${why}: ${r.reason}`);
  }
});

test('作り直しのコミットを認めるのは、Dependabot のコミットのあとに 1 つだけ、人の手が入らずに乗っているとき', () => {
  const dep = { author: { login: DEPENDABOT } };
  const table = [
    [[dep, REBUILD_COMMIT, REBUILD_COMMIT], '2 つ乗っている'],
    [[REBUILD_COMMIT, dep], '最後ではない'],
    [[REBUILD_COMMIT], 'Dependabot のコミットが無い'],
    [[dep, { author: { login: 'someone' } }, REBUILD_COMMIT], '間に人のコミットがある'],
    [[dep, { ...REBUILD_COMMIT, author: { login: 'someone' } }], '書いたのが人'],
    [[dep, { ...REBUILD_COMMIT, committer: { login: 'someone' } }], '人が直して積みなおした'],
    [[dep, { ...REBUILD_COMMIT, commit: { message: 'chore: 配るファイルを作り直す' } }], '追いつきを続けさせる印が無い'],
  ];
  for (const [commits, why] of table) {
    const r = rebuilt({ commits });
    assert.equal(r.action, 'attention', why);
    assert.match(r.reason, /Dependabot 以外のコミットが乗っている/, why);
  }
});

test('作り直しのコミットが無いのに配るファイルが変わっていたら、認めるアプリでもマージしない', () => {
  const r = rebuilt({ commits: [{ author: { login: DEPENDABOT } }], rebuiltFiles: [] });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /想定外のファイルを変えている（sw\.js、vendor\/sweetalert2\.js）/);
  /* 作り直しのコミットが乗っていても、Dependabot のほうが別のファイルを変えていれば入れない */
  const both = rebuilt({ files: [{ filename: 'package.json' }, { filename: 'app.html' }, ...REBUILT_FILES] });
  assert.equal(both.action, 'attention');
  assert.match(both.reason, /想定外のファイルを変えている（app\.html）/);
});

test('作り直しが足された PR でも、ほかの条件は 1 つもゆるめない', () => {
  const major = { title: 'chore(deps): bump vite from 7.3.1 to 8.0.0', body: 'Bumps [vite](https://github.com/vitejs/vite) from 7.3.1 to 8.0.0.\n' };
  assert.match(rebuilt({}, major).reason, /npm のメジャー更新/);
  assert.deepEqual(rebuilt({ ci: { state: 'red', failing: ['check: failure'] } }), { action: 'attention', reason: 'CI が赤い（check: failure）' });
  /* 積んだばかりでも、作り直したあとの赤は待たない（もう足されているので、待っても緑にならない） */
  assert.equal(rebuilt({ ci: { state: 'red', failing: ['check: failure'] }, headAt: minutesAgo(2) }).action, 'attention');
  assert.equal(rebuilt({ ci: { state: 'pending', failing: [] } }).action, 'wait');
  assert.equal(rebuilt({ behindBy: 2 }).action, 'rebase');
  assert.equal(rebuilt({ isSelf: true }).action, 'attention');
  assert.equal(rebuilt({}, { labels: [{ name: 'hold' }] }).action, 'skip');
});

test('作り直したファイルが足されるまでのあいだは、CI が赤くても待つ。10 分たっても足されなければ知らせる', () => {
  const before = { commits: [{ author: { login: DEPENDABOT } }], files: [{ filename: 'package.json' }, { filename: 'package-lock.json' }], changedFiles: 2, rebuiltFiles: [] };
  const red = { ci: { state: 'red', failing: ['check: failure'] } };
  assert.deepEqual(rebuilt({ ...before, ...red, headAt: minutesAgo(2) }), {
    action: 'wait', reason: '作り直したファイルが足されるのを待っている', retry: true,
  });
  assert.match(rebuilt({ ...before, ...red, headAt: minutesAgo(11) }).reason, /CI が赤い/);
  /* 14 日たっても入っていない PR は、積みなおした直後でも待たずに知らせる */
  assert.match(rebuilt({ ...before, ...red, headAt: minutesAgo(2) }, { created_at: daysAgo(STALE_DAYS) }).reason, /CI が赤い/);
  /* 作り直しが動かない PR・アプリでは、赤はすぐ知らせる */
  assert.match(rebuilt({ ...before, ...red, rebuiltPlaces: [], headAt: minutesAgo(2) }).reason, /CI が赤い/);
  const actions = { title: SINGLE_ACTION.title, body: SINGLE_ACTION.body, head: { ref: 'dependabot/github_actions/actions/deploy-pages-5', sha: 'x' } };
  assert.match(rebuilt({ ...before, ...red, files: [{ filename: '.github/workflows/ci.yml' }], changedFiles: 1, headAt: minutesAgo(2) }, actions).reason, /CI が赤い/);
  /* 部品が配るファイルに入っていなければ、作り直しは足されない。CI は初めから緑なので、いままでどおり入る */
  assert.equal(rebuilt(before).action, 'merge');
});

test('作り直したあとの CI が始まっていなければ、10 分だけ待ち、そのあとは知らせる（待っても始まらない）', () => {
  const none = { ci: { state: 'none', failing: [] } };
  const soon = rebuilt({ ...none, headAt: minutesAgo(1) });
  assert.deepEqual([soon.action, soon.retry], ['wait', true]);
  const late = rebuilt({ ...none, headAt: minutesAgo(11) });
  assert.equal(late.action, 'attention');
  assert.match(late.reason, /作り直したあとの CI が走っていない/);
});

test('変えたファイルの一覧を読みきれていなければ、マージしない（一覧は 100 個ずつしか返らない）', () => {
  const r = rebuilt({ changedFiles: 101 });
  assert.equal(r.action, 'attention');
  assert.match(r.reason, /101 個のうち 4 個しか読めない/);
  assert.match(rebuilt({ rebuiltFiles: [] }).reason, /作り直しのコミットが変えたファイルを読めない/);
});

test('作り直しを認めるアプリは台帳に在り、置き場は直下のフォルダーかファイルで、広すぎない', () => {
  const ledger = JSON.parse(fs.readFileSync(path.join(HERE, 'distribution.json'), 'utf8'));
  const repos = fleetRepos(ledger);
  for (const [repo, places] of Object.entries(REBUILT_PLACES)) {
    assert.ok(repos.includes(repo), `${repo} は台帳に無い（名前が変わっていないか）`);
    assert.ok(places.length > 0, repo);
    for (const p of places) assert.match(p, /^[\w-]+\/$|^[\w-]+\.\w+$/, `${repo}: ${p}`);
    for (const f of ['package.json', 'package-lock.json', '.github/workflows/ci.yml', 'index.html', 'src/app.js', 'Code.gs', 'CLAUDE.md']) {
      assert.equal(inPlaces(f, places), false, `${repo}: ${f}`);
    }
  }
});

/** 先頭のコミットが変わっていく、Lite の Dependabot の PR。night[n] が n 回目に見たときの姿 */
function liteNight(night, repo = LITE) {
  const at = `/repos/GIGAyama/${repo}`;
  let n = 0;
  let asked = null;
  const now = () => night[Math.min(n, night.length - 1)];
  const dep = (sha, date) => ({ sha, author: { login: DEPENDABOT }, committer: { login: 'web-flow' }, commit: { author: { name: DEPENDABOT }, committer: { date }, message: GROUPED.title } });
  const bot = (sha, date) => ({ sha, ...REBUILD_COMMIT, commit: { ...REBUILD_COMMIT.commit, committer: { date } } });
  const routes = {
    [`GET ${at}`]: [200, { archived: false, default_branch: 'main', allow_merge_commit: true }],
    [`GET ${at}/pulls`]: () => [200, [{
      number: 90, title: GROUPED.title, body: GROUPED.body, html_url: 'u', user: { login: DEPENDABOT },
      labels: [], draft: false, created_at: daysAgo(1), head: { sha: now().sha, ref: 'dependabot/npm_and_yarn/npm-minor-patch-1' },
    }]],
    [`GET ${at}/pulls/90`]: () => [200, { mergeable: true, mergeable_state: 'clean', changed_files: now().changed ?? (now().rebuilt ? 4 : 2) }],
    [`GET ${at}/pulls/90/commits`]: () => [200, now().rebuilt ? [dep('dep', now().at), bot(now().sha, now().at)] : [dep(now().sha, now().at)]],
    [`GET ${at}/pulls/90/files`]: () => [200, [{ filename: 'package-lock.json' }, { filename: 'package.json' }, ...(now().rebuilt ? REBUILT_FILES : [])]],
    [`GET ${at}/issues/90/comments`]: () => [200, asked ? [{ body: '@dependabot rebase', created_at: asked, user: { login: 'GIGAyama' } }] : []],
    [`POST ${at}/issues/90/comments`]: () => { asked = NOW.toISOString(); return [201, { id: 1 }]; },
    [`PUT ${at}/pulls/90/merge`]: [200, { merged: true }],
  };
  for (const s of night) {
    routes[`GET ${at}/commits/${s.sha}`] = [200, { sha: s.sha, files: REBUILT_FILES }];
    routes[`GET ${at}/commits/${s.sha}/check-runs`] = () => [200, { check_runs: now().checks.map((conclusion) => ({ name: 'check', status: 'completed', conclusion })) }];
    routes[`GET ${at}/commits/${s.sha}/status`] = [200, { state: 'pending', statuses: [] }];
    routes[`GET ${at}/compare/main...${s.sha}`] = () => [200, { behind_by: now().behind ?? 0 }];
  }
  const gh = fakeGitHub(routes);
  const t = fakeTime();
  const seen = [];
  const look = async () => {
    const rows = await inspectRepo('GIGAyama', repo, { isSelf: false, dryRun: false, me: null, now: new Date(NOW.getTime() + t.clock()) });
    seen.push(`${rows[0].action}: ${rows[0].reason}`);
    n++;
    return rows;
  };
  return { look, t, seen, gh };
}
const after = (seconds) => new Date(NOW.getTime() + seconds * 1e3).toISOString();

test('Lite の PR が遅れていても、追いつき → 作り直し → CI のやり直しを待って、同じ回のうちに入れる', async () => {
  const { look, t, seen, gh } = liteNight([
    { sha: 'old1', rebuilt: true, at: daysAgo(1), checks: ['success'], behind: 2 },  // 追いつきを頼む
    { sha: 'old1', rebuilt: true, at: daysAgo(1), checks: ['success'], behind: 2 },  // まだ積みなおしていない
    { sha: 'new1', rebuilt: false, at: after(150), checks: ['failure'] },           // 積みなおした。作り直しはまだなので赤い
    { sha: 'new2', rebuilt: true, at: after(230), checks: [] },                     // 作り直しが足された。CI はこれから
    { sha: 'new2', rebuilt: true, at: after(230), checks: ['success'] },            // 緑になった
  ]);
  try {
    const out = await catchUp(await look(), look, { ...t, waitMs: 30 * 60e3, pollMs: 90e3 });
    assert.deepEqual(seen, [
      'rebase: main より 2 コミット遅れている',
      'wait: main に追いつくのを待っている（rebase は頼んである）',
      'wait: 作り直したファイルが足されるのを待っている',
      'wait: CI が走っていない',
      'merge: vite 7.1.0 → 7.2.1、globals 17.13.0 → 17.14.0（作り直したファイル 2 個を含む）',
    ]);
    assert.deepEqual(out.map((r) => [r.repo, r.number, r.action, r.done]), [[LITE, 90, 'merge', 'マージ済み']]);
    const writes = gh.calls.filter((c) => c.method !== 'GET');
    assert.deepEqual(writes.map((w) => `${w.method} ${w.path}`), [
      `POST /repos/GIGAyama/${LITE}/issues/90/comments`, `PUT /repos/GIGAyama/${LITE}/pulls/90/merge`,
    ]);
    /* 入れるのは、作り直したあとの先頭 */
    assert.equal(writes[1].body.sha, 'new2');
  } finally { gh.restore(); }
});

test('作り直しが最後まで足されなければ、待つのをやめて「CI が赤い」と知らせる', async () => {
  const { look, t, seen, gh } = liteNight([{ sha: 'new1', rebuilt: false, at: NOW.toISOString(), checks: ['failure'] }]);
  try {
    const out = await catchUp(await look(), look, { ...t, waitMs: 30 * 60e3, pollMs: 90e3 });
    assert.equal(seen[0], 'wait: 作り直したファイルが足されるのを待っている');
    assert.deepEqual(out.map((r) => [r.action, r.reason]), [['attention', 'CI が赤い（check: failure）']]);
    assert.ok(t.clock() <= 12 * 60e3, '10 分をすぎたら、上限まで待たない');
    assert.deepEqual(gh.calls.filter((c) => c.method !== 'GET'), []);
  } finally { gh.restore(); }
});

test('作り直しを認めていないアプリでは、同じ形のコミットが乗っていても入れない', async () => {
  const { look, gh } = liteNight([{ sha: 'new2', rebuilt: true, at: daysAgo(1), checks: ['success'] }], 'Typa');
  try {
    const rows = await look();
    assert.equal(rows[0].action, 'attention');
    assert.match(rows[0].reason, /Dependabot 以外のコミットが乗っている/);
    assert.deepEqual(gh.calls.filter((c) => c.method !== 'GET'), []);
  } finally { gh.restore(); }
});

test('GitHub が数えたファイルの数と、読めた数が合わない PR は、入れずに知らせる', async () => {
  const { look, gh } = liteNight([{ sha: 'new2', rebuilt: true, at: daysAgo(1), checks: ['success'], changed: 104 }]);
  try {
    const rows = await look();
    assert.equal(rows[0].action, 'attention');
    assert.match(rows[0].reason, /104 個のうち 4 個しか読めない/);
    assert.deepEqual(gh.calls.filter((c) => c.method !== 'GET'), []);
  } finally { gh.restore(); }
});
