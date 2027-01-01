/**
 * 画面写真の控えを作る道具（tools/build-article-images.py）のテスト。
 *
 * 朝の流れの中で、だれも見ていないときに走る。写真 1 枚のつまずきで残りを
 * 作らなくなると、その 1 枚のために全部のマニュアルが待つ。反対に、失敗を
 * 黙って通すと、欠けた写真のまま「そろっています」と言う。
 *
 * 取りに行く先は偽物（tools/fake/sitecustomize.py）。外へは 1 回もつながない。
 */
import { test as anyTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canDraw, ROOT } from './fake/portal.mjs';

const test = canDraw ? anyTest : anyTest.skip;

/** files は「アプリのリポジトリに在る写真」、needs は「控えの要る写真」 */
function sandbox(files, needs = Object.keys(files)) {
  const dir = mkdtempSync(join(tmpdir(), 'copies-'));
  const out = join(dir, 'assets/manual/qalc');
  for (const d of ['tools', 'data', 'apps/qalc/manual']) mkdirSync(join(dir, d), { recursive: true });
  cpSync(join(ROOT, 'tools/build-article-images.py'), join(dir, 'tools/build-article-images.py'));
  writeFileSync(join(dir, 'data/manual-images.json'), JSON.stringify({ apps: { qalc: { repo: 'Qalc',
    images: needs.map((name) => `https://raw.githubusercontent.com/GIGAyama/Qalc/HEAD/${name}`) } } }));
  const env = { ...process.env, FAKE_WORLD: join(dir, 'world.json'),
    PYTHONPATH: [join(ROOT, 'tools/fake'), process.env.PYTHONPATH].filter(Boolean).join(':'), PYTHONDONTWRITEBYTECODE: '1' };
  return {
    dir, out,
    make(world = {}, ...args) {
      writeFileSync(env.FAKE_WORLD, JSON.stringify({ repos: { Qalc: { files } }, ...world }));
      const done = spawnSync('python3', ['tools/build-article-images.py', '--kind', 'manual', ...args],
        { cwd: dir, env, encoding: 'utf8' });
      return { code: done.status, out: done.stdout + done.stderr };
    },
    copies: () => (existsSync(out) ? readdirSync(out).filter((f) => !f.startsWith('.')).sort() : []),
    forget: () => rmSync(dir, { recursive: true, force: true }),
  };
}
const inSandbox = (files, needs, check) => () => {
  const box = sandbox(files, needs);
  try { check(box); } finally { box.forget(); }
};

test('WebP の控えを作り、2 回めは作り直さない', inSandbox({ 'a.png': 30, '絵 1.png': 40 }, undefined, (box) => {
  assert.equal(box.make().code, 0);
  assert.deepEqual(box.copies(), ['a.webp', '絵 1.webp'], '日本語や空白の入った名前でも作れる');
  assert.equal(readFileSync(join(box.out, 'a.webp')).subarray(8, 12).toString(), 'WEBP');
  assert.match(box.make().out, /新しく 0 枚 \/ そのまま 2 枚/);
}));

test('1 枚だめでも、残りは作る。わけと、アプリに置いた名前を言う', inSandbox(
  { 'a.png': 30, 'kowareta.png': 'これは画像ではない', 'z.png': 30 }, ['a.png', 'kowareta.png', 'nai.png', 'z.png'], (box) => {
    const done = box.make();
    assert.equal(done.code, 3, done.out);
    assert.deepEqual(box.copies(), ['a.webp', 'z.webp'], '書きかけ（.part）も残さない');
    assert.match(done.out, /^❌ .*（qalc）: kowareta\.png … 写真として読めませんでした/m);
    assert.match(done.out, /^❌ .*（qalc）: nai\.png … アプリのリポジトリに、その名前の写真がありません/m);
  }));

test('GitHub が答えないときは、在る控えを使いつづけ、無いものだけをやり残しにする', inSandbox(
  { 'a.png': 30, 'b.png': 30 }, undefined, (box) => {
    box.make();
    rmSync(join(box.out, 'b.webp'));
    const done = box.make({ down: true });
    assert.equal(done.code, 3);
    assert.deepEqual(box.copies(), ['a.webp']);
    assert.match(done.out, /b\.png … GitHub が答えませんでした.*次の回にもう一度/);
    assert.doesNotMatch(done.out, /❌.*a\.png/, '控えが在るのに騒がない');
  }));

test('いつの控えか分からなくなったら、作り直す', inSandbox({ 'a.png': 30 }, undefined, (box) => {
  box.make();
  rmSync(join(box.out, '.sources.json'));
  assert.match(box.make().out, /新しく 1 枚/);
}));

test('点検（--check）は、ページが指す控えが在るかだけを見る。外へは聞かない', inSandbox({ 'a.png': 30 }, undefined, (box) => {
  box.make();
  const page = join(box.dir, 'apps/qalc/manual/index.html');
  writeFileSync(page, '<img src="/assets/manual/qalc/a.webp">');
  assert.equal(box.make({ down: true }, '--check').code, 0, 'GitHub が落ちていても、点検は通る');
  writeFileSync(page, '<img src="/assets/manual/qalc/a.webp"><img src="/assets/manual/qalc/b.webp">');
  const lacking = box.make({ down: true }, '--check');
  assert.equal(lacking.code, 1);
  assert.match(lacking.out, /qalc\/b\.webp/);
}));
