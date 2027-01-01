/**
 * カードから決まるもの（日付・並び順・検索エンジンに渡す一覧）の書き直しのテスト。
 *
 * ここが崩れると、毎朝トップページがその形で公開される。画面を見ても気づけない。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardsOf, sortCards, writeAppList, writeCardDates } from './cards.mjs';

const card = (slug, name, { cat = 'sansu', dates = '', desc = 'せつめい' } = {}) =>
  `        <li class="card" data-cat="${cat}" data-slug="${slug}" data-name="${name}" style="--cat:#3b82d6"${dates}>
          <span class="tag">算数</span>
          <h3 class="card__title"><a href="https://${slug}.giga-school.com/">${name}</a></h3>
          <p class="card__desc">${desc}</p>
        </li>`;
const page = (...cards) => `  <script type="application/ld+json">
${JSON.stringify({ '@graph': [{ '@type': 'WebSite', name: 'サイト' }, { '@type': 'ItemList', numberOfItems: 9 }] }, null, 2)}
  </script>
        <ul class="cards" id="app-list">
${cards.join('\n')}
        </ul>
        <ul class="cards"><li class="card card--plain">道具</li></ul>`;
const listOf = (html) => JSON.parse(html.match(/json">\n([\s\S]*?)\n {2}<\/script>/)[1])['@graph'];

test('手を入れた日は、配布があった日ではなく、そのアプリを直した日', () => {
  const apps = [
    { slug: 'a', publishedAt: '2026-01-01', changedAt: '2026-12-05', updatedAt: '2027-01-01' },
    { slug: 'b', publishedAt: '2026-02-02', changedAt: '', updatedAt: '2027-01-01' },
  ];
  const old = ' data-published="2025-01-01" data-updated="2025-01-02"';
  const html = writeCardDates(page(card('a', 'あ', { dates: old }), card('b', 'い'), card('c', 'う')), apps);
  assert.match(html, /data-slug="a"[^>]* data-published="2026-01-01" data-updated="2026-12-05">/);
  assert.match(html, /data-slug="b"[^>]* data-published="2026-02-02" data-updated="2026-02-02">/, '分からないときは公開した日');
  assert.match(html, /data-slug="c"[^>]* data-published="" data-updated="">/, '台帳に無いカードに、うその日付を付けない');
  assert.ok(!html.includes('2025-') && !html.includes('2027-'), html);
  assert.equal(writeCardDates(html, apps), html, '2 回書いても同じ');

  /* lastmod を測るときは、直した日がいつでも同じ中身になること */
  const later = apps.map((a) => ({ ...a, changedAt: '2027-03-03' }));
  assert.equal(writeCardDates(html, apps, '0000-00-00'), writeCardDates(html, later, '0000-00-00'));
});

test('名前の順に並べる。名前を変えたアプリも、いまの名前の場所へ動く', () => {
  const html = page(card('renamed', '教材プリント'), card('b', 'どくしょ'), card('c', '100マス'), card('d', '共有フォルダ'));
  const sorted = sortCards(html);
  assert.deepEqual(cardsOf(sorted).map((c) => c.name), ['100マス', 'どくしょ', '共有フォルダ', '教材プリント']);
  assert.equal(sorted.length, html.length, 'カードのほかの字に触らない');
  assert.ok(sorted.endsWith('<li class="card card--plain">道具</li></ul>'));
  assert.equal(sortCards(sorted), sorted);
});

test('検索エンジンに渡す一覧を、カードのとおりに作り直す', () => {
  const html = writeAppList(page(
    card('a', 'たす &amp; ひく', { desc: '本と <b>くらべる</b>&lt;/script&gt; 道具' }), card('b', 'あそび', { cat: 'game' })));
  const [site, list] = listOf(html);
  assert.deepEqual(site, { '@type': 'WebSite', name: 'サイト' }, 'ほかの項目に触らない');
  assert.equal(list.numberOfItems, 9, '本数は counts.mjs が書く');
  assert.deepEqual(list.itemListElement.map(({ position, item }) => [position, item.name, item.url, item.applicationCategory]), [
    [1, 'たす & ひく', 'https://a.giga-school.com/', 'EducationalApplication'],
    [2, 'あそび', 'https://b.giga-school.com/', 'GameApplication'],
  ]);
  assert.equal(list.itemListElement[0].item.description, '本と くらべる</script> 道具');
  assert.equal(html.match(/<\/script>/g).length, 1, '説明の文字で script が閉じてはいけない');
  assert.equal(writeAppList(html), html);
});
