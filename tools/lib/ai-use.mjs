/**
 * 「このアプリの AI の使いかた」の節。data/apps.json の ai から組む。
 *
 * ── なぜ同じ形で出すのか ─────────────────────────
 *
 * AI を使うアプリは 11 本ある。送るものと送らないものは、それぞれの
 * プライバシーポリシーに書いてある。ただし、どの AI を使うのか、どの画面で
 * 動くのか、AI の答えが児童に見えるのかは、アプリごとに書いてあったり
 * 無かったりした。学校で使うかを決める人は、そこを同じ順番で見比べたい。
 *
 * ── 書くのは、コードで確かめたことだけ ──────────────────
 *
 * ⚠️ 推測で書かない。書いていない項目があれば tools/check-cards.mjs が止める。
 *    「AI の答えは先生が確かめてから」のような、そうあってほしいことを書くと、
 *    学校が誤った前提で導入を決めることになる。
 * ⚠️ アプリの側で型番や送るものを変えたら、ここ（data/apps.json）も直す。
 *    自動では追いかけない。
 */

import { esc } from './article-md.mjs';

/** だれの操作で AI が動くか。値は data/apps.json の ai.who */
export const AI_WHO_LABEL = {
  teacher: '先生が操作したときだけ動く',
  save: '先生の操作と、児童の保存で動く',
  self: '使う人が自分で動かす',
};

/** 題の下の札に出す短い言い方 */
export const AI_CHIP_LABEL = {
  teacher: 'AI は先生だけが動かす',
  save: '児童の保存でも AI が動く',
  self: 'AI は使う人が動かす',
};

/**
 * AI がどこで動くか。ai.place を書いていなければ api（外の AI に送る）として扱う。
 * ⚠️ 端末の中だけで動くと書くのは、コードで通信先を確かめたアプリだけ。
 *    年齢の決まりは Gemini API のものなので、端末の中の AI には出さない。
 */
export const AI_PLACE = {
  api: {
    lead: `AI の機能は、Gemini API のキーを用意したときだけ動きます。
        用意しなければ、AI には何も送りません。`,
    age: ['年齢', 'AI の設定と操作は、18 歳以上の人が行ってください（Gemini API の決まり）'],
  },
  device: {
    lead: `AI は、使っている端末の中だけで動きます。キーの登録は要らず、
        読んだものを外へ送りません。`,
    age: null,
  },
};

/** data/apps.json の ai に、必ず書く項目。並びは画面に出る順 */
export const AI_FIELDS = [
  ['model', '使う AI'],
  ['where', 'AI を使う場面'],
  ['sends', 'AI に送るもの'],
  ['holds', '送らないもの'],
  ['shown', '児童の画面での出かた'],
];

/** 提供が終わった型番。書いてあったら、動いていないアプリの説明を出していることになる */
const RETIRED = /^gemini-(1\.|2\.0-)/;

/**
 * ai の書きまちがいを文で返す。無ければ空。
 *
 * @param {object} app data/apps.json の 1 件
 * @returns {string[]}
 */
export function aiProblems(app) {
  const { ai } = app;
  if (ai === undefined) return [];
  if (ai === null || typeof ai !== 'object' || Array.isArray(ai)) return ['ai の形が違う'];
  const out = [];
  if (!Object.hasOwn(AI_WHO_LABEL, ai.who)) out.push(`who:${ai.who}`);
  if (ai.place !== undefined && !Object.hasOwn(AI_PLACE, ai.place)) out.push(`place:${ai.place}`);
  for (const [key] of AI_FIELDS) {
    if (typeof ai[key] !== 'string' || !ai[key].trim()) out.push(`${key} が無い`);
  }
  if (RETIRED.test(ai.model ?? '')) out.push(`終わった型番:${ai.model}`);
  return out;
}

/**
 * 節 1 つぶんの HTML。ai が無いアプリでは 1 文字も出さない。
 *
 * ⚠️ 「AI を使っていません」とも出さない。書いていないことと、
 *    使っていないことは違う（account / storage と同じ考え方）。
 *
 * @param {object} app data/apps.json の 1 件
 * @returns {string}
 */
export function aiSection(app) {
  if (!app.ai || aiProblems(app).length) return '';
  const { ai } = app;
  const place = AI_PLACE[ai.place ?? 'api'];
  const facts = [
    ['動くとき', AI_WHO_LABEL[ai.who]],
    ...AI_FIELDS.map(([key, label]) => [label, ai[key]]),
    /* Google の Gemini API は、使う人を 18 歳以上としている */
    ...(place.age ? [place.age] : []),
  ];
  return `    <section class="manual__school ai-use" aria-labelledby="ai-title">
      <h2 id="ai-title">AI の使いかた</h2>
      <p class="manual__school-lead">${place.lead}</p>
      <dl class="manual__facts">
${facts.map(([k, v]) => `        <div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('\n')}
      </dl>
      <p class="manual__school-more">AI の答えには、まちがいが入ることがあります。評価や所見は、
        先生が読んで決めてください。くわしい取り扱いと問い合わせ先は、
        <a href="https://${esc(app.slug)}.giga-school.com/privacy.html">プライバシーポリシー</a>にあります。</p>
    </section>

`;
}
