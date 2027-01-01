/**
 * テストのときだけ使う、偽の GitHub とアプリのサイト（tools/morning.test.mjs）。
 *
 *   NODE_OPTIONS=--import=<この道> FAKE_WORLD=world.json node tools/build-articles.mjs
 *
 * 何を答えるかは、FAKE_WORLD が指す JSON で決める。画面写真の中身を取りに行く
 * Python の側は、同じ置き場の sitecustomize.py が同じ JSON を読む。
 *
 *   down                  true … GitHub がまるごと見えない
 *   repos[名前].files     道 → 中身。数なら、その大きさの正方形の画像
 *   repos[名前].at        リポジトリが最後に変わった日時
 *   repos[名前].docAt     記事とマニュアルを最後に直した日時
 *   repos[名前].busy      true … 503 を返す
 *   repos[名前].crash     この道を聞いてきた道具を、その場で落とす
 *   sites[slug]           'repo' … リポジトリまるごと配る ／ 'dist' … 画像は配らない
 *                         ／ 'down' … つながらない
 */
import { readFileSync } from 'node:fs';
import { NET } from '../lib/gh.mjs';

const world = JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8'));
NET.waitMs = [0, 0];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const noLink = () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); };

function api(name, path, query) {
  const repo = world.repos[name];
  if (!repo) return json({ message: 'Not Found' }, 404);
  if (repo.busy) return json({}, 503);
  if (repo.crash && path.includes(repo.crash)) process.exit(9);

  if (!path) return json({ pushed_at: repo.at, created_at: repo.at });
  if (path === 'commits') {
    const date = query.has('path') ? repo.docAt : repo.at;
    return json([{ commit: { message: 'fix: 直した', committer: { date } } }]);
  }
  if (path.startsWith('pulls/')) return json({ additions: 10, deletions: 2, changed_files: 3 });

  const wanted = decodeURIComponent(path.replace(/^contents\//, ''));
  const file = repo.files[wanted];
  if (file !== undefined) return json({ encoding: 'base64', content: Buffer.from(String(file)).toString('base64') });
  const inside = Object.keys(repo.files).filter((f) => f.startsWith(`${wanted}/`))
    .map((f) => f.slice(wanted.length + 1));
  if (!inside.length) return json({ message: 'Not Found' }, 404);
  return json(inside.map((f) => (f.includes('/')
    ? { type: 'dir', name: f.split('/')[0] } : { type: 'file', name: f })));
}

function site(slug, path) {
  const how = world.sites[slug] ?? 'repo';
  if (how === 'down') return noLink();
  if (/^(terms|privacy)\.html$/.test(path)) return new Response(null);
  const repo = Object.values(world.repos).find((r) => r.slug === slug);
  return new Response(null, { status: how === 'repo' && path in (repo?.files ?? {}) ? 200 : 404 });
}

globalThis.fetch = async (input) => {
  const url = new URL(input);
  const path = decodeURIComponent(url.pathname);
  if (url.hostname === 'api.github.com') {
    if (world.down) return noLink();
    const [, name, rest = ''] = path.match(/^\/repos\/GIGAyama\/([^/]+)\/?(.*)$/);
    return api(name, rest, url.searchParams);
  }
  const slug = url.hostname.match(/^([a-z0-9-]+)\.giga-school\.com$/)?.[1];
  if (slug) return site(slug, path.slice(1));
  throw new Error(`テストが知らない行き先: ${url}`);
};
