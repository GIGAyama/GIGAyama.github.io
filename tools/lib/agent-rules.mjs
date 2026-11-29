/**
 * 配布先の .agents/rules/ に置く、エージェントの常時ルール（2026-11-29 から 2 本）。
 *
 *   gigaschool-standards.md   原則。Claude Code は CLAUDE.md の 1 行で取りこみ、いつも読む
 *   gigaschool-operations.md  検査の走らせ方と更新ログの書き方。Claude Code はコミットの前に読む
 *
 * Antigravity（Gemini）は .agents/rules/ を丸ごと読むので、どちらもいつも読む
 * （hook が無いので、手順の全文はこちらが担保する）。
 *
 * 2 本に分けたのは、全リポジトリを付けたセッションで CLAUDE.md とルールが
 * 44 本ぶん読みこまれ、始まった時点で指示だけで約 25 万字あったため。
 *
 * ⚠️ distribute.mjs（配る）と check-distribution.mjs（照合されているか）が、この 1 つの表を使う。
 *    片方にだけ足すと、配っているのに照合されない形に戻る（2026-08-29 に実測した穴）。
 */
export const AGENT_RULE_FILES = [
  ['agents/rules/gigaschool-standards.md', '.agents/rules/gigaschool-standards.md'],
  ['agents/rules/gigaschool-operations.md', '.agents/rules/gigaschool-operations.md'],
];

/** Claude Code が CLAUDE.md から取りこむのは、原則の 1 本だけ（手順は取りこまない） */
export const RULES_IMPORT_LINE = '@.agents/rules/gigaschool-standards.md';
