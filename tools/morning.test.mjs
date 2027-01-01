/**
 * 朝の流れ（.github/workflows/sync-updates.yml）を、わざとつまずかせて通すテスト。
 *
 * ── なぜ、まるごと通すのか ────────────────────────
 *
 * 2026-11 に 14 回つづけて何も公開できなかったとき、道具のテストは全部緑だった。
 * 組み立ても、止めた検査も、それぞれは正しく動いていて、**つないだ形**だけが
 * まちがっていた。だからここは、ワークフローに書いてある手順を読みとって、
 * 書いてあるとおりの順で、bash で走らせる。手順の順番や引数を変えれば、ここも変わる。
 *
 * ポータルの写しを作り、GitHub とアプリのサイトだけを偽物（tools/fake/）に差しかえる。
 * push する先も、手元に作った空のリポジトリ。外へは 1 回もつながない。
 *
 * 出てくる朝は続きもので、前の朝に公開したものの上で次の朝が来る。
 */
import { after, test as anyTest } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canDraw, makePortal, ROOT, STEPS } from './fake/portal.mjs';

const test = canDraw ? anyTest : anyTest.skip;

const portal = makePortal();
const { published } = portal;
after(() => portal.forget());

const row = (ledger, app) => JSON.parse(published(`data/${ledger}.json`)).items.find((x) => x.slug === app.slug);

let turn = 0;
/** 朝を 1 回。途中で赤くなったら、Actions と同じように残りを飛ばす */
function morning(world, extraPath = []) {
  const temp = join(portal.box, `run-${turn += 1}`);
  mkdirSync(temp);
  writeFileSync(join(temp, 'world.json'), JSON.stringify(world));
  const fake = join(portal.dir, 'tools/fake');
  const env = {
    RUNNER_TEMP: temp, FAKE_WORLD: join(temp, 'world.json'),
    NODE_OPTIONS: `--import=${pathToFileURL(join(fake, 'github.mjs')).href}`,
    PYTHONPATH: [...extraPath, fake, process.env.PYTHONPATH].filter(Boolean).join(':'),
  };
  const before = portal.head();
  let red = '', log = '';
  for (const step of STEPS) {
    if (red && !step.always) continue;
    const done = portal.run(step, env);
    log += `\n■ ${step.name}（${done.status}）\n${done.stdout}${done.stderr}`;
    if (done.status !== 0) red ||= step.name;
  }
  const notes = join(temp, 'stumbles.txt');
  return { red, log, notes: existsSync(notes) ? readFileSync(notes, 'utf8') : '', pushed: portal.head() !== before };
}

/* ---------- 偽の世界 ---------- */

const shown = JSON.parse(readFileSync(join(ROOT, 'data/apps.json'), 'utf8')).items.filter((a) => a.hidden !== true);
const [plain, copied, newcomer, gone, absent, busy, short, outside, leaky, asleep] = shown
  .filter((a) => a.slug && a.kind === 'app');

const line = 'この画面では、きょうの計算をひとつずつ進めます。';
const shots = (names) => names.map((name) => `![画面](${name.includes(':') ? name : `images/${name}`})`);
const article = (mark, names, lines = 60) =>
  [`# ${mark}`, line, '## 教室で使う', ...shots(names), line.repeat(lines)].join('\n\n');
const manual = (mark, names) =>
  ['# 使い方', line, '## はじめに', `${mark}。${line.repeat(10)}`, ...shots(names), '## 困ったとき', line.repeat(10)].join('\n\n');
const record = (app, title) =>
  ['---', `app: ${app.slug}`, `title: ${title}`, 'date: 2027-01-01', 'published: true', '---', '', line.repeat(5)].join('\n');

const world = {
  repos: Object.fromEntries([...shown, { repo: 'GIGAyama.github.io' }]
    .map((a) => [a.repo, { slug: a.slug, at: '2027-01-01T03:00:00Z', docAt: '2026-12-05T03:00:00Z', files: {} }])),
  sites: { [copied.slug]: 'dist', [absent.slug]: 'dist' },
};
const repo = (app) => world.repos[app.repo];
const files = (app) => repo(app).files;
/** 記事とマニュアルを書く。写真は、無ければ足す */
const write = (app, title, names = ['p1.png']) => {
  files(app)[`docs/note/${app.slug}-note-article.md`] = article(title, names);
  files(app)['docs/manual/manual.md'] = manual(title, names);
  for (const dir of ['note', 'manual']) for (const name of names) files(app)[`docs/${dir}/images/${name}`] ??= 40;
};

const introOf = (app) => published(`apps/${app.slug}/index.html`) ?? '';
const manualOf = (app) => published(`apps/${app.slug}/manual/index.html`) ?? '';
const countOf = (page, before) => Number(published(page).match(new RegExp(`${before}(\\d+)`))[1]);

for (const app of [plain, copied, gone, absent, busy, short, outside, leaky, asleep]) write(app, '1 日目の題');
files(leaky)['docs/devlog/kiroku.md'] = record(leaky, '1 日目の記録');
files(gone)['docs/devlog/owari.md'] = record(gone, '取り下げる記録');

/* ---------- 朝 ---------- */

test('ワークフローの手順を読みとれている', () => {
  const order = ['sync-updates.mjs --fetch', 'build-devlog', 'build-manuals', 'build-articles', 'tools/sync-updates.mjs$',
    'check-cards', 'check-404-redirect', 'check-no-external', 'build-sw', 'git push', '--report'];
  assert.equal(STEPS.length, order.length, STEPS.map((s) => s.name).join(' / '));
  order.forEach((tool, i) => assert.match(STEPS[i].run, new RegExp(tool, 'm')));
  /* 絵を作る部品は、ここでは入れなおさない。CI が先に入れたものを使うので、
     入れかたが朝の流れと違っていれば、確かめたことにならない */
  const [inMorning, inCi] = ['sync-updates.yml', 'standards-ci.yml']
    .map((file) => readFileSync(join(ROOT, '.github/workflows', file), 'utf8').match(/python3 -m pip install[\s\S]*?GITHUB_ENV"/)?.[0]);
  assert.ok(inMorning, '部品を入れる手順が見つからない');
  assert.equal(inCi, inMorning, '部品の入れかたが、朝の流れと CI で違う');
  assert.ok(!STEPS.some((s) => s.run.includes('report-issue')), 'Issue への書きこみを走らせてはいけない');
});

test('ふつうの朝: 控えの要る写真も、その回のうちに作って公開する', () => {
  const day = morning(world);
  assert.equal(day.red, '', day.log);
  assert.equal(day.notes, '');
  assert.ok(manualOf(plain).includes(`https://${plain.slug}.giga-school.com/docs/manual/images/p1.png`));
  assert.ok(manualOf(copied).includes(`/assets/manual/${copied.slug}/p1.webp`));
  assert.ok(introOf(copied).includes(`/assets/article/${copied.slug}/p1.webp`));
  assert.ok(published(`assets/manual/${copied.slug}/p1.webp`), '控えがコミットに入っていない');
  assert.ok(published(`assets/og/${copied.slug}.jpg`), '共有の絵がコミットに入っていない');
  assert.ok(published(`devlog/${gone.slug}/owari/index.html`));
  /* アプリは 1 月 1 日にも変わっている。紹介とマニュアルに出すのは、その文章を直した日 */
  for (const page of [introOf(plain), manualOf(plain)]) assert.match(page, /<time datetime="2026-12-05">/);
});

test('何も変わらない朝は、コミットしない', () => {
  morning(world);                    // 記事とマニュアルを行き来する入口は、次の回にそろう
  const day = morning(world);
  assert.equal(day.red, '', day.log);
  assert.equal(day.pushed, false, day.log);
});

test('写真が足され、撮り直され、記事が増え、別のアプリが取り下げた朝', () => {
  const articles = countOf('profile/index.html', '<dt>紹介の記事</dt><dd>');
  const old = published(`assets/article/${copied.slug}/.sources.json`);
  write(copied, '2 日目の題', ['p1.png', 'p2.png']);
  files(copied)['docs/note/images/p1.png'] = 64;          // 同じ名前で撮り直した
  write(newcomer, 'はじめての記事');
  repo(gone).files = {};

  const day = morning(world);
  assert.equal(day.red, '', day.log);
  assert.ok(manualOf(copied).includes(`/assets/manual/${copied.slug}/p2.webp`), '足した写真が出ていない');
  assert.ok(published(`assets/manual/${copied.slug}/p2.webp`));
  assert.notEqual(published(`assets/article/${copied.slug}/.sources.json`), old, '撮り直した写真が古いまま');
  assert.ok(introOf(newcomer).includes('はじめての記事'));
  assert.equal(introOf(gone) + manualOf(gone), '', '取り下げたページが残っている');
  assert.equal(published(`devlog/${gone.slug}/owari/index.html`), null);
  assert.equal(countOf('profile/index.html', '<dt>紹介の記事</dt><dd>'), articles, '1 本増えて 1 本減った');
});

test('記事が増えた朝は、本数の数字も一緒に変わる（人が直すのを待たない）', () => {
  const articles = countOf('profile/index.html', '<dt>紹介の記事</dt><dd>');
  write(gone, 'もういちど公開する');
  assert.equal(morning(world).red, '');
  assert.equal(countOf('profile/index.html', '<dt>紹介の記事</dt><dd>'), articles + 1);
  assert.equal(countOf('press/index.html', '<dt>紹介記事</dt><dd>'), articles + 1);
});

test('5 本が別々のわけで出せない朝でも、ほかは全部公開する', () => {
  const was = Object.fromEntries([absent, busy, short, outside].map((a) => [a.slug, introOf(a) + manualOf(a)]));
  const logWas = published(`devlog/${leaky.slug}/kiroku/index.html`);
  for (const app of [plain, asleep, absent, busy, outside]) write(app, '3 日目の題');

  files(absent)['docs/manual/manual.md'] = manual('3 日目の題', ['p1.png', 'nai.png']);   // 写真の入れ忘れ
  files(absent)[`docs/note/${absent.slug}-note-article.md`] = article('3 日目の題', ['nai.png']);
  repo(busy).busy = true;                                                                   // GitHub が 1 本だけ答えない
  files(short)[`docs/note/${short.slug}-note-article.md`] = article('3 日目の題', ['p1.png'], 3);
  files(short)['docs/manual/manual.md'] = '# 書きかけ';
  const away = ['https://example.com/a.png'];                                               // 外の画像を直に貼った
  files(outside)[`docs/note/${outside.slug}-note-article.md`] = article('3 日目の題', away);
  files(outside)['docs/manual/manual.md'] = manual('3 日目の題', away);
  files(leaky)['docs/devlog/kiroku.md'] = record(leaky, '連絡は hito@example.com まで');     // 題に連絡先
  world.sites[asleep.slug] = 'down';                                                        // サイトだけが落ちている

  const day = morning(world);
  assert.equal(day.red, '更新できなかったものを読み上げる', day.log);
  assert.ok(day.pushed, '公開のあとで赤くなること');

  for (const app of [plain, asleep]) {
    assert.ok(introOf(app).includes('3 日目の題') && manualOf(app).includes('3 日目の題'), `${app.slug} が道連れになった`);
  }
  assert.equal(row('manuals', asleep).imageHost, 'subdomain', 'サイトが一瞬落ちただけで、写真の読み先を変えない');

  for (const app of [absent, busy, short, outside]) {
    assert.equal(introOf(app) + manualOf(app), was[app.slug], `${app.slug} は前の日のページのまま`);
    assert.ok(row('articles', app) && row('manuals', app), `${app.slug} が台帳から落ちた`);
    assert.ok(published('sitemap.xml').includes(`/apps/${app.slug}/manual/`), `${app.slug} がサイトマップから落ちた`);
  }
  assert.equal(published(`devlog/${leaky.slug}/kiroku/index.html`), logWas);

  /* 人に届く文。名前と、どうすればよいかが分かること。漏れかけたものは写さない */
  for (const [name, why] of [[absent.slug, /nai\.(webp|png)/], [busy.name, /HTTP 503/], [short.name, /足りません/],
    [outside.name, /example\.com/], ['1 日目の記録', /メールアドレス/]]) {
    assert.ok(day.notes.split('\n').some((l) => l.startsWith('❌') && l.includes(name) && why.test(l)),
      `${name} のわけが書かれていない\n${day.notes}`);
  }
  assert.ok(!day.notes.includes('hito@'), '公開の Issue に連絡先を写してはいけない');
  assert.ok(!day.notes.includes(plain.name) && !day.notes.includes(asleep.name), day.notes);
});

test('手順が 1 つ途中で落ちた朝でも、残りの手順は公開する', () => {
  write(plain, '4 日目の題');
  repo(newcomer).crash = 'docs/manual';                    // マニュアルの組み立てだけが落ちる
  const day = morning(world);
  delete repo(newcomer).crash;

  assert.equal(day.red, '更新できなかったものを読み上げる', day.log);
  assert.match(day.notes, /tools\/build-manuals\.mjs が途中で止まりました/);
  assert.ok(introOf(plain).includes('4 日目の題'), '紹介記事まで止まった');
  assert.ok(manualOf(plain).includes('3 日目の題'), 'マニュアルは前の日のまま');
});

test('絵を作る部品が入らなかった朝は、写真を足したアプリだけが待つ', () => {
  write(plain, '5 日目の題');
  write(copied, '5 日目の題', ['p1.png', 'p2.png', 'p3.png']);
  const broken = join(portal.box, 'broken');
  mkdirSync(join(broken, 'PIL'), { recursive: true });
  writeFileSync(join(broken, 'PIL/__init__.py'), 'raise ImportError("入っていない")\n');

  const day = morning(world, [broken]);
  assert.match(day.notes, /絵を作る部品（Pillow）が入っていません/);
  assert.ok(introOf(plain).includes('5 日目の題'));
  assert.ok(introOf(copied).includes('2 日目の題'), 'まだ控えの無い写真を指すページを出してはいけない');
});

test('GitHub がまるごと見えない朝は、何も消さず、何も変えない', () => {
  const day = morning({ ...world, down: true });
  assert.equal(day.red, '更新できなかったものを読み上げる', day.log);
  assert.equal(day.pushed, false, day.log);
  assert.ok(day.notes.trim().split('\n').length <= 8, `同じわけは 1 行にまとめる\n${day.notes}`);
});

test('直した次の朝には、全部が追いつく', () => {
  delete repo(busy).busy;
  world.sites[asleep.slug] = 'repo';
  for (const app of [plain, copied, absent, busy, short, outside]) write(app, 'なおった題', ['p1.png', 'p3.png']);
  files(leaky)['docs/devlog/kiroku.md'] = record(leaky, 'なおった記録');

  const day = morning(world);
  assert.equal(day.red, '', day.log);
  for (const app of [plain, copied, absent, busy, short, outside]) {
    assert.ok(introOf(app).includes('なおった題') && manualOf(app).includes('なおった題'), app.slug);
  }
  assert.ok(published(`devlog/${leaky.slug}/kiroku/index.html`).includes('なおった記録'));
});

test('一覧から外したアプリは、次の朝に、ページも本数もそろって消える', () => {
  /* 人がするのは、カードと data/apps.json の行を外すところまで（README「アプリを取り下げるとき」） */
  const edit = (file, change) => {
    const path = join(portal.dir, file);
    writeFileSync(path, change(readFileSync(path, 'utf8')));
  };
  const apps = countOf('profile/index.html', '<dt>公開中のアプリ</dt><dd>');
  edit('index.html', (html) => html.replace(new RegExp(`<li class="card" [^>]*data-slug="${plain.slug}"[\\s\\S]*?</li>`), ''));
  edit('data/apps.json', (json) => {
    const data = JSON.parse(json);
    return JSON.stringify({ ...data, items: data.items.filter((x) => x.slug !== plain.slug) }, null, 1);
  });
  portal.commit(portal.dir, 'アプリを取り下げる');
  portal.git(portal.dir, 'push', '-q');

  const day = morning(world);
  assert.equal(day.red, '', day.log);
  assert.equal(introOf(plain) + manualOf(plain), '', 'どこからも辿れないページが、公開されたまま残っている');
  assert.ok(!published('sitemap.xml').includes(`/apps/${plain.slug}/`));
  assert.ok(!published('index.html').includes(`https://${plain.slug}.giga-school.com/`), '検索エンジン向けの一覧に残っている');
  assert.equal(countOf('profile/index.html', '<dt>公開中のアプリ</dt><dd>'), apps - 1);
});
