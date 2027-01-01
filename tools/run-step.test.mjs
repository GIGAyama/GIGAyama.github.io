/**
 * 朝の手順を 1 つずつ走らせる入れ物（tools/run-step.mjs）のテスト。
 *
 * ここの取り違えは、どちら向きでも困る。
 *   ・書きかけを残す   … 台帳だけ新しくてページが古い、という形が公開される
 *   ・戻しすぎる       … 前の手順が組み直したもの（まだコミットしていない）まで消える
 *   ・黙って続ける     … 更新できなかったことに、誰も気づけない
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url);

/** 道具を 1 本置いた、小さなリポジトリで試す */
function sandbox(tool) {
  const dir = mkdtempSync(join(tmpdir(), 'run-step-test-'));
  const temp = join(dir, '.temp');
  mkdirSync(join(dir, 'tools/lib'), { recursive: true });
  mkdirSync(temp);
  for (const f of ['tools/run-step.mjs', 'tools/lib/held.mjs', 'tools/check-no-external.mjs']) {
    cpSync(new URL(f, ROOT), join(dir, f));
  }
  writeFileSync(join(dir, 'tools/tool.mjs'),
    `import { readFileSync, rmSync, writeFileSync } from 'node:fs';\nimport { spawn } from 'node:child_process';\n${tool}\n`);
  for (const f of ['page.html', 'gone.html', 'ledger.json']) writeFileSync(join(dir, f), 'はじめ');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(dir, '.git/info/exclude'), '.temp\n');
  git('add', '-A');
  git('-c', 'user.name=x', '-c', 'user.email=x@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'はじめ');
  /* 前の手順が組み直したもの。まだコミットしていない */
  writeFileSync(join(dir, 'page.html'), '前の手順');
  writeFileSync(join(dir, 'new.html'), '前の手順');

  const { GITHUB_ACTIONS, ...env } = process.env;
  const notes = join(temp, 'stumbles.txt');
  return {
    run: (args, more = {}) => spawnSync(process.execPath, ['tools/run-step.mjs', ...args],
      { cwd: dir, encoding: 'utf8', env: { ...env, RUNNER_TEMP: temp, ...more } }),
    read: (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null),
    notes: () => (existsSync(notes) ? readFileSync(notes, 'utf8') : ''),
    git,
    forget: () => rmSync(dir, { recursive: true, force: true }),
  };
}
const inSandbox = (tool, check) => async () => {
  const box = sandbox(tool);
  try { await check(box); } finally { box.forget(); }
};

test('うまく終わったら、何も言わない', inSandbox(
  "writeFileSync('page.html', process.argv[2]);", (box) => {
    assert.equal(box.run(['tools/tool.mjs', 'この手順']).status, 0);
    assert.equal(box.read('page.html'), 'この手順', '引数が道具まで届くこと');
    assert.equal(box.notes(), '');
    assert.equal(box.run(['--report']).status, 0);
  }));

test('一部を据え置いた（3）ときは、書いたものを残して、わけを集める', inSandbox(
  "writeFileSync('page.html', 'この手順'); console.log('ふつうの行\\n❌ 紹介記事「A」: わけ'); process.exitCode = 3;", (box) => {
    assert.equal(box.run(['tools/tool.mjs']).status, 0, 'ここで赤くすると、残りの手順が全部飛ばされる');
    assert.equal(box.read('page.html'), 'この手順');
    assert.equal(box.notes(), '❌ 紹介記事「A」: わけ\n');
    const report = box.run(['--report']);
    assert.equal(report.status, 1, '公開したあとで赤くする');
    assert.match(report.stdout, /紹介記事「A」: わけ/);
  }));

test('わけを言わずに 3 で終わっても、黙って通さない', inSandbox('process.exitCode = 3;', (box) => {
  box.run(['tools/tool.mjs']);
  assert.match(box.notes(), /^❌ tools\/tool\.mjs にやり残しがあります/);
}));

test('途中で落ちたら、その手順が書いたものだけを捨てる', inSandbox(`
  writeFileSync('page.html', '書きかけ'); writeFileSync('ledger.json', '書きかけ');
  writeFileSync('half.html', '書きかけ'); rmSync('gone.html'); rmSync('new.html');
  throw new TypeError('わざと');`, (box) => {
  const before = box.git('status', '--porcelain');
  assert.equal(box.run(['tools/tool.mjs']).status, 0);
  assert.equal(box.read('page.html'), '前の手順', 'コミットの状態まで戻すと、前の手順のぶんが消える');
  assert.equal(box.read('new.html'), '前の手順');
  assert.equal(box.read('ledger.json'), 'はじめ');
  assert.equal(box.read('gone.html'), 'はじめ', '消したものも戻す');
  assert.equal(box.read('half.html'), null, '増えたものは消す');
  assert.equal(box.git('status', '--porcelain'), before, 'コミットの手順が見る索引には触らない');
  assert.match(box.notes(), /^❌ tools\/tool\.mjs が途中で止まりました（TypeError: わざと）/);
  assert.equal(box.run(['--report']).status, 1);
}));

test('固まった手順は、子や孫ごと止めて、次へ進む', inSandbox(`
  writeFileSync('page.html', '書きかけ');
  spawn(process.execPath, ['-e', "setTimeout(() => require('fs').writeFileSync('late.html', '孫'), 1500)"]);
  setInterval(() => {}, 1000);`, async (box) => {
  const at = Date.now();
  assert.equal(box.run(['tools/tool.mjs'], { STEP_LIMIT_MS: '700' }).status, 0);
  assert.ok(Date.now() - at < 1500, '持ち時間で切れていない');
  assert.match(box.notes(), /終わらなかった/);
  assert.equal(box.read('page.html'), '前の手順');
  await new Promise((done) => { setTimeout(done, 1200); });
  assert.equal(box.read('late.html'), null, '止めたはずの孫が、あとから書いている');
}));

test('公開の前の検査は、通らなければ止める。わけは残す', inSandbox(
  "console.log('  ok   よい\\n  FAIL わるい'); process.exitCode = Number(process.argv[2]);", (box) => {
    assert.equal(box.run(['--gate', 'tools/tool.mjs', '0']).status, 0);
    assert.equal(box.notes(), '');
    assert.equal(box.run(['--gate', 'tools/tool.mjs', '1']).status, 1);
    assert.match(box.notes(), /tools\/tool\.mjs）が通らなかったので、この回は何も公開していません\n\s+FAIL わるい/);
  }));

test('Actions の上では、赤い印のつく形で読み上げる', inSandbox("console.log('❌ A'); process.exitCode = 3;", (box) => {
  box.run(['tools/tool.mjs']);
  assert.match(box.run(['--report'], { GITHUB_ACTIONS: 'true' }).stdout, /^::error::A$/m);
}));
