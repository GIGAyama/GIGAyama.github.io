/**
 * 「AI の使いかた」の節。学校が導入を決める材料なので、
 * 欠けたまま出ることと、書いていないのに何か出ることの両方を止める。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AI_CHIP_LABEL, AI_FIELDS, AI_WHO_LABEL, aiProblems, aiSection } from './ai-use.mjs';
import { articlePage } from './article-page.mjs';
import { renderArticle } from './article-md.mjs';
import { schoolSection } from './manual-page.mjs';

const AI = {
  who: 'teacher', model: 'gemini-3.5-flash', where: '所見の下書き',
  sends: '児童が書いた文', holds: '氏名の欄', shown: '出ません',
};
const APP = {
  repo: 'Tameshi', name: 'ためし', slug: 'tameshi', category: 'tankyu', hosts: [],
  publishedAt: '2026-01-01', updatedAt: '2026-08-29', ai: AI,
};
const article = renderArticle('# 題\n\n## はじめに\n\nあれこれ。\n', { imageUrl: (t) => t });

test('そろっていれば、書いたことと年齢・問い合わせ先が全部出る', () => {
  const html = aiSection(APP);
  for (const [key, label] of AI_FIELDS) {
    assert.ok(html.includes(label), label);
    assert.ok(html.includes(AI[key]), key);
  }
  assert.ok(html.includes(AI_WHO_LABEL.teacher));
  assert.ok(html.includes('18 歳以上'));
  assert.ok(html.includes('href="https://tameshi.giga-school.com/privacy.html"'));
});

test('ai が無いアプリでは 1 文字も出さない（「使っていません」とも言わない）', () => {
  const { ai, ...none } = APP;
  assert.equal(aiSection(none), '');
  assert.deepEqual(aiProblems(none), []);
  const html = articlePage({ app: none, article });
  assert.ok(!html.includes('AI の使いかた'));
  for (const label of Object.values(AI_CHIP_LABEL)) assert.ok(!html.includes(label));
});

test('紹介ページでは、題の下の札と、本文のあとの節に出る', () => {
  const html = articlePage({ app: APP, article });
  assert.ok(html.includes(AI_CHIP_LABEL.teacher));
  assert.ok(html.indexOf('あれこれ') < html.indexOf('id="ai-title"'));
});

test('「学校で使うときは」の節には混ぜない（出どころが違う）', () => {
  assert.ok(!schoolSection(APP).includes('AI'));
});

test('欠けた項目・知らない値・終わった型番を見つける', () => {
  const bad = (over) => aiProblems({ ...APP, ai: { ...AI, ...over } });
  assert.deepEqual(bad({}), []);
  assert.equal(bad({ holds: '' }).length, 1);
  assert.equal(bad({ who: 'child' }).length, 1);
  assert.equal(bad({ who: 'toString' }).length, 1, '組み込みの名前を値と取り違えない');
  assert.equal(bad({ model: 'gemini-2.0-flash' }).length, 1);
  assert.equal(bad({ model: 'gemini-2.5-flash' }).length, 0);
  assert.equal(aiProblems({ ...APP, ai: null }).length, 1);
  assert.equal(aiSection({ ...APP, ai: { ...AI, holds: '' } }), '', '欠けたまま出さない');
});

test('端末の中で動く AI では、キーと年齢の決まりを出さない', () => {
  const html = aiSection({ ...APP, ai: { ...AI, place: 'device', model: '小さな AI' } });
  assert.ok(html.includes('端末の中だけで動きます'));
  assert.ok(!html.includes('Gemini API'));
  assert.ok(!html.includes('18 歳以上'));
  assert.equal(aiProblems({ ...APP, ai: { ...AI, place: 'cloud' } }).length, 1);
});

test('外の AI を使うアプリと、端末の中の AI のアプリを取り違えていない', () => {
  /* 端末の中だけと書いたアプリが Gemini へつなぐ宛先を持っていたら、説明がうそになる */
  const { items } = JSON.parse(readFileSync(new URL('../../data/apps.json', import.meta.url), 'utf8'));
  const bad = items.filter((a) => a.ai?.place === 'device'
    && (a.hosts?.includes('generativelanguage.googleapis.com') || /gemini/i.test(a.ai.model)));
  assert.deepEqual(bad.map((a) => a.slug), []);
});

test('タグをそのまま通さない', () => {
  const html = aiSection({ ...APP, ai: { ...AI, sends: '<script>x</script>' } });
  assert.ok(!html.includes('<script>'));
});

test('data/apps.json の ai に、書きまちがいも連絡先も無い', () => {
  const { items } = JSON.parse(readFileSync(new URL('../../data/apps.json', import.meta.url), 'utf8'));
  const withAi = items.filter((a) => a.ai);
  assert.ok(withAi.length > 0);
  assert.deepEqual(withAi.flatMap((a) => aiProblems(a).map((p) => `${a.slug}: ${p}`)), []);
  assert.ok(!/@[\w-]+\.\w/.test(JSON.stringify(withAi.map((a) => a.ai))), 'メールアドレスが入っている');
});
