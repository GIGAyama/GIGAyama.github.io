/**
 * 配布先に置く .github/dependabot.yml の正本を、2 本のうちどちらにするか決める。
 *
 *   github/dependabot-npm.yml      … npm と GitHub Actions
 *   github/dependabot-actions.yml  … GitHub Actions だけ
 *
 * ── なぜ要るのか ──────────────────────────────────────
 *
 * 2026-11-28 に、艦隊の 36 本に Dependabot の PR が 144 本たまっていた。
 * dependabot.yml は 36 本それぞれの手書きで、中身は 33 通りあった。
 * 束ねる設定（groups）があったのは 2 本だけで、依存 1 つにつき PR が 1 本立っていた。
 * 正本にそろえて、ひと月ぶんを種類ごとに 1 本へ束ねる。
 *
 * ── どちらを選ぶか ────────────────────────────────────
 *
 * **初めて配るときに 1 回だけ選ぶ。** 選んだ結果は standards-map.json の行
 * （canonical）に残るので、2 回目からはその行が正になる。毎回選び直すと、
 * 人が対応表で切り替えた選択を、次の配布が黙って元に戻す。
 *
 *   ・いまの dependabot.yml が npm を見ている → npm 版
 *   ・いまの dependabot.yml が npm を見ていない → Actions だけの版。
 *     見ていないのには理由があることが多い（実行時の依存が無い、依存から作った
 *     vendor_*.html をコミットしていて、版だけを上げる PR が必ず赤くなる、など）。
 *     配る道具がその判断を勝手に覆さない
 *   ・dependabot.yml が無い → 依存があり、かつ依存から作る生成物を持たないときだけ
 *     npm 版（生成物を持つリポジトリは、上の 2 つ目と同じ理由で Actions だけ）
 *   ・package.json が無ければ、どの場合も Actions だけ（npm を見る先が無い）
 */

export const DEPENDABOT_LOCAL = '.github/dependabot.yml';
export const DEPENDABOT_NPM = 'github/dependabot-npm.yml';
export const DEPENDABOT_ACTIONS = 'github/dependabot-actions.yml';

/**
 * dependabot.yml が npm を見ているか。コメントの中の「npm」は数えない。
 *
 * @param {string} text dependabot.yml の中身
 * @returns {boolean}
 */
export function watchesNpm(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .some((line) => /^\s*-?\s*package-ecosystem:\s*["']?npm["']?\s*$/.test(line));
}

/**
 * package.json に、Dependabot が上げる相手が 1 つでもあるか。
 *
 * @param {object|null} pkg 読んだ package.json（無ければ null）
 * @returns {boolean}
 */
export function hasDependencies(pkg) {
  if (!pkg || typeof pkg !== 'object') return false;
  return ['dependencies', 'devDependencies', 'optionalDependencies']
    .some((key) => pkg[key] && typeof pkg[key] === 'object' && Object.keys(pkg[key]).length > 0);
}

/**
 * どちらの正本を配るか。
 *
 * @param {object} repo
 * @param {string|null} repo.current いまの .github/dependabot.yml（無ければ null）
 * @param {object|null} repo.pkg 直下の package.json（無ければ null）
 * @param {boolean} repo.generatesFromDeps 依存から作った生成物をコミットしているか
 * @returns {string} 正本の道（standards/ から下）
 */
export function pickDependabot({ current = null, pkg = null, generatesFromDeps = false } = {}) {
  if (!pkg) return DEPENDABOT_ACTIONS;
  if (typeof current === 'string') return watchesNpm(current) ? DEPENDABOT_NPM : DEPENDABOT_ACTIONS;
  return hasDependencies(pkg) && !generatesFromDeps ? DEPENDABOT_NPM : DEPENDABOT_ACTIONS;
}

/**
 * 配布先の作業ツリーから、pickDependabot に渡すものを読む。
 *
 * @param {string} repoDir
 * @param {{exists: (p: string) => boolean, read: (p: string) => string, join: (...p: string[]) => string}} fsLike
 */
export function dependabotFacts(repoDir, { exists, read, join }) {
  const at = (rel) => join(repoDir, ...rel.split('/'));
  let pkg = null;
  if (exists(at('package.json'))) {
    try { pkg = JSON.parse(read(at('package.json'))); } catch { pkg = null; }
  }
  return {
    current: exists(at(DEPENDABOT_LOCAL)) ? read(at(DEPENDABOT_LOCAL)) : null,
    pkg,
    /* 正本の vendor の道具（standards/vendor/）か、自前の生成物の検査があれば、
       依存の版を上げただけでは検査が通らない */
    generatesFromDeps: ['tools/vendor/build-vendor.mjs', 'tools/vendor/verify-generated.mjs', 'scripts/check-generated.mjs']
      .some((rel) => exists(at(rel))),
  };
}
