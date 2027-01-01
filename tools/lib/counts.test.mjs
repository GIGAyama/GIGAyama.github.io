/**
 * 「◯ 本」の数え直しのテスト。本物の index.html と profile/index.html で試す。
 *
 * ここが崩れると、数字が 1 か所だけ古いまま残る（検査が止めて、全部の公開が止まる）か、
 * 年表の**過去の**本数まで、きょうの数に書き替わる。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardsOf } from './cards.mjs';
import { countPlaces, readCount, writeCounts } from './counts.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const apps = JSON.parse(read('data/apps.json')).items;
const articles = JSON.parse(read('data/articles.json')).items;
const PAGES = ['index.html', 'profile/index.html'];

const now = { apps, articles, cards: cardsOf(read('index.html')) };
/* アプリ 2 本とツール 1 本と記事 1 本が増え、カードは算数の 1 枚が増えた、ということにする */
const later = {
  apps: [...apps, { kind: 'app' }, { kind: 'app' }, { kind: 'tool' }, { kind: 'app', hidden: true }],
  articles: [...articles, {}],
  cards: [...now.cards, { cat: 'sansu', uses: ['renshu'], grades: [1, 2] }],
};

test('いまの数で書いても、1 文字も変わらない', () => {
  for (const page of PAGES) assert.equal(writeCounts(page, read(page), countPlaces(now)), read(page), page);
});

test('増えた数が、書いてある場所ぜんぶに入る', () => {
  for (const page of PAGES) {
    const html = writeCounts(page, read(page), countPlaces(later));
    for (const place of countPlaces(later).filter((p) => p.page === page)) {
      assert.equal(readCount(html, place), place.want, `${page}：${place.where}`);
    }
    assert.equal(writeCounts(page, html, countPlaces(later)), html, '2 回書いても同じ');
    assert.equal(writeCounts(page, html, countPlaces(now)), read(page), '戻せば元どおり（ほかの字に触っていない）');
  }
});

test('年表の過去の本数は、書き替えない', () => {
  /* 過去の段だけを取り出して比べる。「いま」の段より前が、そのときの事実 */
  const past = (html) => html.split('<p class="profile-step__when">')
    .filter((step) => step.includes('profile-step__count') && !step.startsWith('いま')).join('');
  const html = read('profile/index.html');
  assert.match(past(html), /\d+ 本/, '過去の段が見つからない');
  assert.equal(past(writeCounts('profile/index.html', html, countPlaces(later))), past(html));
});

test('書いてある場所が見つからないときは、検査が言えるように undefined を返す', () => {
  const place = countPlaces(now).find((p) => p.page === 'profile/index.html');
  assert.equal(readCount('<p>書き直された文</p>', place), undefined);
});
