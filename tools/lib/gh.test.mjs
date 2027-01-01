/**
 * GitHub の取り口の検査。
 *
 * ここは「記事・開発記録・マニュアルの 3 つが同じ道を通る」ための土台なので、
 * 壊れると 3 つ同時に、しかも「置いていないアプリ」と区別のつかない形で落ちる。
 *
 * fetch を差し替えて、実際に組み立てた URL とヘッダを見る。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ghApi, ghContentChangedAt, ghFindDoc, ghListMarkdown, ghText, imageResolvers, isDistributionCommit, NET,
  probe, reachable, servesFromDocs, servesPictures,
} from './gh.mjs';

NET.waitMs = [0, 0];                 // テストで待っても、確かめられることは増えない
NET.giveUpAfter = Infinity;          // 続けて答えない相手をあきらめるところは、別に見る

/** fetch を差し替える。呼ばれた記録を残す。 */
function fakeFetch(handler) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: (init && init.headers) || {}, method: (init && init.method) || 'GET' });
    return handler(String(url), init, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const b64 = (s) => ({ encoding: 'base64', content: Buffer.from(s, 'utf8').toString('base64') });

test('トークンで断られたら、認証なしでもう一度だけ試す', async () => {
  process.env.GITHUB_TOKEN = 'test-token';
  const f = fakeFetch((url, init, n) => (n === 1 ? json({}, 403) : json({ ok: true })));
  try {
    const res = await ghApi('Qalc/contents/docs/note', 'test');
    assert.equal(res.status, 200);
    assert.equal(f.calls.length, 2, '2 回だけ試すこと');
    assert.ok(f.calls[0].headers.authorization, '1 回目はトークンを付ける');
    assert.ok(!f.calls[1].headers.authorization, '2 回目はトークンを外す');
  } finally { f.restore(); delete process.env.GITHUB_TOKEN; }
});

test('トークンが無いときは、やり直さない（同じことを 2 回聞かない）', async () => {
  delete process.env.GITHUB_TOKEN;
  const f = fakeFetch(() => json({}, 404));
  try {
    await ghApi('Qalc/contents/docs/note', 'test');
    assert.equal(f.calls.length, 1);
  } finally { f.restore(); }
});

test('200 のときはやり直さない', async () => {
  process.env.GITHUB_TOKEN = 'test-token';
  const f = fakeFetch(() => json({ ok: true }));
  try {
    await ghApi('Qalc/contents/docs/note', 'test');
    assert.equal(f.calls.length, 1);
  } finally { f.restore(); delete process.env.GITHUB_TOKEN; }
});

test('置き場ごと無いアプリでは null（落ちない・空を作らない）', async () => {
  const f = fakeFetch(() => json({ message: 'Not Found' }, 404));
  try {
    assert.equal(await ghFindDoc('Gobblet', 'docs/manual', () => true, 'test'), null);
  } finally { f.restore(); }
});

test('置き場はあるが、探している名前が無ければ null', async () => {
  const f = fakeFetch(() => json([{ type: 'file', name: 'README.md' }]));
  try {
    assert.equal(await ghFindDoc('Qalc', 'docs/manual', (n) => n === 'manual.md', 'test'), null);
  } finally { f.restore(); }
});

test('見つかれば、中身を文字にして返す', async () => {
  const f = fakeFetch((url) => (url.includes('/contents/docs/manual/manual.md')
    ? json(b64('# つかいかた\n'))
    : json([{ type: 'file', name: 'manual.md', path: 'docs/manual/manual.md' }])));
  try {
    const got = await ghFindDoc('Qalc', 'docs/manual', (n) => n === 'manual.md', 'test');
    assert.equal(got.path, 'docs/manual/manual.md');
    assert.equal(got.markdown, '# つかいかた\n');
  } finally { f.restore(); }
});

test('置き場の Markdown の名前を並べられる（名前が違うときに理由を言うため）', async () => {
  const f = fakeFetch(() => json([
    { type: 'file', name: 'tsukaikata.md' },
    { type: 'file', name: 'a.png' },
    { type: 'dir', name: 'images' },
  ]));
  try {
    assert.deepEqual(await ghListMarkdown('Qalc', 'docs/manual', 'test'), ['tsukaikata.md']);
  } finally { f.restore(); }
});

test('ghText は、取れないときに例外ではなく空文字', async () => {
  const f = fakeFetch(() => { throw new Error('つながらない'); });
  try {
    assert.equal(await ghText('Qalc', 'docs/CHANGELOG.md', 'test'), '');
  } finally { f.restore(); }
});

test('reachable は、つながらないときに「届かない」側へ倒す', async () => {
  const f = fakeFetch(() => { throw new Error('つながらない'); });
  try {
    assert.equal(await reachable('https://qalc.giga-school.com/note/images/01.png'), false);
  } finally { f.restore(); }
});

/* -----------------------------------------------------------------
 * 「置いていない」と「取れなかった」。
 *
 * ⚠️ 混ざると、GitHub が答えなかっただけの朝に、公開ずみのページを消す。
 * --------------------------------------------------------------- */
test('一覧は、404 のときだけ空。ほかの失敗は例外にする', async () => {
  for (const [status, gone] of [[404, true], [403, false], [500, false]]) {
    const f = fakeFetch(() => json({}, status));
    try {
      if (gone) assert.deepEqual(await ghListMarkdown('Qalc', 'docs/note', 'test'), []);
      else await assert.rejects(ghListMarkdown('Qalc', 'docs/note', 'test'), new RegExp(`HTTP ${status}`));
    } finally { f.restore(); }
  }
});

test('一覧には在るのに中身を取れなければ、例外にする（null にしない）', async () => {
  const f = fakeFetch((url) => (url.endsWith('/docs/manual')
    ? json([{ type: 'file', name: 'manual.md' }]) : json({}, 500)));
  try {
    await assert.rejects(ghFindDoc('Qalc', 'docs/manual', () => true, 'test'), /manual\.md を取れませんでした/);
  } finally { f.restore(); }
});

test('docs/ を配っているか分からないときは、決めつけずに例外にする', async () => {
  const f = fakeFetch(() => json({}, 403));
  try {
    await assert.rejects(servesFromDocs('Qalc', 'test'), /HTTP 403/);
  } finally { f.restore(); }
});

test('認証なしの枠切れ（403）で、トークンの「無い」（404）を上書きしない', async () => {
  process.env.GITHUB_TOKEN = 'test-token';
  const f = fakeFetch((url, init) => json({}, init.headers.authorization ? 404 : 403));
  try {
    assert.equal((await ghApi('Qalc/contents/docs/manual', 'test')).status, 404);
  } finally { f.restore(); delete process.env.GITHUB_TOKEN; }
});

test('更新日は、取れなければ null（空文字にすると、前の日付が台帳から消える）', async () => {
  const sync = [{ commit: { message: 'chore(standards): Sync with latest standards' } }];
  for (const [answer, want] of [[json({}, 500), null], [json({}, 403), null], [json(sync), '']]) {
    const f = fakeFetch(() => answer);
    try { assert.equal(await ghContentChangedAt('Qalc', 'test'), want); } finally { f.restore(); }
  }
});

/* -----------------------------------------------------------------
 * 1 回の揺れで、ほかを止めない。
 * --------------------------------------------------------------- */
test('混みあっていれば、少し待ってやり直す', async () => {
  const f = fakeFetch((url, init, n) => {
    if (n === 1) throw new Error('切れた');
    return n === 2 ? json({}, 503) : json({ ok: true });
  });
  try {
    assert.equal((await ghApi('Qalc', 'test')).status, 200);
    assert.equal(f.calls.length, 3);
  } finally { f.restore(); }
});

test('続けて答えない相手には、もう聞かない。別の相手には聞く', async () => {
  const fresh = await import('./gh.mjs?あきらめる');      // 数えた回数を、ほかのテストと分ける
  fresh.NET.waitMs = [0, 0];
  const f = fakeFetch((url) => (url.includes('api.github.com') ? json({}, 503) : json({})));
  try {
    const said = [];
    for (let i = 0; i < 10; i++) await fresh.ghApi('Qalc', 'test').catch((e) => said.push(e.message));
    assert.equal(f.calls.length, 9, '3 回ずつ 3 度で、残りの 7 度は聞かない');
    assert.deepEqual([...new Set(said)], ['GitHub が答えませんでした（HTTP 503）'], 'わけは 1 つにまとまる');
    assert.equal(await fresh.probe('https://qalc.giga-school.com/a.png'), 'yes');
  } finally { f.restore(); }
});

test('「無い」と「確かめられなかった」を分ける', async () => {
  for (const [status, want] of [[200, 'yes'], [404, 'no'], [410, 'no'], [403, 'unknown'], [500, 'unknown']]) {
    const f = fakeFetch(() => json({}, status));
    try { assert.equal(await probe('https://qalc.giga-school.com/a.png'), want, String(status)); } finally { f.restore(); }
  }
});

test('写真の読み先は、1 回の「無い」では変えない（2026-10-03 に 104 枚が切り替わった）', async () => {
  const url = 'https://qalc.giga-school.com/note/images/01.png';
  const cases = [
    /* 答えた順            きのう        読めるか */
    [[200],                undefined,    true],
    [[404],                undefined,    false],
    [[404],                'mirror',     false],
    [[404, 200],           'subdomain',  true],      // 一瞬だけ無かった
    [[404, 404],           'subdomain',  false],     // ほんとうに無くなった
    [[500, 500, 500],      'subdomain',  true],      // 確かめられない。きのうのまま
    [[500, 500, 500],      'mirror',     false],
  ];
  for (const [answers, before, want] of cases) {
    const f = fakeFetch((u, init, n) => json({}, answers[n - 1]));
    try {
      assert.equal(await servesPictures(url, before), want, `${answers} / ${before}`);
      assert.equal(f.calls.length, answers.length);
    } finally { f.restore(); }
  }
});

/* -----------------------------------------------------------------
 * 画像の読み先。
 *
 * ⚠️ ここは tools/build-articles.mjs の中に直接書いてあったものを切り出した。
 *    切り出しで 1 文字でも変わると、32 本の記事の画像がまとめてずれる。
 *    切り出す前の式が作っていた URL を、そのまま書いて留めてある。
 * --------------------------------------------------------------- */
test('docs/ を配っているアプリ（docs/ を落として組む）', () => {
  const r = imageResolvers({
    repo: 'SchoolPlan_Editor', slug: 'schoolplan-editor', dir: 'docs/note',
    docsIsRoot: true, mirrorDir: '/assets/article',
  });
  assert.equal(r.onSubdomain('images/01-home.png'),
    'https://schoolplan-editor.giga-school.com/note/images/01-home.png');
  assert.equal(r.onMirror('images/01-home.png'), '/assets/article/schoolplan-editor/01-home.webp');
  assert.equal(r.onRaw('images/01-home.png'),
    'https://raw.githubusercontent.com/GIGAyama/SchoolPlan_Editor/HEAD/docs/note/images/01-home.png');
});

test('リポジトリまるごと配っているアプリ（docs/ を残す）', () => {
  const r = imageResolvers({
    repo: 'Qalc', slug: 'qalc', dir: 'docs/note',
    docsIsRoot: false, mirrorDir: '/assets/article',
  });
  assert.equal(r.onSubdomain('images/01-home.png'),
    'https://qalc.giga-school.com/docs/note/images/01-home.png');
});

test('./ ではじまる指定も、絶対 URL も、これまでどおり', () => {
  const r = imageResolvers({
    repo: 'Qalc', slug: 'qalc', dir: 'docs/note', docsIsRoot: true, mirrorDir: '/assets/article',
  });
  assert.equal(r.onSubdomain('./images/01-home.png'),
    'https://qalc.giga-school.com/note/images/01-home.png');
  /* すでに絶対 URL のものは触らない */
  for (const key of ['onSubdomain', 'onMirror', 'onRaw']) {
    assert.equal(r[key]('https://example.com/a.png'), 'https://example.com/a.png');
  }
});

test('マニュアルは、記事とは別の控えの置き場を指す', () => {
  /* ⚠️ 同じ入れ物にすると必ず衝突する。どちらも 01-home.png のような名前になる */
  const r = imageResolvers({
    repo: 'Qalc', slug: 'qalc', dir: 'docs/manual', docsIsRoot: true, mirrorDir: '/assets/manual',
  });
  assert.equal(r.onSubdomain('images/01-home.png'),
    'https://qalc.giga-school.com/manual/images/01-home.png');
  assert.equal(r.onMirror('images/01-home.png'), '/assets/manual/qalc/01-home.webp');
});

test('拡張子は WebP に置き替わる（大文字でも）', () => {
  const r = imageResolvers({
    repo: 'Qalc', slug: 'qalc', dir: 'docs/note', docsIsRoot: true, mirrorDir: '/assets/article',
  });
  assert.equal(r.onMirror('images/01-home.PNG'), '/assets/article/qalc/01-home.webp');
  assert.equal(r.onMirror('images/02-a.jpg'), '/assets/article/qalc/02-a.webp');
});

test('正本配布のコミットを見分ける', () => {
  /* アプリ本体の lastmod は「配布を除いた最後の更新日」で決める。ここが崩れると
     41 本ぜんぶが同じ日付に揃い、Google が lastmod をまるごと無視する状態に戻る。
     題は tools/distribute.mjs が定数で持っている（PR_TITLE / BRANCH_NAME）。 */
  assert.equal(isDistributionCommit('chore(standards): Sync with latest standards'), true);
  assert.equal(isDistributionCommit(
    'Merge pull request #42 from GIGAyama/chore/sync-standards'), true);
  /* 本文つき（squash マージ）でも題で見分ける */
  assert.equal(isDistributionCommit(
    'chore(standards): Sync with latest standards\n\n* 正本を配った'), true);
});

test('配布でないコミットは落とさない（控えめに倒す）', () => {
  /* ⚠️ chore(sw) まで落とすと、SW の版を刻み直した日＝実際に配信物が
     変わった日を見落とす。落とすのは配布の 2 つだけ。 */
  assert.equal(isDistributionCommit('chore(sw): 版を刻み直す'), false);
  assert.equal(isDistributionCommit('chore(gate): 品質ゲートを入れる'), false);
  assert.equal(isDistributionCommit('fix: ルビが公開ページで壊れるのを直す'), false);
  assert.equal(isDistributionCommit('Merge pull request #7 from GIGAyama/feat/thing'), false);
  assert.equal(isDistributionCommit(''), false);
});
