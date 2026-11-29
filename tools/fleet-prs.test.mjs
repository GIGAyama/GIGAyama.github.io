import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEPENDABOT, STALE_DAYS, bumpKind, ciState, decide, fileAllowed, inspectRepo, parseUpdates, statedCount, summarize,
  updatesFromFiles,
} from './fleet-prs.mjs';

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
