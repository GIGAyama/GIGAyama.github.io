/**
 * assets/ の、ブラウザが何も言わない壊れ方を見る。
 *
 * どれも 2027-01-01 に見つかった。エラーは 1 つも出ず、画面を見ても「こういうものか」で
 * 通ってしまうので、だれも気づかないまま公開されていた。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

/* ---------- style.css：決めていない変数 ----------
 * 在りもしない --r-2 と --r-3 を使っている行が 7 つあった（正しくは --r-md と --r-lg）。
 * 決めていない変数を使うと、その 1 行がまるごと効かなくなる。フィルタリングの表などの
 * 角が、ずっと四角かった。予備の値がある var(--x, 値) は、決めていなくても効くので見ない */

/** 決めていない変数を、使っている行の番号つきで返す。others は、変数を決めることがあるほかの中身 */
function undefinedVars(css, others = '') {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const defined = new Set([...`${code}\n${others}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  return [...code.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)]
    .filter((m) => !defined.has(m[1]))
    .map((m) => `${code.slice(0, m.index).split('\n').length} 行目の ${m[1]}`);
}

test('style.css が使っている変数は、ぜんぶ決めてある', () => {
  const css = read('assets/style.css');
  assert.ok(css.match(/var\(/g)?.length > 100, '変数を使っている行が見つかりません（見る場所が違う）');
  /* --cat（分類の色）は、カードごとに HTML の style="" で決めている */
  assert.deepEqual(undefinedVars(css, read('index.html')), []);
});

test('決めていない変数を、行の番号つきで名指しする（わざと書いたら拾う）', () => {
  const css = ':root { --r-md: 12px; }\n/* --r-2: 無い */\na { border-radius: var(--r-2); }\nb { border-radius: var(--r-md); color: var(--x, red); }';
  assert.deepEqual(undefinedVars(css), ['3 行目の --r-2']);
  assert.deepEqual(undefinedVars('a { color: var(--cat); }', '<p style="--cat: #123">'), []);
});

/* ---------- style.css：紙で切れるところ ----------
 * 画面では中だけ送れる箱も、紙では送れないので、箱から先が出てこない。印刷して配る
 * マニュアルの目次が、14 本とも途中で切れていた（22 章あるのに、9 章まで）。
 * 中だけ送る箱は、画面だけの決まり（@media screen）にするか、@media print でほどく */

/** 中だけ送れる箱のうち、紙でもそのまま残るものを返す */
function cutOnPaper(css) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const boxes = [];
  const undone = [];   // @media print で、ほどいたか消したもの
  const within = [];
  let from = 0;
  for (const { 0: mark, index } of code.matchAll(/[{};]/g)) {
    const text = code.slice(from, index).trim();
    from = index + 1;
    if (mark === '{') { within.push(text); continue; }
    const media = within.filter((w) => w.startsWith('@media')).join(' ');
    if (/^overflow(-\w+)?\s*:.*\b(auto|scroll)\b/.test(text) && !/\bscreen\b/.test(media)) boxes.push(within.at(-1));
    if (/^(overflow\s*:\s*visible|display\s*:\s*none)/.test(text) && /\bprint\b/.test(media)) {
      undone.push(...within.at(-1).split(',').map((s) => s.trim()));
    }
    if (mark === '}') within.pop();
  }
  assert.deepEqual(within, [], '波かっこが合っていません（最後まで読めていない）');
  return boxes.filter((box) => !undone.some((u) => box === u || box.startsWith(`${u}__`)));
}

test('紙に刷るとき、途中で切れる箱を残さない', () => {
  const css = read('assets/style.css');
  assert.ok(css.match(/overflow[-\w]*:\s*auto/g)?.length > 3, '中だけ送れる箱が見つかりません（見る場所が違う）');
  assert.deepEqual(cutOnPaper(css), []);
});

test('紙で切れる箱を名指しする（わざと書いたら拾う）', () => {
  assert.deepEqual(cutOnPaper('@media (max-width: 1099.98px) { .toc { max-block-size: 60vh; overflow-y: auto; } }'), ['.toc']);
  assert.deepEqual(cutOnPaper('@media screen and (max-width: 1099.98px) { .toc { overflow-y: auto; } }'), []);
  assert.deepEqual(cutOnPaper('pre { overflow-x: auto }\n@media print { .x, pre { overflow: visible; } }'), []);
  assert.deepEqual(cutOnPaper('.box__in { overflow: auto; }\n@media print { .box { display: none !important; } }'), []);
});

/* ---------- article.js：目次や検索から開いた章 ----------
 * 跳んだあとに上の写真が読み込まれて本文が下がり、紹介とマニュアルの 46 枚すべてで、
 * 開いた章が画面に出ていなかった。ここは偽の画面で、合わせ直す・やめるの決まりだけを見る */

/** 読むページを開く。scrolled に、画面の上へ合わせた見出しがたまっていく */
function open({ hash = '', visit = 'navigate' } = {}) {
  const scrolled = [];
  const heard = {};
  const location = { hash };
  vm.runInNewContext(read('assets/article.js'), {
    location,
    performance: { getEntriesByType: () => [{ type: visit }] },
    setTimeout: (run, wait, ...given) => run(...given),
    document: {
      querySelectorAll: () => [],
      getElementById: (id) => ({ scrollIntoView: () => scrolled.push(id) }),
      addEventListener: (type, listener) => { heard[type] = listener; },
    },
  });
  return { scrolled, location, happen: (type, event) => heard[type](event) };
}

test('章を開いたら、写真が入るたびに、その見出しへ合わせ直す', () => {
  const page = open({ hash: '#s-3' });
  page.happen('load');
  assert.deepEqual(page.scrolled, ['s-3', 's-3']);
});

test('目次を押したときも、同じように合わせ直す', () => {
  const page = open();
  page.location.hash = '#s-5';
  page.happen('click', { target: { closest: () => ({ hash: '#s-5' }) } });
  page.happen('load');
  assert.deepEqual(page.scrolled, ['s-5', 's-5']);
});

test('読む人が自分で動かしたら、もう引きもどさない', () => {
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    const page = open({ hash: '#s-3' });
    page.happen(type);
    page.happen('load');
    assert.deepEqual(page.scrolled, ['s-3'], type);
  }
});

test('「戻る」と読み直しでは、ブラウザが戻した場所のままにする', () => {
  for (const visit of ['back_forward', 'reload']) {
    const page = open({ hash: '#s-3', visit });
    page.happen('load');
    assert.deepEqual(page.scrolled, [], visit);
  }
});
