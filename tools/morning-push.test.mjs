/**
 * 公開の直前に、人の直しとぶつかったときのテスト。
 *
 * 組み直しから push までの数分のあいだに人のマージが入ると、push が断られる。
 * この分かれ道は**ぶつかる日まで 1 回も通らない**ので、手で読んで合っていると
 * 思っていても、初めて動くのが本番になる。ワークフローに書いてある手順を、
 * 本物の git で走らせておく。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePortal, STEPS } from './fake/portal.mjs';

const portal = makePortal();
const { dir, git, commit, published } = portal;
const human = portal.clone('hito');
test.after(() => portal.forget());

const PUSH = STEPS.find((step) => step.run.includes('git push'));
const stampSw = (cwd) => execFileSync(process.execPath, ['tools/build-sw.mjs'], { cwd });

let turn = 0;
/** 人が先に main へ入れて、そのあとで朝の流れが公開しようとする */
function collide({ theirs, ours }) {
  git(human, 'pull', '-q');
  git(dir, 'fetch', '-q');
  git(dir, 'reset', '-q', '--hard', 'origin/main');
  theirs(human);
  commit(human, '人の直し');
  git(human, 'push', '-q');
  ours(dir);

  const temp = join(portal.box, `run-${turn += 1}`);
  mkdirSync(temp);
  const done = portal.run(PUSH, { RUNNER_TEMP: temp });
  const notes = join(temp, 'stumbles.txt');
  return { ...done, log: done.stdout + done.stderr, notes: existsSync(notes) ? readFileSync(notes, 'utf8') : '' };
}
const add = (file, text) => (cwd) => appendFileSync(join(cwd, file), text);

test('別のファイルなら、載せ直して両方を公開する', () => {
  const done = collide({ theirs: add('README.md', '\n人\n'), ours: add('feed.xml', '<!-- 朝 -->\n') });
  assert.equal(done.status, 0, done.log);
  assert.match(published('README.md'), /\n人\n$/);
  assert.match(published('feed.xml'), /<!-- 朝 -->\n$/);
});

test('版（sw.js）だけがぶつかったら、合わさった中身で刻み直して公開する', () => {
  const done = collide({
    theirs: (cwd) => { add('assets/style.css', '\n/* 人 */\n')(cwd); stampSw(cwd); },
    ours: (cwd) => { add('index.html', '<!-- 朝 -->\n')(cwd); stampSw(cwd); },
  });
  assert.equal(done.status, 0, done.log);
  assert.match(published('assets/style.css'), /人/);
  assert.match(published('index.html'), /朝/);
  assert.equal(readFileSync(join(dir, 'sw.js'), 'utf8'), published('sw.js'));
  execFileSync(process.execPath, ['tools/build-sw.mjs', '--check'], { cwd: dir });     // ずれていれば落ちる
});

test('同じファイルなら、どちらも消さずに止めて、わけを残す', () => {
  const first = (text) => (cwd) => {
    const path = join(cwd, 'feed.xml');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^.*\n/, `${text}\n`));
  };
  for (const more of [() => {}, stampSw]) {
    const done = collide({
      theirs: (cwd) => { first(`人の ${turn} 行`)(cwd); add('assets/style.css', '/* 人 */\n')(cwd); more(cwd); },
      ours: (cwd) => { first(`朝の ${turn} 行`)(cwd); add('index.html', '<!-- 朝 -->\n')(cwd); more(cwd); },
    });
    assert.equal(done.status, 1, done.log);
    assert.match(published('feed.xml'), /^人の \d 行/, '人の直しを上書きしない');
    assert.match(done.notes, /^❌ .*ぶつかりました/);
    assert.ok(!existsSync(join(dir, '.git/rebase-merge')), '載せ直しの途中で放り出さない');
  }
});
