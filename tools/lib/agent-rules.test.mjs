import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_RULE_FILES, RULES_IMPORT_LINE } from './agent-rules.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const chars = (s) => [...s].length;
const CORE = 'standards/agents/rules/gigaschool-standards.md';
const OPS = 'standards/agents/rules/gigaschool-operations.md';
const CLAUDE = 'standards/agents/CLAUDE.md';

/* ── いつも読む指示を、太らせない ─────────────────────────────
 *
 * 2026-11-29 に数えたら、全リポジトリを付けたセッションでは CLAUDE.md と
 * そこから取りこむルールが 44 本ぶん読みこまれ、始まった時点で指示だけで
 * 約 25 万字あった。いつも読む側は原則だけにし、手順は別のファイルへ移した。
 * 上限は、そのとき（原則 2,118 字・CLAUDE.md 368 字）に少しの余白を足したもの。 */

const CORE_BUDGET = 2500;
const CLAUDE_BUDGET = 600;

test('配る 2 本の正本が実在する', () => {
  for (const [canonical] of AGENT_RULE_FILES) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'standards', canonical)), `standards/${canonical} がありません`);
  }
});

test('いつも読む原則は、上限の字数に収める（手順や説明は gigaschool-operations.md へ）', () => {
  const n = chars(read(CORE));
  assert.ok(n <= CORE_BUDGET,
    `${CORE} が ${n} 字あります（上限 ${CORE_BUDGET} 字）。44 本を付けたセッションでは、この字数が 44 回読みこまれます。`
    + '手順や説明は gigaschool-operations.md に置いてください。原則そのものを足すなら、理由を書いてから上限を見なおすこと');
  const m = chars(read(CLAUDE));
  assert.ok(m <= CLAUDE_BUDGET, `${CLAUDE} が ${m} 字あります（上限 ${CLAUDE_BUDGET} 字）。配る CLAUDE.md は取りこみの殻に留める`);
});

test('いつも読む側に、原則がそろっている（手順の側へ移していない）', () => {
  const core = read(CORE);
  for (const must of [
    'Zero External CDN', 'Service Worker', 'standards/', 'distribute.mjs',
    '48px', 'px の絶対値', 'ルビ', 'Zero Tolerance for PII', 'Local First',
    'docs/CHANGELOG.md', 'remind-changelog.mjs', 'announce-checks.mjs',
  ]) {
    assert.ok(core.includes(must), `${CORE} に「${must}」がありません`);
  }
});

test('いつも読む側から、手順のファイルを指している（コミットの前に読むと書いてある）', () => {
  const core = read(CORE);
  assert.ok(core.includes('.agents/rules/gigaschool-operations.md'), '手順のファイルへの道しるべがありません');
  assert.match(core, /コミットや PR の前に、一度読む/);
});

test('Claude Code が取りこむのは原則だけ（手順まで取りこむと、分けた意味が無くなる）', () => {
  const claude = read(CLAUDE);
  assert.ok(claude.includes(RULES_IMPORT_LINE), `${CLAUDE} に取りこみの行がありません`);
  for (const file of [CLAUDE, CORE]) {
    assert.doesNotMatch(read(file), /@\.agents\/rules\/gigaschool-operations/, `${file} が手順のファイルを @ で取りこんでいます`);
  }
});

test('手順のファイルに、移した手順の全文がある（Antigravity は hook が無いので、これが担保）', () => {
  const ops = read(OPS);
  for (const must of [
    'npm run check', 'tools/build-sw.mjs --check', '`--check` を持たない', '直し終わってから',
    'check-drift.mjs', '`--standards` は必須', '## YYYY-MM-DD', 'lint-changelog.mjs',
    'コミットの題', 'あとでまとめて書かない', 'Antigravity には hook が無い',
  ]) {
    assert.ok(ops.includes(must), `${OPS} に「${must}」がありません`);
  }
});

test('ポータルの .agents/rules/ にも 2 本とも置いてある（正本へのリンク）', () => {
  /* ポータルで作業する Antigravity も .agents/rules/ を読む。写しではなくリンクにしてある */
  for (const [canonical, local] of AGENT_RULE_FILES) {
    const p = path.join(REPO_ROOT, local);
    assert.ok(fs.lstatSync(p).isSymbolicLink(), `${local} が正本へのリンクではありません`);
    assert.equal(fs.realpathSync(p), fs.realpathSync(path.join(REPO_ROOT, 'standards', canonical)));
  }
});

test('配る側と照合する側が、同じ表を使っている', () => {
  /* 片方だけに足すと、配っているのに照合されない形に戻る（2026-08-29 の穴） */
  for (const tool of ['tools/distribute.mjs', 'tools/check-distribution.mjs']) {
    assert.match(read(tool), /AGENT_RULE_FILES/, `${tool} が tools/lib/agent-rules.mjs の表を使っていません`);
  }
});
