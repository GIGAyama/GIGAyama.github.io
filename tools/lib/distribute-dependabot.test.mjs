import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEPENDABOT_ACTIONS, DEPENDABOT_NPM, dependabotFacts, hasDependencies, pickDependabot, watchesNpm,
} from './distribute-dependabot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STANDARDS = path.resolve(HERE, '../../standards');

/** 偽のファイル木。{ '相対パス': '中身' } */
function fsLike(files) {
  const abs = (p) => path.join('/repo', p);
  const map = new Map(Object.entries(files).map(([k, v]) => [abs(k), v]));
  return {
    exists: (p) => map.has(p),
    read: (p) => { if (!map.has(p)) throw new Error('ENOENT'); return map.get(p); },
    join: path.join,
  };
}
const pick = (files) => pickDependabot(dependabotFacts('/repo', fsLike(files)));

const NPM_AND_ACTIONS = 'version: 2\nupdates:\n  - package-ecosystem: "npm"\n    directory: "/"\n  - package-ecosystem: github-actions\n';
const ACTIONS_ONLY = 'version: 2\nupdates:\n  # npm は見ない（vendor_*.html を作っているため）\n  - package-ecosystem: github-actions\n';
const PKG = JSON.stringify({ devDependencies: { vite: '^7.0.0' } });

test('いまの設定が npm を見ていれば、npm 版を配る', () => {
  assert.equal(pick({ '.github/dependabot.yml': NPM_AND_ACTIONS, 'package.json': PKG }), DEPENDABOT_NPM);
});

test('いまの設定が npm を見ていなければ、その判断を覆さない（Actions だけ）', () => {
  assert.equal(pick({ '.github/dependabot.yml': ACTIONS_ONLY, 'package.json': PKG }), DEPENDABOT_ACTIONS);
});

test('コメントの中の npm は、npm を見ていることにしない', () => {
  assert.equal(watchesNpm('# - package-ecosystem: npm\n  - package-ecosystem: github-actions\n'), false);
  assert.equal(watchesNpm("  - package-ecosystem: 'npm'   # 依存も見る\n"), true);
});

test('設定が無いときは、依存があって生成物を持たないときだけ npm 版', () => {
  assert.equal(pick({ 'package.json': PKG }), DEPENDABOT_NPM);
  assert.equal(pick({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }), DEPENDABOT_ACTIONS);
});

test('依存から作った生成物をコミットしているなら、設定が無くても Actions だけ（版だけ上げる PR は必ず赤い）', () => {
  for (const tool of ['tools/vendor/build-vendor.mjs', 'tools/vendor/verify-generated.mjs', 'scripts/check-generated.mjs']) {
    assert.equal(pick({ 'package.json': PKG, [tool]: '' }), DEPENDABOT_ACTIONS, tool);
  }
});

test('package.json が無ければ、どの場合も Actions だけ', () => {
  assert.equal(pick({}), DEPENDABOT_ACTIONS);
  assert.equal(pick({ '.github/dependabot.yml': NPM_AND_ACTIONS }), DEPENDABOT_ACTIONS);
});

test('読めない package.json は「無い」と同じに扱う（壊れたものに npm を向けない）', () => {
  assert.equal(pick({ 'package.json': '{ 壊れている' }), DEPENDABOT_ACTIONS);
  assert.equal(hasDependencies(null), false);
});

/* ── 正本そのもの ──────────────────────────────────────
   ポータルには YAML の読み手を入れていない（package.json を持たない方針）。
   字面で、束ねる・メジャーを分ける・寝かせる、の 3 つが書いてあるかを見る。 */
const read = (rel) => fs.readFileSync(path.join(STANDARDS, rel), 'utf8');
const lines = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('2 本の正本が在り、どちらも Actions を見る', () => {
  for (const rel of [DEPENDABOT_NPM, DEPENDABOT_ACTIONS]) {
    assert.match(lines(read(rel)), /^\s*- package-ecosystem: github-actions$/m, rel);
    assert.match(lines(read(rel)), /^version: 2$/m, rel);
  }
  assert.equal(watchesNpm(read(DEPENDABOT_NPM)), true);
  assert.equal(watchesNpm(read(DEPENDABOT_ACTIONS)), false);
});

test('どの見はりも、束ねて（groups）・7 日寝かせる（cooldown）', () => {
  for (const rel of [DEPENDABOT_NPM, DEPENDABOT_ACTIONS]) {
    const body = lines(read(rel));
    const ecosystems = (body.match(/^\s*- package-ecosystem:/gm) || []).length;
    assert.equal((body.match(/^\s+groups:$/gm) || []).length, ecosystems, `${rel}: groups の無い見はりがあります`);
    assert.equal((body.match(/^\s+default-days: 7$/gm) || []).length, ecosystems, `${rel}: cooldown の無い見はりがあります`);
  }
});

test('npm のメジャー更新は受け取らない。Actions のメジャー更新は別の 1 本に束ねる', () => {
  const npm = lines(read(DEPENDABOT_NPM));
  assert.match(npm, /update-types: \["version-update:semver-major"\]/);
  for (const rel of [DEPENDABOT_NPM, DEPENDABOT_ACTIONS]) {
    const body = lines(read(rel));
    assert.match(body, /actions-major:\n\s+patterns: \["\*"\]\n\s+update-types: \[major\]/, rel);
    assert.match(body, /actions-minor-patch:\n\s+patterns: \["\*"\]\n\s+update-types: \[minor, patch\]/, rel);
  }
});
