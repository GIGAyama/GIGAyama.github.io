/**
 * 据え置きの帳面のテスト。
 *
 * ここが崩れると、つまずいた 1 本の行が台帳から落ちて、**ページは在るのに
 * どこからも辿れない**形になる。反対に、取り下げたものの行が残りつづけると、
 * 無いページへのリンクがサイト中に出る。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { heldList, whyOutside } from './held.mjs';

const BEFORE = ['a', 'b', 'c'].map((slug) => ({ slug, title: `前の ${slug}` }));

test('据え置いた行だけを前の日から運び、取り下げた行は運ばない', () => {
  const held = heldList('紹介記事', BEFORE);
  held.add('b', 'ビー', '取れませんでした');
  assert.deepEqual(held.carry([{ slug: 'a', title: '新しい a' }]),
    [{ slug: 'a', title: '新しい a' }, { slug: 'b', title: '前の b' }], 'c は取り下げられた');
});

test('1 本だけ組んだときは、見ていない行も残す', () => {
  const held = heldList('紹介記事', BEFORE);
  assert.deepEqual(held.carry([{ slug: 'b', title: '新しい b' }], true).map((r) => r.title), ['前の a', '新しい b', '前の c']);
});

test('まだ公開していないものを据え置いても、行は作らない', () => {
  const held = heldList('紹介記事', BEFORE);
  held.add('z', 'ゼット', '足りません');
  assert.ok(!held.carry([]).some((r) => r.slug === 'z'));
  assert.match(held.lines()[0], /^❌ 紹介記事「ゼット」（z）: 足りません。公開ずみのページはまだありません$/);
});

test('同じわけは 1 行にまとめ、ちがうわけは分ける', () => {
  const held = heldList('紹介記事', BEFORE);
  held.add('a', 'エー', 'GitHub が答えませんでした');
  held.add('b', 'ビー', 'GitHub が答えませんでした');
  held.add('c', 'シー', '足りません');
  held.add('c', 'シー', 'あとから分かったわけ');
  assert.deepEqual(held.lines(), [
    '❌ 紹介記事 2 本（エー、ビー）: GitHub が答えませんでした。前の日のページのまま公開しています',
    '❌ 紹介記事「シー」（c）: 足りません。前の日のページのまま公開しています',
  ]);
});

test('外から読み込むページを見分け、何が足りないかを名前で言う', () => {
  const raw = (name) => `<img src="https://raw.githubusercontent.com/GIGAyama/Qalc/HEAD/docs/note/images/${name}">`;
  assert.equal(whyOutside('<img src="/assets/a.webp"><img src="https://qalc.giga-school.com/a.png">'
    + '<a href="https://note.com/x">外へのリンクは、読み込みではない</a>'), '');
  assert.match(whyOutside(raw('05.png')), /^画面写真 1 枚の控えがありません（05\.png）$/);
  assert.match(whyOutside(['1', '2', '3', '4', '5', '6'].map(raw).join('')), /6 枚.*（1、2、3、4 ほか 2 枚）/);
  assert.match(whyOutside('<img src="https://i.imgur.com/x.png">'), /外のサイトから直接読んでいます（i\.imgur\.com）/);
  assert.match(whyOutside('<img src="//i.imgur.com/x.png">'), /i\.imgur\.com/, 'https: を省いた形も見逃さない');
});
