#!/usr/bin/env node
/**
 * =====================================================================
 * distribute.mjs — 正本（standards/）の更新を全リポジトリへ一括自動配布
 * =====================================================================
 *
 *   node tools/distribute.mjs              全ターゲットへ配布＆PRマージ
 *   node tools/distribute.mjs --dry-run    差分の確認のみ（push/PRしない）
 *   node tools/distribute.mjs --repo Typa  特定のリポジトリのみ対象
 *
 * ── なぜ要るのか ────────────────────────────────────────────────
 * standards/（正本）を直したあと、42本のリポジトリへ手作業でコピーして
 * PR を出す作業を完全に自動化し、「配布のとりのこし」をゼロにする。
 * GitHub Actions（auto-distribute.yml）からも直接呼び出される。
 * =====================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/* 置き場の一覧は check-drift.mjs から借りる。配る側と照合する側で別々に
   持つと、片方だけ直したときに「配ってはいるが誰も見ていない」置き場が生まれる。 */
import { NORMALIZERS, SKILL_ROOTS } from '../standards/check-drift.mjs';
/* 配布先ごとに埋める字。distribute.mjs は読みこむと配布が始まるので、
   テストできるように純関数だけ別ファイルへ置いてある。 */
import {
  loadApps, fillPlaceholders, hasUnfilledPlaceholder, hasUnfilledAppId,
} from './lib/app-placeholders.mjs';
/* 配ったあとに作り直すもの（sw.js の版、GAS への焼きこみ）。これも純関数を別置き。 */
import { regenerationCommands } from './lib/distribute-regenerate.mjs';
/* PR の題・本文・枝の名前。本文をシェルの文字列につなぐと、バッククォートの中が
   コマンドとして実行されて消える（2026-11-10。わけは lib/distribute-pr.mjs に）。 */
import { BRANCH_NAME, PR_TITLE, prCreateArgs } from './lib/distribute-pr.mjs';
/* dependabot.yml の 2 本の正本のうち、どちらを配るか（2026-11-29。わけは lib の冒頭に）。 */
import { DEPENDABOT_LOCAL, dependabotFacts, pickDependabot } from './lib/distribute-dependabot.mjs';
import { AGENT_RULE_FILES } from './lib/agent-rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const BASE_DIR = path.resolve(REPO_ROOT, '..');

const STANDARDS_DIR = path.join(REPO_ROOT, 'standards');
const APPS_JSON = path.join(REPO_ROOT, 'data', 'apps.json');
const STANDARDS_SKILLS_DIR = path.join(STANDARDS_DIR, 'skills');
/* ⚠️ ルールの正本は standards/agents/rules/ の下に置く（最重要ルール 3）。以前は配布元が
      .agents/rules/ を指していた。ポータル自身のローカルコピーが同時に正本
      でもある形で、どちらが正なのか決められなくなっていた。
      配るルールの表は tools/lib/agent-rules.mjs（原則と手順の 2 本）。 */
/* Claude Code の常時ルール。中身はルール正本を 1 行で取りこむだけの殻で、
   ルール本文は持たない（同じ文を 2 か所に置かないため）。
   Antigravity は .agents/rules/ を直接読むが、Claude Code は
   リポジトリ直下の CLAUDE.md しか読まないので、入口だけを別に配る。 */
const STANDARDS_CLAUDE_MD = path.join(STANDARDS_DIR, 'agents', 'CLAUDE.md');

/* Claude Code に実際の動きをさせるもの（hook とその設定）。
 *
 * ⚠️ ディレクトリまるごと（dirs）では配らない。standards/agents/hooks/ には
 *    *.test.mjs が同居していて、テストは配布物ではないため。
 *    1 本ずつここに並べるので、正本へ hook を足したらこの表にも 1 行足すこと。
 *
 * ⚠️ .claude/settings.json は配布物である。配布先で直しても他へは届かず、
 *    check-drift が赤くなる。各自の設定は .claude/settings.local.json に置く
 *    （あちらは配らないし、照合もしない）。 */
const AGENT_RUNTIME_FILES = [
  ['agents/settings.json', '.claude/settings.json'],
  ['agents/hooks/guard-canonical.mjs', '.claude/hooks/guard-canonical.mjs'],
  ['agents/hooks/announce-checks.mjs', '.claude/hooks/announce-checks.mjs'],
  ['agents/hooks/remind-changelog.mjs', '.claude/hooks/remind-changelog.mjs'],
  /* サブエージェント。大量のファイルを読むが結論だけ要る作業を、
     親のセッションの文脈を埋めずに回すため。 */
  ['agents/subagents/giga-auditor.md', '.claude/agents/giga-auditor.md'],
  ['agents/subagents/giga-migrator.md', '.claude/agents/giga-migrator.md'],
];
const DISTRIBUTION_JSON = path.join(HERE, 'distribution.json');

/**
 * 正本から消えたものを配布先からも消す。
 *
 * cpSync は重ねるだけで、消えたファイルには触れない。正本でスキルの名前を
 * 変えたり 1 本やめたりすると、古いほうが配布先に残りつづける。
 * check-drift は「余分なファイル」として赤くするので、配布のたびに
 * 全リポジトリが赤くなり、しかも直し方が配布では届かない。
 *
 * ⚠️ ただし、配布先が `unmanaged` に理由つきで宣言しているものは消さない。
 *    unmanaged は「ここは意図して別物を持っている」という宣言で、
 *    check-drift はそれを見て見逃す。配る側が問答無用で消すと、
 *    宣言したものほど黙って失われる。宣言の意味が逆になってしまう。
 *
 * @param {string[]} keep 消してはいけない相対名（unmanaged で宣言された分）
 */
function pruneRemoved(srcDir, dstDir, keep = []) {
  if (!fs.existsSync(dstDir)) return;
  const keepSet = new Set(keep);
  for (const name of fs.readdirSync(dstDir)) {
    if (fs.existsSync(path.join(srcDir, name))) continue;
    if (keepSet.has(name)) continue;
    fs.rmSync(path.join(dstDir, name), { recursive: true, force: true });
  }
}

/** standards-map.json の unmanaged から、その置き場の直下の名前を拾う */
function unmanagedUnder(repoDir, root) {
  const mapPath = path.join(repoDir, 'standards-map.json');
  if (!fs.existsSync(mapPath)) return [];
  let map;
  try { map = JSON.parse(fs.readFileSync(mapPath, 'utf8')); } catch { return []; }
  const rows = Array.isArray(map.unmanaged) ? map.unmanaged : [];
  const prefix = `${root}/`;
  return rows
    .map((u) => (u && typeof u.local === 'string' ? u.local.replace(/\/+$/, '') : ''))
    .filter((l) => l.startsWith(prefix))
    .map((l) => l.slice(prefix.length))
    .filter((n) => n && !n.includes('/'));
}

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const repoFilterIdx = args.indexOf('--repo');
const targetFilter = repoFilterIdx !== -1 ? args[repoFilterIdx + 1] : null;

// 台帳の読み込み
if (!fs.existsSync(DISTRIBUTION_JSON)) {
  console.error(`Error: ${DISTRIBUTION_JSON} not found.`);
  process.exit(1);
}

const ledger = JSON.parse(fs.readFileSync(DISTRIBUTION_JSON, 'utf-8'));
let targetRepos = ledger.targets || [];
if (ledger.skills && Array.isArray(ledger.skills.extra)) {
  targetRepos = Array.from(new Set([...targetRepos, ...ledger.skills.extra]));
}

if (targetFilter) {
  targetRepos = targetRepos.filter(r => r.toLowerCase() === targetFilter.toLowerCase());
}

console.log(`[Auto-Distribution] Processing ${targetRepos.length} target repositories (DryRun: ${isDryRun})...\n`);

const results = {
  updated: [],
  noChange: [],
  failed: []
};

const apps = loadApps(APPS_JSON, fs.readFileSync);

for (const repoName of targetRepos) {
  const repoDir = path.join(BASE_DIR, repoName);
  if (!fs.existsSync(repoDir)) {
    console.log(`[SKIP] Directory not found locally: ${repoDir}`);
    results.failed.push({ repo: repoName, error: 'Directory not found locally' });
    continue;
  }

  console.log(`========================================`);
  console.log(`Processing: ${repoName}`);

  const run = (cmd, ignoreError = false) => {
    try {
      return execSync(cmd, { cwd: repoDir, encoding: 'utf-8' }).trim();
    } catch (e) {
      if (!ignoreError) throw e;
      return '';
    }
  };

  try {
    /* 0. 配る前に、作業ツリーが片づいていることを確かめる。
     *
     * ⚠️ この配布は下で `git add .` してから main へ直接 merge・push する。
     *    つまり**そのとき作業ツリーに居たものは、何であれ既定ブランチへ運ばれる。**
     *
     *    2026-08-29、SchoolPlan_Editor でこれが起きた。書きかけの
     *    docs/manual/manual.md が「chore(standards): Sync with latest standards」
     *    という名前のコミットに巻きこまれ、レビュー前のまま main に載った。
     *    さらに、そのとき作業ブランチが出ていたので、そのブランチの未マージの
     *    コミットまで一緒に main へ入り、開いていた PR が「マージ済み」として
     *    閉じてしまった。
     *
     *    どちらも「配布に関係のないものを運ばない」で防げる。
     *    片づいていないリポジトリは、黙って飛ばす。42 本の途中で止めない。 */
    const before = run('git status --porcelain');
    if (before) {
      /* ⚠️ 決め打ちで 3 文字落とさないこと。run() が trim するので、
         1 行目だけ先頭の空白が消えていて 1 文字ずれる。 */
      const names = before.split('\n').map((l) => l.trim().replace(/^\S{1,2}\s+/, '')).filter(Boolean);
      console.log(`  [SKIP] 配る前から変更が ${names.length} 件あります`
        + `（${names.slice(0, 3).join(', ')}${names.length > 3 ? ' …' : ''}）。`);
      console.log('         この配布は作業ツリーごと既定ブランチへ運ぶので、'
        + 'コミットするか片づけてから配ってください');
      results.failed.push({ repo: repoName, error: `配る前から未コミットの変更が ${names.length} 件` });
      continue;
    }

    /* ⚠️ 既定ブランチから枝を出す。いま出ているブランチからではない。
     *    作業ブランチの上で配ると、そのブランチの未マージのコミットが
     *    配布の枝に乗り、下の merge でまとめて既定ブランチへ入る。 */
    const startBranch = run('git symbolic-ref --short refs/remotes/origin/HEAD', true)
      .replace('origin/', '') || 'main';
    /* ⚠️ --dry-run では枝を動かさない。「差分の確認のみ」と謳っているものが
       チェックアウトを変えると、確認のつもりで走らせた人の手元が変わる。 */
    if (!isDryRun) {
      run(`git fetch origin ${startBranch}`, true);
      run(`git checkout ${startBranch}`, true);
      run(`git reset --hard origin/${startBranch}`, true);
    } else if (run('git branch --show-current') !== startBranch) {
      console.log(`  [DRY-RUN] いまは ${run('git branch --show-current')} が出ています。`
        + `本番では ${startBranch} から配ります`);
    }

    // 1. Copy standards files based on standards-map.json
    const mapPath = path.join(repoDir, 'standards-map.json');
    if (fs.existsSync(mapPath)) {
      const map = JSON.parse(fs.readFileSync(mapPath, 'utf-8'));
      if (!Array.isArray(map.dirs)) map.dirs = [];

      /* Ensure all required skills are present in standards-map.json dirs.
       *
       * ⚠️ 置き場ごとに 1 行ずつ要る。canonical だけで「もう書いてある」と
       *    判定していたころは .claude/ の行があるだけで .agents/ の行が
       *    足されず、.agents/skills/ は一度も照合されないまま配られていた。
       *    照合されない配布物は、書き替えても緑のまま通る（2026-08-28 に実測）。 */
      const requiredSkills = ledger.skills?.required || [];
      let mapChanged = false;
      for (const skillName of requiredSkills) {
        const canonical = `skills/${skillName}`;
        for (const root of SKILL_ROOTS) {
          const local = `${root}/${skillName}`;
          if (!map.dirs.some(d => d.local === local)) {
            map.dirs.push({ canonical, local });
            mapChanged = true;
          }
        }
      }

      /* エージェントの常時ルールも対応表へ載せる。
       *
       * ⚠️ 配っているのに照合されていなかった。2026-08-29 に実測した:
       *    Typa の .agents/rules/gigaschool-standards.md に 1 行足しても
       *    check-drift は「✅ 正本と一致しています」で exit 0 を返した。
       *    理由が 3 つ重なっている。
       *      ・canonicalIndex の DISTRIBUTED_EXT に .md が無い
       *      ・findLookalikes は "." で始まる名前を歩かない（.agents/ を見ない）
       *      ・unregisteredSkills は skills/ の下しか見ない
       *    そして 42 本のどの standards-map.json にも、この行が無かった。
       *    2026-08-28 の「.agents/skills が無検査だった」とまったく同じ型で、
       *    あのときスキルは塞いだが、ルールファイル自身が取り残されていた。
       *
       *    files に明示登録すれば照合される（check-drift の files ループは
       *    拡張子を見ない。.md を外しているのは未登録さがしのほうだけ）。
       *
       * ⚠️ CLAUDE.md は「既に在るなら上書きしない」。独自の手引きを持つ
       *    リポジトリがあるので、その中身を配布で消さない。そのぶん
       *    対応表にも載せず、unmanaged への宣言を促す（下の step 3b）。 */
      if (!Array.isArray(map.files)) map.files = [];
      const ensureFile = (canonical, local) => {
        if (map.files.some((f) => f && f.local === local)) return;
        if ((map.unmanaged || []).some((u) => u && u.local === local)) return;
        map.files.push({ canonical, local });
        mapChanged = true;
      };
      /* 原則と手順の 2 本（2026-11-29 に分けた。表は tools/lib/agent-rules.mjs） */
      for (const [canonical, local] of AGENT_RULE_FILES) ensureFile(canonical, local);
      if (!fs.existsSync(path.join(repoDir, 'CLAUDE.md'))) {
        ensureFile('agents/CLAUDE.md', 'CLAUDE.md');
      }
      for (const [canonical, local] of AGENT_RUNTIME_FILES) ensureFile(canonical, local);

      /* dependabot.yml も正本から配る（2026-11-29）。
       *
       * 2026-11-28 に、Dependabot の PR が 36 本に 144 本たまっていた。
       * 手書きの設定が 33 通りあり、束ねる設定（groups）は 2 本にしか無かった。
       * 2 本の正本のどちらにするかは、対応表にまだ行が無いとき（＝初めて配るとき）
       * だけ選ぶ。選んだ結果はこの行の canonical に残るので、2 回目からはその行が正
       * （人が対応表で切り替えたものを、次の配布で覆さない）。 */
      ensureFile(pickDependabot(dependabotFacts(repoDir, {
        exists: fs.existsSync, read: (p) => fs.readFileSync(p, 'utf8'), join: path.join,
      })), DEPENDABOT_LOCAL);

      if (mapChanged) {
        fs.writeFileSync(mapPath, JSON.stringify(map, null, 2) + '\n', 'utf-8');
      }

      if (Array.isArray(map.files)) {
        for (const item of map.files) {
          const srcFile = path.join(STANDARDS_DIR, item.canonical);
          const dstFile = path.join(repoDir, item.local);
          if (!fs.existsSync(srcFile)) continue;

          /* 配布先ごとに埋める字（いまはアプリの表示名だけ）。
             そう宣言している対応表の行のときだけ中身を読む。ほかは
             読まずにそのまま複製する（画像などが来ても壊さないため）。 */
          const fillsName = Array.isArray(item.normalize) && item.normalize.includes('app-name');
          const rendered = fillsName
            ? fillPlaceholders(fs.readFileSync(srcFile, 'utf8'), apps.get(repoName))
            : null;

          /* ⚠️ normalize を見ずに上書きしない。
           *
           * 対応表の normalize は「配布先ごとに変えてよい場所」の宣言で、
           * check-drift は両側をプレースホルダーへそろえてから比べる。
           * ところが配布は正本をそのまま被せていたので、配布先が入れた値
           * （APP_ID、アプリの表示名、受け渡し口の置き場）は次の配布で消える。
           * 消えても drift は緑のままなので、誰も気づけない。
           *
           * 2026-08-28 に実測した被害:
           *   ・records-export.test.mjs の import 先を配布先で直しても、
           *     次の配布で '../js/…' に戻った。
           *   ・9 本すべての records-export.js が APP_ID='__APP_ID__'
           *     （正本のプレースホルダーそのもの）のまま公開されていた。
           *     appId が合わないと、配備されていても学習記録は 1 件も届かない。
           *
           * そこで「normalize したうえで一致しているなら、そのまま置く」。
           * 正本が本当に変わったときだけ上書きする。
           *
           * ⚠️ ただし 2026-08-30 に、この形だけでは足りないことが分かった。
           *    埋める役がどこにも居なかったので、配布先には正本の
           *    __APP_NAME__ が生のまま届き、normalize は「埋めた値」と
           *    「プレースホルダー」を同じ形へそろえてしまうため、
           *    ここで毎回 continue して永久に配りなおされなかった。
           *    9 本中 8 本が「このページは、__APP_NAME__の学習記録を…」と
           *    公開されていた。生のプレースホルダーは「配布先が決めた値」
           *    ではないので、先に弾く。 */
          if (Array.isArray(item.normalize) && item.normalize.length > 0
              && fs.existsSync(dstFile)) {
            let c = rendered ?? fs.readFileSync(srcFile, 'utf8');
            let l = fs.readFileSync(dstFile, 'utf8');
            if (!hasUnfilledPlaceholder(l)) {
              let known = true;
              for (const n of item.normalize) {
                const fn = NORMALIZERS[n];
                if (!fn) { known = false; break; }
                c = fn(c); l = fn(l);
              }
              // 差がプレースホルダーの中だけなら、配布先の値を残す
              if (known && c === l) continue;
            }
          }

          fs.mkdirSync(path.dirname(dstFile), { recursive: true });
          if (rendered === null) {
            fs.copyFileSync(srcFile, dstFile);
          } else {
            fs.writeFileSync(dstFile, rendered, 'utf8');
            if (hasUnfilledPlaceholder(rendered)) {
              console.warn(`  ⚠️ ${repoName}: ${item.local} のアプリ名を埋められなかった`
                + '（data/apps.json に この repo が無い）');
            }
          }

          /* __APP_ID__ は機械では埋められない（記録ハブの識別子で、slug とは
             別物）。残っていると学習記録が 1 件も届かないので、必ず知らせる。 */
          if (Array.isArray(item.normalize) && item.normalize.includes('app-id')
              && hasUnfilledAppId(fs.readFileSync(dstFile, 'utf8'))) {
            console.warn(`  ⚠️ ${repoName}: ${item.local} の __APP_ID__ が埋まっていない。`
              + '記録ハブへ学習記録が届かないので、手で決めて入れること');
          }
        }
      }
      if (Array.isArray(map.dirs)) {
        for (const item of map.dirs) {
          const srcDir = path.join(STANDARDS_DIR, item.canonical);
          const dstDir = path.join(repoDir, item.local);
          if (fs.existsSync(srcDir)) {
            fs.mkdirSync(dstDir, { recursive: true });
            fs.cpSync(srcDir, dstDir, { recursive: true });
          }
        }
      }
    }

    /* 2. スキルを置き場ごとに配る。
     *
     * Claude Code は .claude/skills/、Antigravity は .agents/skills/ を読む。
     * どちらも同じ正本の写しなので、同じ手で同じものを置く。
     * 置き場が増えたら SKILL_ROOTS に足すだけで、配布と照合の両方が付いてくる。
     *
     * ⚠️ 以前は .claude/ を「すでにある repo だけ」に配り、.agents/ は無条件に
     *    作っていた。片方が欠けた repo が黙って生まれるので、扱いをそろえる。
     * ⚠️ README.md を消して回っていたのもやめた。あれは check-drift が
     *    ディレクトリでないものまでスキルと数えていたための後始末で、
     *    原因のほうを直してある（standards/check-drift.mjs の unregisteredSkills）。 */
    for (const root of SKILL_ROOTS) {
      const dest = path.join(repoDir, ...root.split('/'));
      fs.mkdirSync(dest, { recursive: true });
      // その置き場について unmanaged で宣言されているものは残す
      const declared = unmanagedUnder(repoDir, root);
      pruneRemoved(STANDARDS_SKILLS_DIR, dest, declared);
      fs.cpSync(STANDARDS_SKILLS_DIR, dest, { recursive: true });
    }

    // 3. Antigravity の Workspace Rules
    const agentsRulesDir = path.join(repoDir, '.agents', 'rules');
    fs.mkdirSync(agentsRulesDir, { recursive: true });
    /* 原則（gigaschool-standards.md）と手順（gigaschool-operations.md）。Antigravity は
       .agents/rules/ を丸ごと読むので、両方を置く。Claude Code が取りこむのは原則だけ */
    for (const [canonical, local] of AGENT_RULE_FILES) {
      const src = path.join(STANDARDS_DIR, canonical);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(repoDir, local));
    }

    /* 3b. Claude Code の常時ルール（CLAUDE.md）。
     *
     * ⚠️ 2026-08-29 まで、ここに Claude Code 向けの同等物が無かった。
     *    .agents/rules/ は 43 本にあるのに CLAUDE.md は 3 本しかなく、
     *    40 本で Claude Code は Zero-CDN も Zero-PII も正本同期ルールも
     *    知らないままセッションを始めていた。スキルは配ってあるが、
     *    スキルは「呼ばれたときだけ」読まれるので代わりにならない。
     *
     * ⚠️ 既に在るものは上書きしない。独自の手引きを持つリポジトリ
     *    （Werewolf・Reflection_Journal・XXX_automatic）の中身を配布で消さない。
     *    そのぶん、冒頭の取りこみ 1 行が在ることを
     *    tools/check-distribution.mjs が見ている。 */
    const claudeMdPath = path.join(repoDir, 'CLAUDE.md');
    if (fs.existsSync(STANDARDS_CLAUDE_MD) && !fs.existsSync(claudeMdPath)) {
      fs.copyFileSync(STANDARDS_CLAUDE_MD, claudeMdPath);
    }

    /* 3c. hook とその設定。
     *
     * 最重要ルール 3「個別リポジトリを直接修正しない」は、これまで文書にしか
     * 無かった。この艦隊でいちばん多い事故の型（配布先の写しを直す → 次の配布で
     * 消える → 他の 41 本には最初から届いていない）は、どの段階でもエラーが
     * 出ない。だから PreToolUse で機械的に止める。 */
    for (const [canonical, local] of AGENT_RUNTIME_FILES) {
      const src = path.join(STANDARDS_DIR, canonical);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(repoDir, local);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }

    // 4. Ensure eslint.config.js ignores .agents/** and .claude/**
    const eslintConfigPath = path.join(repoDir, 'eslint.config.js');
    if (fs.existsSync(eslintConfigPath)) {
      let eslintConfig = fs.readFileSync(eslintConfigPath, 'utf-8');
      if (eslintConfig.includes('.claude/**') && !eslintConfig.includes('.agents/**')) {
        eslintConfig = eslintConfig.replace("'.claude/**'", "'.claude/**', '.agents/**'");
        fs.writeFileSync(eslintConfigPath, eslintConfig, 'utf-8');
      }
    }

    // 5. Ensure vitest doesn't run skills test runner
    const pkgJsonPath = path.join(repoDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
      const isVitest = (pkg.devDependencies && pkg.devDependencies.vitest) || (pkg.dependencies && pkg.dependencies.vitest) || (pkg.scripts && pkg.scripts.test && pkg.scripts.test.includes('vitest'));
      if (isVitest) {
        const vitestConfigPath = path.join(repoDir, 'vitest.config.ts');
        const vitestConfigJsPath = path.join(repoDir, 'vitest.config.js');
        if (!fs.existsSync(vitestConfigPath) && !fs.existsSync(vitestConfigJsPath)) {
          const content = `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({\n  test: {\n    exclude: ['**/node_modules/**', '**/dist/**', '**/.claude/**', '**/.agents/**', '**/cypress/**'],\n  },\n});\n`;
          fs.writeFileSync(vitestConfigPath, content, 'utf-8');
        }
      }
    }

    /* 5b. 配ったもの**から作るもの**を作り直す。
     *
     *    写しの中には、配布先で別のものの材料になっているものがある。
     *    web/giga-app-links.js は静的 PWA の sw.js が先読みし（13 本）、GAS の
     *    アプリでは giga_links.html に焼きこまれる（7 本）。records-export.* も
     *    先読みに載る。写して `git add .` するだけだと、**材料だけ新しく、作った
     *    ものは古いまま**の main ができる。2026-08-30 の配布がそれで、6 本が
     *    `build-sw.mjs --check`、7 本が `build-app-links.mjs --check` で赤くなった。
     *    赤いだけならまだよい。sw.js の版が変わらないので、**子どもの端末には
     *    新しい中身が一度も届かない**（2026-08-21 と同じ型）。
     *
     *    何を走らせるかは tools/lib/distribute-regenerate.mjs が「在る道具」から
     *    決める。失敗したら、このリポジトリには配らない。材料だけ新しい main を
     *    作らないため。作業ツリーは配る前の状態へ戻す（0 で片づいていることを
     *    確かめてあるので、戻して失うものは無い）。 */
    let regenFailed = null;
    for (const { cmd, why } of regenerationCommands(repoDir)) {
      try {
        const out = run(cmd);
        const last = out.split('\n').filter(Boolean).pop() || '';
        console.log(`  [REGEN] ${cmd} … ${why}${last ? `（${last}）` : ''}`);
      } catch (e) {
        const said = String(e.stderr || e.stdout || e.message || '').trim().split('\n').filter(Boolean).slice(-2).join(' / ');
        regenFailed = `${cmd} が失敗しました: ${said}`;
        break;
      }
    }
    if (regenFailed) {
      console.log(`  [SKIP] ${regenFailed}`);
      console.log('         材料だけ新しい main を作らないよう、このリポジトリには配りません');
      if (!isDryRun) { run('git checkout -- .', true); run('git clean -fd', true); }
      results.failed.push({ repo: repoName, error: regenFailed });
      continue;
    }

    /* 6. Check for git diff。ここに残っている変更は、上の 0 で片づいていることを
     *    確かめてあるので、すべてこの配布が書いたものである。 */
    const status = run('git status --porcelain');
    if (!status) {
      console.log(`  [OK] Up to date (No diff in ${repoName})`);
      results.noChange.push(repoName);
      continue;
    }

    console.log(`  [DIFF DETECTED] Changes found in ${repoName}`);

    if (isDryRun) {
      console.log(`  [DRY-RUN] Would commit and push to ${repoName}`);
      results.updated.push(repoName);
      continue;
    }

    // Determine default branch
    let defaultBranch = 'main';
    try {
      defaultBranch = run('git symbolic-ref --short refs/remotes/origin/HEAD').replace('origin/', '') || 'main';
    } catch {
      try {
        defaultBranch = run('git branch --show-current') || 'main';
      } catch {
        defaultBranch = 'main';
      }
    }

    // Checkout branch, commit, push
    run(`git checkout -B ${BRANCH_NAME}`);
    run('git add .');
    run(`git commit -m "${PR_TITLE}"`, true);
    run(`git push -u origin ${BRANCH_NAME} --force`);

    // Create PR
    /* ⚠️ シェルを通さない（execFile に配列で渡す）。本文のバッククォートが
          コマンドとして実行され、43 本の PR から 2 語が消えていた（2026-11-10）。 */
    try {
      execFileSync('gh', prCreateArgs(ledger.owner || 'GIGAyama', repoName, defaultBranch),
        { cwd: repoDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      /* もう同じ枝の PR が開いているときもここに来る（それは正しい状態） */
      console.log(`  PR creation note: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
    }

    // Merge PR
    let merged = false;
    const mergeCmds = [
      `gh pr merge ${BRANCH_NAME} --repo GIGAyama/${repoName} --admin --merge --delete-branch`,
      `gh pr merge ${BRANCH_NAME} --repo GIGAyama/${repoName} --merge --delete-branch`,
      `gh pr merge ${BRANCH_NAME} --repo GIGAyama/${repoName} --squash --delete-branch`,
      `gh pr merge ${BRANCH_NAME} --repo GIGAyama/${repoName} --auto --merge`
    ];

    for (const mCmd of mergeCmds) {
      try {
        run(mCmd);
        console.log(`  [MERGED] PR successfully merged for ${repoName}`);
        merged = true;
        break;
      } catch {}
    }

    run(`git checkout ${defaultBranch}`, true);
    /* ⚠️ マージできなかったものを「配った」に数えない。
     *    2026-11-10 まで、上の 4 通りも下の直接マージもぜんぶ失敗したときに、
     *    何も言わずに results.updated へ入れていた（catch {} が握りつぶしていた）。
     *    配布は「Updated/Merged: 43 / Failed: 0」で緑に終わり、main は古いまま残る。
     *    あとから check-distribution が拾うが、**配布の記録には理由が残らない**。 */
    let landed = merged;
    let mergeError = '';
    if (!merged) {
      // Direct merge fallback for forked repos
      try {
        run(`git merge ${BRANCH_NAME} --no-edit`);
        run(`git push origin ${defaultBranch}`);
        console.log(`  [DIRECT MERGE] Merged directly to origin/${defaultBranch} for ${repoName}`);
        landed = true;
      } catch (e) {
        mergeError = String(e.stderr || e.message || '').trim().split('\n').filter(Boolean).pop() || '';
        /* 途中まで進んだ merge を残さない。次の配布が「片づいていない」で飛ばしてしまう */
        run('git merge --abort', true);
        run(`git reset --hard origin/${defaultBranch}`, true);
      }
    } else {
      run('git pull', true);
    }

    if (landed) {
      results.updated.push(repoName);
    } else {
      const error = `PR は作りましたが、マージできませんでした${mergeError ? `（${mergeError}）` : ''}`;
      console.log(`  [FAILED] ${error}`);
      results.failed.push({ repo: repoName, error });
    }
  } catch (err) {
    console.error(`  [ERROR] Failed for ${repoName}: ${err.message}`);
    results.failed.push({ repo: repoName, error: err.message });
  }
}

console.log('\n========================================');
console.log('AUTO-DISTRIBUTION SUMMARY:');
console.log(`Total Targets : ${targetRepos.length}`);
console.log(`Updated/Merged: ${results.updated.length}`);
console.log(`Already Synced: ${results.noChange.length}`);
console.log(`Failed        : ${results.failed.length}`);
console.log('========================================');

/* 落ちた理由を最後にまとめて出す。43 本ぶんの記録の途中に散らばっていると、
   読む人は数字（Failed: 2）しか見ない。Issue に貼られるのも、この末尾。 */
for (const { repo, error } of results.failed) {
  console.log(`❌ ${repo}: ${String(error).split('\n')[0]}`);
}

if (results.failed.length > 0) {
  process.exit(1);
}
