/**
 * きょう更新できなかったものを「据え置く」ところ。
 *
 * ── なぜ要るのか ──────────────────────────────────────
 *
 * 2026-11-15 から 11-28 まで、朝の組み直しは **14 回つづけて何も公開できなかった**。
 * マイ漢字タウン・Qalc・100 マス計算のマニュアルに写真が足されただけで、関係のない
 * アプリの更新も、更新情報も、サイトマップも、まるごと捨てられていた。10-03 と 12-31 も
 * 同じ形で止まっている。止めた検査（Zero-CDN）は正しい。まちがっていたのは、
 * **1 本のつまずきで全部を捨てる**作りのほうだった。
 *
 * ── 決まり ────────────────────────────────────────────
 *
 *   ・つまずいた 1 本だけを、前の日のページのまま残す。残りは公開する
 *   ・台帳の行も前の日のまま残す。落とすと、ページは在るのに一覧・サイトマップ・
 *     検索のどこからも辿れなくなる
 *   ・黙って残さない。名前と理由を ❌ の行で出し、HELD_EXIT で終わる。
 *     朝の流れ（tools/run-step.mjs）がそれを集めて、Issue で人に届ける
 *
 * 記事（build-articles.mjs）・マニュアル（build-manuals.mjs）・開発記録
 * （build-devlog.mjs）・更新日（sync-updates.mjs --fetch）が、同じ決まりで動く。
 */
import { isOwn, loadsIn } from '../check-no-external.mjs';

/**
 * 「一部を据え置いた。書き出したものは、そのまま公開してよい」という終わりかた。
 *
 * ⚠️ 1 と分けておくこと。1 は「途中で落ちた。書きかけは信用できない」で、
 *    tools/run-step.mjs はその手順が書いたものを捨てて、走らせる前に戻す。
 */
export const HELD_EXIT = 3;

const RAW = 'https://raw.githubusercontent.com/';

/** 並べすぎない。全部の名前を出すと、いちばん読んでほしい理由が流れる */
const few = (names, unit, max = 4) => names.slice(0, max).join('、')
  + (names.length > max ? ` ほか ${names.length - max} ${unit}` : '');

/**
 * 外から読み込む形になっていないか。なっていれば、その理由を文にして返す。
 *
 * 組み立てる側がここで止めるので、外を向いたページは 1 枚も書き出されない。
 * 最後の検査（tools/check-no-external.mjs）と同じ見かたを使う。
 *
 * @param {string} html
 * @returns {string} 問題が無ければ空文字
 */
export function whyOutside(html) {
  const outside = [...new Set(loadsIn(html).map((l) => l.url).filter((url) => !isOwn(url)))];
  if (!outside.length) return '';

  const lacking = outside.filter((url) => url.startsWith(RAW)).map((url) => url.replace(/^.*\//, ''));
  const others = [...new Set(outside.filter((url) => !url.startsWith(RAW))
    .map((url) => url.replace(/^(https?:)?\/\//i, '').split(/[/?#]/)[0]))];
  const why = [];
  if (lacking.length) why.push(`画面写真 ${lacking.length} 枚の控えがありません（${few(lacking, '枚')}）`);
  if (others.length) {
    why.push(`外のサイトから直接読んでいます（${few(others, '件')}）。画像はリポジトリに置いてください`);
  }
  return why.join('。');
}

/**
 * 据え置きの帳面。
 *
 * @param {string} label 何の話か（「紹介記事」「使い方マニュアル」）
 * @param {object[]} before 前の台帳の行
 * @param {(row: object) => string} [keyOf] 行を見分ける鍵
 */
export function heldList(label, before, keyOf = (row) => row.slug) {
  const rows = new Map(before.map((row) => [keyOf(row), row]));
  const held = new Map();

  return {
    /** 据え置く。同じものが 2 回つまずいたら、先の理由を残す（たいてい元はそちら） */
    add(key, name, why) {
      if (!held.has(key)) held.set(key, { name: name || key, why: String(why) });
    },
    has: (key) => held.has(key),
    get size() { return held.size; },
    /** 前の台帳の行。無ければ undefined（まだ公開していない） */
    rowOf: (key) => rows.get(key),
    /**
     * 公開されるもの全部の行。組めた行に、据え置いたものの前の行を足す。
     *
     * @param {object[]} built
     * @param {boolean} [rest] 見に行っていないものも残すか（--repo で 1 本だけ組むとき）
     */
    carry(built, rest = false) {
      const kept = [...rows.keys()].filter((key) => rest || held.has(key));
      const all = new Map([...kept.map((key) => [key, rows.get(key)]),
        ...built.map((row) => [keyOf(row), row])]);
      return [...all].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row);
    },
    /**
     * 人に見せる行。tools/run-step.mjs が ❌ を目印に拾う。
     *
     * 同じ理由のものは 1 行にまとめる。GitHub がまるごと落ちた朝に 39 行並べると、
     * ほかのつまずきが読めなくなる。
     *
     * @param {{kept?: string, none?: string}} [after] 前の行があるとき・無いときの、いまの様子
     */
    lines({ kept = '前の日のページのまま公開しています', none = '公開ずみのページはまだありません' } = {}) {
      const groups = new Map();
      for (const [key, { name, why }] of held) {
        const text = `${why}。${rows.has(key) ? kept : none}`;
        groups.set(text, [...(groups.get(text) ?? []), { key, name }]);
      }
      return [...groups].map(([text, list]) => (list.length === 1
        ? `❌ ${label}「${list[0].name}」（${list[0].key}）: ${text}`
        : `❌ ${label} ${list.length} 本（${few(list.map((x) => x.name), '本')}）: ${text}`));
    },
  };
}
