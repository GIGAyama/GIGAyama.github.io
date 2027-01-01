/**
 * 画面写真の控えと、共有の絵を作らせるところ。
 *
 * ── なぜ組み立ての途中で作るのか ──────────────────────
 *
 * 控えを作る道具（Python ＋ Pillow）は前からあったが、走らせるのは人だった。
 * 組み立ては「控えがまだ無い」と分かった時点で GitHub を直接指すページを書き、
 * Zero-CDN の検査がそれを止め、誰かが控えを作るまで全部の更新が止まる。
 * 2026-11 にはそれが 14 日つづいた。
 *
 * いまは「取ってくる → 足りない控えを作る → ページを書く」の順なので、写真を足した
 * その回のうちに、控えを指すページが出る。人の手は要らない。
 *
 * ⚠️ 組み立て（tools/*.mjs）が依存なしで動くのは変わらない。Python や Pillow が
 *    無ければ作れないだけで、控えの要る 1 本が据え置かれ、残りは公開される。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HELD_EXIT } from './held.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** 絵を作る道具に渡す環境。GitHub へ書ける鍵は、渡す理由が無い。
    PYTHONUTF8 が無いと、Windows では ❌ の 1 文字を書けずに落ちる */
const surroundings = ({ GITHUB_TOKEN, GH_TOKEN, ...env }) => ({ ...env, PYTHONUTF8: '1' });

/** @returns {boolean} やり残しなく終わったか。やり残しの名前と理由は、道具の側が ❌ の行で言う */
function python(args) {
  /* Windows では python3 という名前が無いことがある */
  for (const command of ['python3', 'python']) {
    const done = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: surroundings(process.env) });
    if (done.error?.code === 'ENOENT') continue;
    if (done.status !== 0 && done.status !== HELD_EXIT) {
      console.log(`❌ 絵を作る道具（${args[0]}）が途中で止まりました`);
    }
    return done.status === 0;
  }
  console.log('❌ Python が見つからないので、画面写真の控えを作れません');
  return false;
}

const only = (slugs) => slugs.flatMap((slug) => ['--slug', slug]);

/**
 * 控えを作る。足りないものと、元が撮り直されたものだけ。
 *
 * 何が要るかは台帳（data/article-images.json・data/manual-images.json）で渡すので、
 * **先に台帳を書いてから**呼ぶこと。
 *
 * @param {'article'|'manual'} kind
 * @param {string[]} slugs
 */
export const makeCopies = (kind, slugs) => slugs.length === 0
  || python(['tools/build-article-images.py', '--kind', kind, ...only(slugs)]);

/** 共有されたときの絵（assets/og/<slug>.jpg）を、カードのサムネイルから作る */
export const makeCards = (slugs) => slugs.length === 0
  || python(['tools/build-og.py', ...only(slugs)]);
