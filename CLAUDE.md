# GIGAyama.github.io — Claude Code 開発ガイド

@.agents/rules/gigaschool-standards.md

本リポジトリは、GIGAスクールWebアプリ群（giga-school.com）の旗艦ポータル兼共通コードの正本（Single Source of Truth）です。

⚠️ **上の 1 行を消さないこと。** 艦隊共通のルール（Zero-CDN・Zero-PII・正本同期）は
`standards/agents/rules/gigaschool-standards.md` に 1 本だけ置いてあり、
Claude Code はこの取りこみを通して読む。検査の走らせ方と更新ログの書き方の全文は
`standards/agents/rules/gigaschool-operations.md`（取りこまない。コミットの前に読む）。
以下はポータル固有の話だけを書く。

## マスター仕様書
本システムの全体像、アーキテクチャ、データフロー、障害教訓については、以下を参照してください：
- [SYSTEM_MASTER.md](docs/architecture/SYSTEM_MASTER.md)

## 運用の手順書
- [PAT_TOKEN の設定と更新](docs/operations/pat-token.md) — 正本の自動配布が
  42 本まとめて 403 で落ちたら、まずここを読む（トークンの未設定か期限切れ）

## 開発・改修時の最重要ルール
1. **Zero External CDN**: 外部CDN（unpkg, cdnjs, Google Fonts等）のランタイム読み込み禁止。
   自己ホストの道具は正本にある。書体は `standards/fonts/`（GAS 向けの `data:` URI 埋めこみ
   `embed: true` も持つ）、ライブラリとアイコンは `standards/vendor/`。
   **アイコンは webfont を取りこまない。使っている分の SVG だけを `mask-image` にする**
   （bootstrap-icons 丸ごと 229KB → 使用分 10〜35KB）。
   ⚠️ **静的検査が「0 件」でも信じないこと。** 2026-08-28、スキームを省いた `//cdn…`、
   `<img src>`、印刷ウィンドウの中の `@import` の 3 件が検査を素通りしていた。
   どれも実ブラウザに読ませて通信を記録して見つけた。
   **その手順は `standards/web/verify-no-external.mjs` にしてある**（2026-08-29）。
   実行時に組み立てた URL は静的検査には原理的に見えないので、こちらでしか出ない。
   週次の巡回は `.github/workflows/verify-runtime.yml`。
   ⚠️ その 3 件は、エージェント用の `lint-giga` だけ直して **CI 側の
   `B_NO_CDN_CODE`（`standards/lib/giga-v5-checks.mjs`）は 2026-09-02 まで穴のまま**
   だった。同じ教訓を 2 か所の検査に落とすときは、両方を `lessons.json` の
   `guardedBy` に書くこと（片方だけ書くと、もう片方は直っていなくても緑に見える）。
2. **Zero PII**: 児童の個人情報を一切扱わない（Local First）。
3. **正本同期の徹底**: 共通コード（SW生成、検査、records等）は `standards/` 配下を正本とし、個別リポジトリを直接修正しない。
4. **SW版数整合性**: `tools/build-sw.mjs` を通じてファイル内容からキャッシュ版数を刻む。
5. **検査は、順番で結果が変わってはいけない。** 生成物の検査は「コミットされている
   中身」と比べる（`standards/vendor/verify-generated.mjs`）。作業ツリーのファイルと
   比べる書き方に戻さないこと。2026-08-28、`ci = npm run build && npm run verify` と
   書いていた 10 本すべてで、わざと壊した生成物が素通りした（build が控えを取る前に
   生成物を上書きするため）。**検査を足したら、それを呼ぶ側まで見ること。**
   同じ日に、`verify` を書いたのにワークフローが一度も呼んでいない repo が 6 本あった。

## 主要コマンド

⚠️ このリポジトリに `package.json` は無い。`npm test` は動かないので使わないこと
（2026-08-28 まで、この表に `npm test` と書いてあった）。

```bash
# テスト（CI と同じ順。.github/workflows/standards-ci.yml が正）
node --test standards/lib/*.test.mjs
node --test standards/gas/*.test.mjs
node --test standards/check-drift.test.mjs
node --test standards/sw/*.test.mjs
node --test standards/web/*.test.mjs
node --test standards/fonts/*.test.mjs
node --test standards/vendor/*.test.mjs
node --test standards/records/records-export.test.mjs
node --test standards/agents/hooks/*.test.mjs
node --test tools/*.test.mjs tools/lib/*.test.mjs tools/mcp/*.test.mjs
node --test standards/skills/*/scripts/*.test.mjs
node tools/check-ci-coverage.mjs       # 書いたテストが、どこかのワークフローから呼ばれているか

# 正本ドリフト検査（--standards は必須。省くと exit 2）
node standards/check-drift.mjs --standards standards
node tools/check-lessons.mjs           # 教訓が検査に落ちているか（書いた検査が実在するか）

# SW版数検査 / 配布状況監査 / 正本一括配布
node tools/build-sw.mjs --check
node tools/check-outputs.mjs           # 組み直したものが朝の PATHS に並んでいるか
node tools/check-no-external.mjs       # 配信するページが外から読み込んでいないか（Zero-CDN）
node tools/check-distribution.mjs --skip-repo-list
node tools/distribute.mjs --dry-run

# 艦隊の状態（42本を1回で読む。1本ずつ歩くと文脈が埋まる）
node tools/fleet-status.mjs --todo     # 違反 → 直し方 → 使う正本の道具
node tools/fleet-ci.mjs                # 配布先の main で、いま赤いワークフロー（GitHub を読む）
node tools/fleet-prs.mjs --dry-run     # 配布先の open な PR。毎晩これが入れてよいものをマージする
node tools/fleet-branches.mjs          # 配布先の作業済みの枝。毎晩これが消す（--delete で消す）
node tools/verify-runtime.mjs          # 公開中の画面を実ブラウザで巡回して実測
node standards/skills/giga-measure/scripts/measure-ui.mjs   # 手元の画面を実ブラウザで測る（配布先では .claude/skills/ の下）
node tools/register-repos.mjs          # 台帳に無いリポジトリを、足すか人に聞くか（--apply で書く）
```

## ひとりでに回るもの・人に届くもの（2026-11-10 から）

| いつ | 何が | どのワークフロー |
| --- | --- | --- |
| 毎朝と、その半日後 | 更新情報・紹介ページ・マニュアルを組み直してコミット。足りない画面写真の控えも作る。つまずいた 1 本だけ前の日のまま残し、ほかは公開する | `sync-updates.yml` |
| 毎朝 | 増えたリポジトリを台帳に足して、配布を起こす | `check-distribution.yml`（`register-repos.mjs`） |
| 毎朝・配布のあと | 配っていない正本が無いか | `check-distribution.yml` |
| 毎朝 | 配布先 43 本の main の CI・配布のトークンの期限 | `fleet-health.yml` |
| 毎晩 | 配布先の Dependabot の PR を、入れてよいものはマージ。残りと 14 日以上開いている PR を知らせる | `fleet-prs.yml`（`fleet-prs.mjs`） |
| 毎晩・PR のあと | 配布先の作業済みの枝（中身がもう main に入ったもの）を消す。1 晩に 300 本まで | `fleet-prs.yml`（`fleet-branches.mjs`） |
| 週 1 回 | 公開中の画面を実ブラウザで巡回（`--strict`） | `verify-runtime.yml` |
| `standards/` を main に入れたとき | 正本を全リポジトリへ配る | `auto-distribute.yml` |

**どれも、赤くなったら Issue が 1 本立ち、緑に戻ったら自分で閉じる**（`tools/report-issue.mjs`）。
2026-09-19 から 52 日、配布のとりのこしは毎朝おなじ 1 行で赤かったが、誰にも届いていなかった。
セッションを始めたら、開いている Issue を先に見ること（題が 🔴 で始まるもの）。

⚠️ **予約で走るワークフローを足したら、最後に `report-issue.mjs` を呼ぶこと。**
呼んでいなければ `tools/report-issue.test.mjs` が落とす。`--key` は検査ごとに別にする
（同じだと、片方の緑がもう片方の赤を閉じる）。
⚠️ **朝の流れに手順を足すときは `tools/run-step.mjs` を通すこと。** 素で呼ぶと、その手順の
つまずき 1 つで、残りの更新が全部止まる（2026-11 に 14 回つづいた。SYSTEM_MASTER §4.1）。
⚠️ **テストを足したら `standards-ci.yml` に並べること。** 並べ忘れは
`tools/check-ci-coverage.mjs` が名指しで落とす（2026-11-10 まで 2 本が呼ばれていなかった）。
⚠️ **台帳の本数をテストに直書きしない。** 朝の流れが自分で足すので、足した朝に必ず落ちる。
⚠️ 朝の流れが機械で足すのは「`standards-map.json` を持つリポジトリ」だけ。`excluded` の理由と、
トップのカード（`data/apps.json`・`index.html`・画面写真）は人が決める。

## エージェントの置き場（Claude Code と Antigravity）

| 置き場 | 誰が読むか | 中身 |
| --- | --- | --- |
| `.claude/skills/<名前>/` | Claude Code | 正本 `standards/skills/` へのシンボリックリンク |
| `.agents/skills/<名前>/` | Antigravity（Gemini） | 同上 |
| `.agents/rules/gigaschool-standards.md` | Antigravity・Claude Code（`CLAUDE.md` から取りこむ） | 原則。正本 `standards/agents/rules/` へのシンボリックリンク |
| `.agents/rules/gigaschool-operations.md` | Antigravity（Claude Code はコミットの前に読む） | 検査の走らせ方と更新ログの書き方の全文。同上 |
| `CLAUDE.md`（リポジトリ直下） | Claude Code | 上のルールを `@` で取りこむ。正本は `standards/agents/CLAUDE.md` |
| `.claude/settings.json` ＋ `.claude/hooks/` | Claude Code | 正本 `standards/agents/`。`guard-canonical` は配布先でだけ働く（下記）。`remind-changelog` は**ポータルでも働く** |
| `.claude/agents/` | Claude Code | 正本 `standards/agents/subagents/`。`giga-auditor`（疑う側に立って調べる）と `giga-migrator`（v5 ゲートを 1 本ずつ移行する） |
| `.mcp.json` ＋ `tools/mcp/` | Claude Code | **ポータルだけ**。艦隊を横断する問いは正本を持つ側でしか答えられない |

**MCP は `tools/fleet-status.mjs` の薄い皮。正本はスクリプト側に置く。**
逆順に作ると、正本を持たないラッパだけが増えて食い違う。
`@modelcontextprotocol/sdk` は入れていない（ポータルに `package.json` を持たない方針を崩さないため、
stdio の JSON-RPC を Node 標準だけで書いてある）。

**ルール 3 は、配布先では hook が機械的に止める。**
`guard-canonical.mjs`（PreToolUse）が `standards-map.json` を読み、正本のコピーを
直接編集しようとしたら exit 2 で止めて直し方を返す。判定表を自前で持たないので、
正本を 1 本足しても hook 側の直し忘れが起きない。
`unmanaged` で宣言された場所は止めない（宣言の意味が逆になるため）。
**ポータルでは働かない**（`standards/check-drift.mjs` の有無で判定）。正本を持つ側で
止めると正本そのものが直せなくなる。
`announce-checks.mjs`（SessionStart）は、そのリポジトリに**実在する**検査だけを出す。

**更新ログの書き忘れは、`remind-changelog.mjs`（PreToolUse・`Bash`）が止める。**
使う人から見て変わる直しを `docs/CHANGELOG.md` 無しでコミットしようとしたとき、
**1 回だけ** exit 2 で止めて書き方を返す。もう一度同じコマンドを走らせれば通る
（使う人から見て何も変わらない直しのための逃げ道。塞ぐと嘘の更新ログが足される）。
2026-08-31、スキルを 42 本へ配り終えた日に数えたら書いていたのは **0 本**だった。
配ったことと使われていることは別なので、`node tools/fleet-status.mjs --todo` の
「更新ログが1行も無い」の本数で見届ける。
**ポータルでも働く**（`.claude/settings.json` はポータル専用。この hook だけを持ち、
`guard-canonical` は入れない）。

⚠️ **hook は必ず fail-open。** 読み込みでも解析でも、おかしければ黙って通す。
壊れた hook が 42 本の編集を止めるほうが、防ごうとしている事故よりはるかに重い。

⚠️ **Claude Code と Antigravity で読む場所が違う。** Antigravity は `.agents/rules/` を
直接読むが、Claude Code はリポジトリ直下の `CLAUDE.md` しか読まない。
2026-08-29 まで後者を配っていなかったので、**40 本で Claude Code だけが
Zero-CDN も Zero-PII も知らないまま作業を始めていた。**
ルール本文は 1 本のまま、入口だけを 2 か所に置いて解いてある。

⚠️ **いつも読む指示を太らせない（2026-11-29）。** 全リポジトリを付けたセッションでは、
各リポジトリの `CLAUDE.md` と取りこむルールが 44 本ぶん読みこまれ、指示だけで約 25 万字あった。
だから原則（`gigaschool-standards.md`）と手順（`gigaschool-operations.md`）を分け、
Claude Code が取りこむのは原則だけにした（Antigravity は `.agents/rules/` を丸ごと読む）。
原則は 2,500 字、配る `CLAUDE.md` は 600 字までにしてあり、超えると
`tools/lib/agent-rules.test.mjs` が落とす。手順や説明は手順の側に足すこと。

**ポータルは正本を持つ側なので、写しを作らずリンクを張る。**
配布先には `distribute.mjs` が両方の置き場へ**写す**（`SKILL_ROOTS`）。
どちらの置き場も `standards-map.json` の `dirs` に 1 行ずつ登録され、
`check-drift.mjs` が両方を照合する。**片方だけ登録すると、もう片方は
書き替えても緑のまま通る**（2026-08-28 に実測して直した）。
