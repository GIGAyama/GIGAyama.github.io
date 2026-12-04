# GIGAスクール Webアプリケーション群 マスターアーキテクチャ仕様書 (SYSTEM MASTER)

本ドキュメントは、`GIGAyama`（giga-school.com）における40以上の教育用Webアプリケーション群、旗艦ポータル、共通正本同期システム、およびGitHub Actions自動化パイプラインの**全体設計・運用思想・障害教訓を網羅した最高位のマスター仕様書（引き継ぎ書）**です。

人間だけでなく、**Antigravity（Gemini）および Claude Code のAI開発エージェントが、本システムのリードエンジニアと同等の高次元な文脈を瞬時にロードし、逸脱のない自律開発を行うための正本コンテキスト**として機能します。

---

## 1. システムミッションと基本思想 (Mission & Principles)

### 1.1 ミッション
- **公立小学校の教育現場におけるICT活用の最大化**: 児童が直感的に使え、教員が授業で即座に活用できるWebアプリを無償・高品質で提供する。
- **自律的・持続可能な運用（運用コスト月0円）**: GitHub Pages、GitHub Actions、GitHub Issues、Gemini API等の無料枠を極限まで活用し、インフラ維持費0円で完全自律稼働させる。

### 1.2 3大絶対設計原則 (Core Invariants)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                             3大絶対設計原則                                   │
├──────────────────────────┬──────────────────────────┬───────────────────────┤
│ 1. Zero External CDN     │ 2. Zero PII              │ 3. Local First &      │
│    (外部CDNゼロ・自己完結)│    (個人情報ゼロトラスト) │    Deterministic SW   │
├──────────────────────────┼──────────────────────────┼───────────────────────┤
│ ・学校フィルタリング対策 │ ・児童の氏名・番号・写真 │ ・学習ログはブラウザ内│
│ ・オフライン完全動作     │   を一切入力・保存しない │   (IndexedDB/Storage) │
│ ・外部ホスト依存を根絶   │ ・暗号化ID・匿名化の徹底 │ ・SWキャッシュ版数は  │
│ ・全アセットをバンドル   │ ・外部サーバー送信禁止   │   成果物から自動算出  │
└──────────────────────────┴──────────────────────────┴───────────────────────┘
```

1. **Zero External CDN（完全自己完結）**:
   - 学校現場のネットワークは `i-FILTER` などの強固なフィルタリングや、時に不安定な回線環境にあります。
   - `cdnjs`, `unpkg`, `Google Fonts`, `jsdelivr` 等の外部CDNからのランタイム読み込みは**原則禁止**。
   - ライブラリ、フォント、アイコン、スタイルはすべてビルド時にバンドルするか、リポジトリ内に静的配置します。
2. **Zero PII（個人情報ゼロトラスト）**:
   - 児童の氏名、出席番号、顔写真、学級名などの個人特定可能情報（PII）は**絶対にコード・ログ・通信に含めない**。
   - 学習履歴やスコアはブラウザ内（localStorage / IndexedDB）で完結させ、外部データベースへの送信は行いません。
3. **Local First & Deterministic SW（決定論的PWA版管理）**:
   - 児童が一度開いたアプリは、オフラインでも完全に動作するPWA（Progressive Web App）として構築。
   - Service Worker（`sw.js`）のキャッシュ名・版数は、人手で更新するのではなく、**ファイルの中身のハッシュから自動生成**し、版ずれ・キャッシュ事故を防止します。

---

## 2. 全体アーキテクチャとデータフロー (System Topology)

```mermaid
graph TD
    subgraph Flagship ["旗艦ポータル: GIGAyama.github.io (giga-school.com)"]
        Standards["standards/ (正本・Single Source of Truth)<br/>├── sw/ (SW版数自動生成スクリプト)<br/>├── lib/ (品質ゲート・検査モジュール)<br/>├── records/ (学習ログ study.v1 規格)<br/>├── web/ (giga-sw-updater 等のUIモジュール)<br/>└── skills/ (Antigravity / Claude Code 共通スキル)"]
        DistTool["tools/distribute.mjs<br/>(正本自動配布・PR自動マージ)"]
        CheckDist["tools/check-distribution.mjs<br/>(逆向き常時同期監視)"]
        SyncTool["tools/sync-updates.mjs<br/>tools/build-articles.mjs<br/>tools/build-devlog.mjs"]
        PortalApp["ポータル本体<br/>(index.html / /apps/ / /devlog/ / sitemap)"]
    end

    subgraph AppRepos ["各Webアプリ群 (42+ Repositories)"]
        AppCode["アプリ本体 (Vanilla JS / Vite / GAS)"]
        StandardsMap["standards-map.json (正本対応定義)"]
        LocalCI[".github/workflows/ci.yml<br/>(check-drift.mjs & build-sw --check)"]
        NoteDocs["docs/note/note-article.md<br/>docs/devlog/*.md"]
    end

    subgraph SocialAuto ["SNS・プロモーション自動化: XXX_automatic"]
        Launcher["投稿ランチャー (PWA + GitHub Issues)"]
        GenWorkflow["Gemini API 連携ワークフロー<br/>(X・note 投稿草案自動生成)"]
    end

    %% 正本の配布と監視
    Standards -->|standards/ 更新時 (auto-distribute.yml)| DistTool
    DistTool -->|一括クローン & PR自動マージ| AppRepos
    CheckDist -.->|毎朝 逆向き検査 (check-distribution.yml)| AppRepos
    LocalCI -->|PR/Push時に正本と突合| Standards

    %% 記事・更新情報の集約
    NoteDocs -->|毎朝 自動取得 (sync-updates.yml)| SyncTool
    SyncTool -->|静的HTML・インデックス生成| PortalApp

    %% プロモーション連携
    AppCode -->|README・MANUAL収集| GenWorkflow
    GenWorkflow -->|朝夜の投稿案内| Launcher
```

---

## 3. 正本（Canonical）同期アーキテクチャ

各アプリは「自己完結」で動作する必要があるため、共通コードを npm パッケージ等で実行時ロードするのではなく、**「正本をローカルにコピー配置し、差分（ドリフト）をCIで機械的に監視する」** アプローチを採用しています。

### 3.1 正本管理の仕組み
- **正本の置き場**: `GIGAyama.github.io/standards/`
- **配布台帳**: `GIGAyama.github.io/tools/distribution.json`
  - `targets`: コード正本を配る先（Vite系、静的HTML系、GAS系など約32リポジトリ）
  - `skills.extra`: コードは持たないが開発スキルを配る先（約10リポジトリ）
  - `excluded`: 配布対象外（理由が必須）
- **アプリ側マッピング**: 各リポジトリ直下の `standards-map.json`
  ```json
  {
    "files": [
      { "canonical": "sw/build-sw-static.mjs", "local": "tools/build-sw.mjs" },
      { "canonical": "lib/giga-v5-checks.mjs", "local": "scripts/lib/giga-v5-checks.mjs" }
    ],
    "dirs": [
      { "canonical": "skills/devlog-article", "local": ".claude/skills/devlog-article" },
      { "canonical": "skills/note-article",   "local": ".claude/skills/note-article" }
    ]
  }
  ```

### 3.2 同期・検証の自動化ロジック
1. **配布先でのドリフト検知（Pull側検知）**:
   - 各アプリの CI（`ci.yml`）で `GIGAyama.github.io` をチェックアウトし、`check-drift.mjs` を実行。正本と1文字でも乖離があればCIが赤になり、個別リポジトリでの無断改変を阻止。
2. **正本側からの自動配布（Push側同期）**:
   - `GIGAyama.github.io` の `standards/` が更新されると、`auto-distribute.yml` が発火。
   - `tools/distribute.mjs` が全リポジトリを走査し、ブランチ作成・コミット・PR発行・自動マージ（`gh pr merge`）を一括実行。
   - ⚠️ **この経路は `PAT_TOKEN`（リポジトリをまたげるトークン）が無いと 1 本も配れません。**
     Actions 既定の `GITHUB_TOKEN` は自分のリポジトリにしか書けないため、
     他の 42 本への push はすべて 403 になります。設定手順と期限切れ時の対処は
     [`docs/operations/pat-token.md`](../operations/pat-token.md) を参照。
   - `normalize`（配布先ごとに変えてよい場所）が宣言されているファイルは、
     正規化したうえで一致していれば上書きしません。ここを見ないと、
     配布先が入れた値（`APP_ID` など）が配布のたびに消えます。
3. **正本側からの逆向き監視（漏れ検知）**:
   - `check-distribution.yml` が毎朝定期実行され、全配布先のリポジトリが正本と完全一致しているかを逆向きに監査。
4. **増えたリポジトリの自動登録**（2026-11-10 から）:
   - 同じ `check-distribution.yml` の先頭で `tools/register-repos.mjs --apply` が走る。
     `standards-map.json` を持つ新しいリポジトリを `tools/distribution.json` の `targets` に足し、
     main へコミットして、配布（`auto-distribute`）を `workflow_dispatch` で起こす。
   - ⚠️ 足すのは「対応表を持つもの」だけ。持たないもの・fork・アーカイブ済みは機械では決めず、
     赤いまま残して Issue で人に届ける。`excluded` の理由は人が書く欄なので、機械で埋めない。
   - ⚠️ 消えたリポジトリを台帳から外すこともしない（一覧を取りそこねた朝に台帳が消えるため）。

### 3.3 赤を人に届ける道（2026-11-10 から）

検査は「赤くなる」までしか仕事をしない。**赤いことが人に届かなければ、検査は無いのと同じ**
（2026-09-19 から 52 日、配布のとりのこしは毎朝おなじ 1 行で赤かった）。
予約で走るワークフローはぜんぶ、最後に `tools/report-issue.mjs` を呼ぶ。

| 何が赤いか | 見ているワークフロー | Issue の目印（`--key`） |
| :--- | :--- | :--- |
| 配っていない正本・台帳に無いリポジトリ | `check-distribution.yml` | `check-distribution` |
| 配布そのものの失敗（403・マージできない） | `auto-distribute.yml` | `auto-distribute` |
| 配布先 43 本の main の CI | `fleet-health.yml`（`tools/fleet-ci.mjs`） | `fleet-ci` |
| 配布のトークンの期限（14 日前から） | `fleet-health.yml`（`tools/check-pat-expiry.mjs`） | `pat-token` |
| 配布先の PR で人が見るもの（Dependabot の赤・npm のメジャー、14 日以上開いている PR） | `fleet-prs.yml`（`tools/fleet-prs.mjs`。入れてよいものは自分でマージする） | `fleet-prs` |
| 配布先の作業済みの枝を消せなかったもの（PAT の期限切れ・権限の不足） | `fleet-prs.yml`（`tools/fleet-branches.mjs`。作業済みの枝は自分で消す） | `fleet-branches` |
| 朝の組み直し・画面写真の控え | `sync-updates.yml` | `sync-updates` |
| 申請書に無い通信・開けないアプリ | `verify-runtime.yml`（`--strict`） | `verify-runtime` |
| ポータルの main のテスト | `standards-ci.yml`（push のときだけ） | `standards-ci` |

- 検査 1 つにつき Issue は 1 本。赤くなったら立ち、緑に戻ったら自分で閉じる。
- ⚠️ 毎朝コメントを足さない。足すのは「中身が変わったとき」と「7 回つづいたとき」だけ。
  毎朝とどく通知は 3 日で読まれなくなり、52 日つづいた赤と同じ場所に戻る。
- ⚠️ `tools/report-issue.mjs` は**ジョブの結果を変えない**（何が起きても exit 0）。
  届ける道が壊れたせいで、緑の検査が赤くなったり、赤の理由が別のものに化けたりしないため。
- ⚠️ つながっているかは `tools/report-issue.test.mjs` が字面で見ている
  （予約で走るのに知らせないワークフローがあれば落ちる）。

---

## 4. 記事・更新情報の自動ビルドパイプライン (`sync-updates.yml`)

毎朝（日本時間 1:17 の予約）または手動トリガーで起動し、ポータルサイトの鮮度を完全自動で保ちます。

⚠️ GitHub の schedule は遅れます。2026-10〜11 の 35 回を測ると、予約の時刻から
**1.8〜6.3 時間（中央 3.3 時間）**遅れて始まっていました。以前の「朝 6:17」は、実際には
8 時すぎ〜12 時半でした。遅れを縮める手だては無いので、遅れたあとでも朝（3 時〜7 時半ごろ）に
間に合う時刻へ前倒ししてあります。日付は日本時間で切るので、日本時間の 0 時より前には置きません。

```
[sync-updates.yml の実行フロー]
1. node tools/sync-updates.mjs --fetch
   └── GitHub API で各アプリの最新コミット日・タグを取得 → data/apps.json を更新
2. node tools/build-devlog.mjs
   └── 各アプリの docs/devlog/*.md を取得 → /devlog/ 配下に静的HTMLをビルド
3. node tools/build-articles.mjs
   └── 各アプリの note 記事 (note-article.md) を取得 → /apps/<slug>/ に紹介ページをビルド
4. node tools/sync-updates.mjs
   └── sitemap.xml, feed.xml, search-index.json, カテゴリ別入口ページを再構築
5. 整合性・安全検査
   ├── tools/check-cards.mjs (カードの data-slug とリンク先の整合性検査)
   ├── tools/check-404-redirect.mjs (旧URL受け皿の転送ルール検査)
   └── tools/build-sw.mjs --check (ポータル自身のSW版数更新と検証)
6. 差分コミット & プッシュ
   └── 変更があった場合のみ github-actions[bot] が自動コミット
```

---

## 5. 過去の重大障害履歴と設計の教訓 (Lessons Learned)

本システムは、過去に発生した実際のインシデントに対する再発防止策として進化してきました。改修時は以下の教訓を絶対に忘れてはなりません。

| 発生日 | 事象・インシデント | 原因 | 確立された恒久対策・ルール |
| :--- | :--- | :--- | :--- |
| **2026-08-21** | SWのキャッシュ版数上げ忘れ事故 | 手動で版数を管理していたため、コード更新後に古いキャッシュが児童端末に残り続けた。 | ビルド対象ファイル群の内容ハッシュからSW版数を自動算出するスクリプト（`build-sw-*.mjs`）を正本化。CIで `--check` を義務化。 |
| **2026-08-22** | 正本修正後の配布忘れによる10リポジトリ一斉CI赤落ち | 正本を修正したが、配布先へのコピーを手動で行っていたため同期漏れが発生。 | `distribute.mjs` による完全自動PRマージ機構、および `check-distribution.mjs` による逆向き監視を新設。 |
| **2026-08-24** | Quarto紹介ページの画像リンク切れ（mainが赤化） | Viteアプリで `dist/` のみを配信しており、`docs/note/images/` がサブドメイン側から読めなかった。 | `build-articles.mjs` 内で画像URLに対して実際にHEADリクエストを送り、到達不能なら `raw.githubusercontent.com` へ自動フォールバックする動的判定を導入。 |
| **2026-08-25** | GITHUB_TOKENの仕様によるCI未発火問題 | Actions内で `GITHUB_TOKEN` を使ってpushすると、後続のワークフローが起動しない仕様により、検査漏れが発生。 | ワークフロー内でコミット前に `build-sw.mjs --check` などの検査をインラインで完結させる設計に改修。 |
| **2026-08-28** | `.agents/` が正本照合の外にあり、配布物の半分が無検査だった | Antigravity 対応で全リポジトリへ `.agents/` を配ったが、`check-drift.mjs` は `.claude/skills/` しか見ていなかった。`.agents/skills/` は書き替えても、見知らぬスキルを置いても緑のまま通った（Typa で実測）。 | 置き場を `SKILL_ROOTS` に集約し、`.claude/` と `.agents/` の両方を照合。`standards-map.json` へ置き場ごとに 1 行ずつ登録する（片方だけだともう片方が無検査になる）。 |
| **2026-08-28** | `giga-reviewer` が Windows で一度も動いていなかった | CLI の入口判定が `` `file://${process.argv[1]}` `` を文字列で組み立てて `import.meta.url` と比較していた。Windows は `file:///C:/…`（スラッシュ3本）、空白や日本語は百分率符号化されるため一致せず、**何も検査せず exit 0** で「合格」に見えていた。 | `pathToFileURL()` で比較。空白を含むパスから実際に起動して exit 1 になることをテストで固定（古い実装に戻すと落ちる）。 |
| **2026-08-28** | 学習記録が 9 本のアプリで 1 件も届いていなかった | 受け渡し口の `APP_ID` が正本のプレースホルダー `'__APP_ID__'` のまま公開されていた。ポータルの `RECORD_SOURCES` と appId が一致せず、配備済みでも記録が届かない。`distribute.mjs` が `normalize` を見ずに上書きするため、配布先で直しても次の配布で必ず戻っていた。 | 配る側が `normalize` を見るよう修正（正規化して一致するなら上書きしない）。9 本に正しい appId を設定。`Gamification` の `check-bridges.mjs` が本番を叩いてこの形を検知する。 |
| **2026-08-28** | `auto-distribute` が一度も成立せず、42 本の 403 で終わっていた | ワークフローが `secrets.PAT_TOKEN \|\| secrets.GITHUB_TOKEN` と書かれ、`PAT_TOKEN` 未設定時に**原理的に成功しえない** `GITHUB_TOKEN` へ落ちていた。42 本ぶんの 403 のどこにも原因が書かれない。 | 先頭で `PAT_TOKEN` の有無を検査し、無ければ理由を出して停止。手順は [`docs/operations/pat-token.md`](../operations/pat-token.md)。 |
| **2026-08-28** | 記事の画面写真の検査が main を止め続けていた | 11 本の記事に `.sources.json`（元の指紋）が無く、比べる相手が存在しないため画像 230 枚が毎回「差しかわった」と数えられていた。実際に違ったのは 9 枚。`--check` しか自動実行されないため自然には直らない。 | `build-article-images.py` を実行して指紋を生成。**この検査は自動では復旧しない**ので、赤くなったら人が作り直す。 |
| **2026-08-28** | Google Fonts の `text=` が、約 800 字で**エラーにならずに**効かなくなる | 字を絞って取り寄せる API は、`text=` が長すぎると HTTP 200 のまま、絞っていない 122 面ぶんの CSS を返す（800字/6,581B は 1 面、806字/6,635B で 122 面）。最初の面だけを採ると 1KB ほどの狭いフォントが書き出され、画面のほとんどが端末フォントに落ちるが、**ビルドは成功したように見える**。 | 字を束（既定 780 字）に割り、1 リクエスト＝1 面であることを毎回確かめる（`assertSingleFace`）。設定で 800 を超える束を書けないようにする。 |
| **2026-08-28** | 正本へ足したものを、コミットする前に配布先へ写した | 手元では正本も写しも新しいので `check-drift` が通る。マージすると**正本だけが古いまま**残り、12 本で再生成が落ちる形になった（#98 → #99）。 | **正本をコミットしてから配布先へ写す。** 順番を逆にすると、手元の緑は何も保証しない。 |
| **2026-08-28** | 収録する字にコメントの漢字まで数えていた | ソースから「画面に出る字」を拾うとき、日本語コメントの字も混ざっていた。MIRAI-Compass では 1,263 字のうち 842 字がコメントにしか出てこない字で、GAS へ埋めこむ CSS が 589KB になっていた（「妥協」「崩壊」「喧嘩」「梱包」「冪」など）。 | `stripComments` を通してから拾う（589KB → 88KB）。⚠️ 行の途中から始まる `//` は落とさない。`https://…` で行を切ると、その行にある**画面に出る文字列まで消える**。 |
| **2026-08-28** | 静的検査が「合格」と言い、ブラウザは外を読んでいた（3 件） | ①スキームを省いた `//cdn.jsdelivr.net/…` を `https?://` でしか見ていなかった ②`<img src>` を見ておらず、「先生の合図を待ってね」の絵を外部 CDN から取っていた ③印刷ウィンドウの中から `@import` していた。**どれも静的検査では 0 件だった。** | 実ブラウザに読ませて**通信を記録して**見つけた。`giga-reviewer` の 2 つの穴は正本で塞ぎ、落ちることを試験で固定。**検査が「0 件」と言っても、実際に開いて通信を見るまで信じないこと。** |
| **2026-08-28** | 生成物の検査が、**前に `npm run build` を置くだけで必ず緑になっていた**（10 本） | `verify-generated.mjs` は「作業ツリーのファイルを控える → 作り直す → 比べる」順で見ていた。艦隊の 10 本が `ci = npm run build && npm run verify` と書いており、控える相手が build の出力そのものになるため、**比較が恒真式**になっていた。Shared-Folder-Sync の `vendor_icons.html` にわざと 1 行足すと `npm run ci` は exit 0、`npm run verify` だけなら exit 1。つまりこの 10 本では生成物の検査は 1 度も何も見ていなかった。さらに 6 本は、その `verify` をワークフローが一度も呼んでいなかった。 | 比べる相手を**git がコミットしている中身**に変え、前に build が何回走っても結果が変わらないようにした。**順番で結果が変わる検査は、いつか必ず順番のほうを間違える。** 検査を書いたら、その検査を呼ぶ側（ワークフロー）まで見て、わざと壊して落ちることを確かめること。 |
| **2026-08-29** | `.agents/rules/gigaschool-standards.md` を **42 本へ配りながら、一度も照合していなかった** | Typa のルールに 1 行足しても `check-drift` は「✅ 正本と一致しています」で **exit 0** を返した。原因が 3 つ重なっている: `canonicalIndex` の `DISTRIBUTED_EXT` に `.md` が無い／`findLookalikes` は `.` で始まる名前を歩かない／`unregisteredSkills` は `skills/` の下しか見ない。そして 42 本のどの `standards-map.json` にも、この行が無かった。**2026-08-28 の「`.agents/skills` が無検査だった」とまったく同じ型**で、あのときスキルは塞いだが、ルールファイル自身が取り残されていた。**エージェントの行動を決める文書が、書き替え放題で緑になっていた。** | `distribute.mjs` が `files` へ自動登録する（`check-drift` の `files` ループは拡張子を見ない）。`check-drift.test.mjs` に **CLI を実際に起動する**試験を足した（純関数の試験では、比べる処理が正しく動いているこの壊れ方は捕まらない）。**同じ型が別の場所に残っていないかを機械で探せるよう `docs/architecture/lessons.json` を作った。** |
| **2026-08-29** | **Claude Code だけが常時ルールを読んでいなかった**（40 本） | `.agents/rules/…` は 43 本にあるのに `CLAUDE.md` は 3 本しかなかった。`distribute.mjs` の step 3 は Antigravity 向けにしか配っておらず、Claude Code 向けの同等物が無い。スキルは配ってあるが、スキルは「呼ばれたときだけ」読まれるので代わりにならない。 | 正本 `standards/agents/CLAUDE.md` を新設し配布。ルール本文は持たせず `@.agents/rules/gigaschool-standards.md` の 1 行で取りこむ（同じ文を 2 か所に置かない）。独自の `CLAUDE.md` を持つ 3 本は `unmanaged` に宣言し、**取りこみ 1 行の有無を `check-distribution.mjs` が見る**（宣言しただけで無検査、にしない）。 |
| **2026-08-29** | 配布のとりのこし検査が、**マージのたびに必ず赤くなっていた**（2026-08-27 以降ほぼ全部） | `check-distribution` と `auto-distribute` がどちらも `push: branches: [main]` で起動するため、**2 つが同時に走って検査のほうが必ず先に終わる**。配る前の艦隊を見るので「配っていません」が毎回出る。#104 では 検査 04:14→04:15 で失敗、配布 04:14→04:20 で成功。配布後に同じ検査を手で走らせると `✅ 42 本・2112 ファイル一致`（exit 0）。**毎回赤い検査は、赤いことに意味が無くなる**（人を「無視してよい」に慣らす点で、誰も見ない警告より悪い）。 | `workflow_run`（`types: [completed]`）にして、**配布が終わってから**見る。失敗でも発火させる（落ちた日ほど何が配られていないかを知りたい）。⚠️ `workflow_run` は**表示名**で相手を指すので、`auto-distribute` の `name:` を変えると二度と起動しないのに誰も気づかない。名前の一致を試験で固定した。 |
| **2026-08-29** | 実ブラウザ検査の「0 件を信じない」を**要求の数**で書いたら、接続できない URL が合格になった | `--url http://127.0.0.1:9/…`（接続不能）に対して「✅ 2 件の要求を記録」で **exit 0**。開けなかった navigation の要求そのものが記録されるため。**防ごうとした当の形に、検査自身がはまっていた。** | 数えるのは**成功した応答**（`status < 400`）にする。開けなかったときは理由（`net::ERR_…`）を添えて落とす。実測して見つけた穴なので、`lessons.json` に 1 件として残した。 |
| **2026-08-28** | 中身を原本へ移したら、検査が**見るものを失って緑になった**（4 か所） | JSX と CSS を `index.html` から `src/app.jsx` へ移したとき、検査側は元の場所を決め打ちで見ていた。Reflection_Journal の G10 は `['app','css','vendor','qr']` の 4 つ決め打ちで、足した `fonts.html` を見ないまま「4 ファイルに `<?` なし」と緑を出した。Townmap_Mikke の JSX 構文検査は見る対象が消えて空振りした。 | 検査する一覧を**入口のファイル自身から読む**（`include_()` の名前を拾う、`targets` から読む、`entrySources` を設定に持つ）。決め打ちの一覧は「足したものだけが検査されない」という、いちばん気づけない壊れ方をする。 |
| **2026-08-31** | 更新ログの仕組みを一式そろえた日に数えたら、**42 本中 0 本**が書いていなかった | `giga-changelog` スキルも、集める側（`sync-updates --fetch`）も、出す先 3 か所も、書式検査も CI も揃っていた。足りなかったのは**発火**だけで、スキルは「更新ログを書いて」と言われたときにしか動かない。ルール文書には「コミット前に 1 行足すこと」と書いてあったが、書かれなかった。`guard-canonical.mjs` のときと同じ「**文書のお願いだけでは止まらない**」型。 | PreToolUse の hook（`remind-changelog.mjs`）が、使う人から見て変わる直しを更新ログ無しでコミットしようとしたとき**1 回だけ**止める。hook の無い Antigravity 向けにはルール正本の手順（2026-11-29 から `gigaschool-operations.md` の §2）が担保する。⚠️ **満たすまで止めない。** 使う人から見て何も変わらない直し（CI・検査・道具）で止めつづけると、書き手は止まらないために**嘘の更新ログを足す**。それは書かれないことより悪い。⚠️ **コミットの題からは作らない**（2026-08-24 に 3 本を数えて捨てた道）。効いたかどうかは `fleet-status --todo` の「更新ログが1行も無い」の本数で見届ける。 |
| **2026-09-02** | 2026-08-28 に直したはずの入口判定が、正本 3 本と配布先 約 30 本に残っていた | `build-sw-static.mjs` `check-secrets.mjs` `check-distribution.mjs` が `` `file://${process.argv[1]}` `` を文字列で組み立てて `import.meta.url` と比べていた。Windows だけでなく、**空白や日本語を含むパスでは Linux でも一致しない**（`a%20b` と `a b`）。一致しなければ main() は呼ばれず、**何も見ないまま exit 0**——「SW の版は合っている」「秘密の直書きは無い」の緑が嘘になる。giga-reviewer を直したとき、同じ型が別の場所に残っているかを見る手だてが無かった。 | 3 本とも `pathToFileURL(process.argv[1]).href === import.meta.url` に直して配布。**同じ型を字面で見張る検査**を足した（`standards/lib/cli-entry.test.mjs`。standards/ と tools/ の CLI ぜんぶをコメントを落として走査し、1 本でも残っていれば落ちる）。配布先固有の道具（XXX_automatic の scripts/ 10 本ほか）も同じ形に直した。 |
| **2026-09-02** | CI の Zero-CDN 検査に、2026-08-28 の 3 つの穴がそのまま残っていた | 08-28 に直したのはエージェント用の `lint-giga.mjs` だけで、**18 本の CI を守る `B_NO_CDN_CODE`（giga-v5-checks.mjs）は `https?://` の `<script>` `<link>` `<iframe>` しか見ていなかった**。スキームを省いた `//cdn…`、`<img src>`、CSS の `@import` / `url()`（書体・画像）、ESM の `import 'https://…'`、SW の `importScripts` は緑のまま通った。同じ教訓を 2 か所の検査に落とすとき、片方だけ直して終わっていた。 | `B_NO_CDN_CODE` を「外のホストから読む資産が 0 件」に広げた（HTML の読みこみ要素ぜんぶ＋srcset／JS の import・Worker・setAttribute／CSS の @import・url()／`<style>` と JS が組み立てる印刷ウィンドウの中／SW）。`allowedRemoteScripts` はそのまま効く。3 つの穴をそれぞれテストで固定した。**教訓の台帳（lessons.json）の 08-28 の行に、CI 側の検査も guardedBy として書いた。** |
| **2026-09-02** | 正本配布が「材料だけ新しく、作ったものは古いまま」の main を 13 本作っていた | `distribute.mjs` は写して `git add .` するだけだった。ところが写しの中には配布先で**別のものの材料**になっているものがある（`web/giga-app-links.js` は静的 PWA の sw.js が先読みし、GAS のアプリでは `giga_links.html` に焼きこまれる。`records-export.*` も先読みに載る）。2026-08-30 の配布で 6 本が `build-sw --check`、7 本が `build-app-links --check` で赤くなった。赤いだけならまだよい。**sw.js の版が変わらないので、子どもの端末には新しい中身が一度も届かない**（2026-08-21 と同じ型。今度は人ではなく配布の機械が上げ忘れていた）。gh.mjs のコメントは「配布は公開される HTML・CSS・JS に一切触れない」と書いていたが、事実と違っていた。 | 配ったあとに `tools/lib/distribute-regenerate.mjs` が「在る道具」から作り直すものを決め、`build-app-links.mjs` → 静的型の `build-sw.mjs` の順で走らせてから `git add .` する。作り直しに失敗したリポジトリには配らず、作業ツリーを配る前へ戻す（材料だけ新しい main を作らない）。**リポジトリ名の一覧は持たない**（持つと 13 本目で表だけ古くなる）。13 本の main は手で作り直して直した。 |
| **2026-11-10** | 「配布のとりのこし」が **52 日つづけて赤かった**のに、誰も気づけなかった | 2026-09-19 に Hiding-animal が増え、台帳に無いリポジトリとして毎朝赤くなった（run 107〜158）。**検査は正しく働いていた。** 足りなかったのは届ける道で、Actions の一覧を開かないかぎり赤いことはどこにも出ない。しかも出ていた直し方は「正本を配布先へコピーし直して…」で、原因（台帳）と関係が無かった。そして同じ赤の下では、ほかの 42 本に本当のずれが出ても見分けがつかない。 | ①予約で走るワークフローはぜんぶ、赤くなったら Issue を立て、緑に戻ったら閉じる（`tools/report-issue.mjs`）。毎朝は通知しない（中身が変わったときと 7 回ごと）。②`standards-map.json` を持つ新しいリポジトリは、朝の流れが自分で台帳に足して配布を起こす（`tools/register-repos.mjs`）。③直し方を理由ごとに分けて出す（`adviceFor`）。④本数 `43` の直書きを 2 か所ともやめた（自動で足した朝に必ず落ちるため）。**検査を書いたら、赤が誰に届くかまで見ること。** |
| **2026-11-10** | CI から 1 度も呼ばれていないテストが 2 本あった | `standards-ci.yml` はテストを 1 本ずつ並べている。`tools/lib/distribute-regenerate.test.mjs` と `standards/skills/note-article/scripts/capture.test.mjs` が並んでいなかった。1 本目は**教訓の台帳が 2026-09-02 の見張り役として名指ししていたもの**で、`check-lessons` は「ファイルが在るか」までしか見ないので緑だった。手元では通るので、壊しても誰も気づけない。2026-08-28 の「verify を書いたのにワークフローが呼んでいない」と同じ型が、テストそのものに残っていた。 | `tools/check-ci-coverage.mjs` が、git が追う `*.test.mjs` をワークフローの `node --test` と突き合わせる（呼ばれていなければ名指しで落ちる）。`standards-ci.yml` のいちばん先で走らせる。2 本は並べた。 |
| **2026-11-10** | 週次の実ブラウザ巡回が、**14 本の食い違いを出しながら毎回緑**だった | `--strict` を渡していなかったので何が出ても exit 0。結果は成果物の中にしか無く、誰も開かない。さらに文言が言いすぎで、「申請書に載っているが、**もう読んでいない**」と出していた。この巡回は入口を開くだけで何も押さないので、端末どうしの接続（PeerJS・STUN）やログイン、検索は原理的に見えない。信じて申請書から外すと、授業の途中で塞がれる。 | `--strict` を付け、落とすのは**危ない側だけ**（申請書に無いものを読んでいる／開けないアプリがある）。「－」では落とさない。文言を「開いた直後には読んでいない」に直し、外す前に実際に操作して確かめることを出力に書いた。赤は Issue になる。 |
| **2026-11-10** | 配布 PR の本文から、肝心の 2 語が消えていた（43 本） | `distribute.mjs` が本文を**シェルの二重引用符の中**に入れて `gh pr create` へ渡していた。本文のバッククォート（`` `GIGAyama.github.io/standards/` ``・`` `auto-distribute` ``）をシェルがコマンドとして実行し、失敗して空文字に置きかえる。エラーにはならず、`sh: auto-distribute: not found` がログに出るだけ。同じ道具は、マージがぜんぶ失敗したリポジトリも「配った」に数えていた（`catch {}` が握りつぶす）。 | 引数を配列のまま `execFileSync` に渡す（`tools/lib/distribute-pr.mjs`）。子プロセスに実際に渡して、字のまま届くことをテストで固定。マージできなかったものは `Failed` に数え、理由を末尾にまとめて出す。 |
| **2026-11-10** | 配布先の main が赤くても、集めて見る道具が無かった | 配布は配布先の CI を待たずに main へ入れる（`gh pr merge --admin`）。`check-distribution` は写しが同じかだけ、`fleet-status` は手元のクローンの持ちものだけを見る。「配ったせいで 1 本の検査が落ちた」は、そのリポジトリを開いた人しか知らない。 | `tools/fleet-ci.mjs` が 43 本の既定の枝について、ワークフローごとに最後に終わった回を集める（`fleet-health.yml` が毎朝）。走っている途中と取り消しは飛ばし、測れなかったものは緑に数えない。 |
| **2026-11-28** | 艦隊の 36 本に、Dependabot の PR が **144 本たまっていた** | `dependabot.yml` は 36 本それぞれの手書き（33 通り）で、束ねる設定（groups）は 2 本にしか無く、依存 1 つにつき PR が 1 本立っていた。マージする人も、たまったことを知らせる道も無かった（`fleet-health.yml` は main の CI しか見ない）。8〜9 月の PR の CI は、当時の main に対する結果のまま残っていた。 | `dependabot.yml` を正本 2 本（`standards/github/dependabot-npm.yml`・`dependabot-actions.yml`）にそろえて配る。ひと月ぶんを種類ごとに 1 本へ束ね、npm のメジャーは受け取らず、Actions のメジャーは別の 1 本にし、出てから 7 日寝かせる。`tools/fleet-prs.mjs` が毎晩（`fleet-prs.yml`）、CI が緑・main に追いついている Dependabot の PR を PAT でマージし、遅れていれば `@dependabot rebase` を頼む。Actions のメジャーと 0.x の minor も入れ、npm のメジャーだけは人に回す（2026-11-29 に運営者が決めた。決まりは `tools/fleet-prs.mjs` の冒頭にだけ書く）。残り（赤・npm のメジャー・14 日以上開いている PR）は Issue（`fleet-prs`）で人に届ける。 |
| **2026-11-29** | 艦隊の 44 本に枝が **721 本**あり、**659 本は作業済み**だった | PR をマージしても枝は残る。消す人も消す仕組みも無く、Claude のセッションの枝だけで 646 本あった。セッションは作業用の枝にしか書けず、ほかの枝を消す push は 403 で断られるので、セッションからは片づけられない。 | `tools/fleet-branches.mjs` が毎晩（`fleet-prs.yml` の PR の見まわりのあと）、PR の PAT で作業済みの枝を消す。消すのは作業用の名前（`claude/…` のように / で区切った名前と `ccr-…`）の枝で、マージ済みの PR の先頭と同じもの・人が閉じた Dependabot の PR の枝・中身がすべて main に入って 2 日たったものだけ。既定の枝・gh-pages・開いている PR の枝とそのマージ先・main に無いコミットがある枝・`develop` のような名前の枝は消さない。消す直前に先頭を見なおし、1 晩 300 本までにして、GitHub の書きこみの上限に当たったら次の晩に回す。消した枝は名前と SHA を実行の記録に残す。 |
| **2026-11-29** | 全リポジトリを付けたセッションで、**指示だけで約 25 万字**読みこまれていた | 各リポジトリの `CLAUDE.md` と、そこから取りこむルール（1 本あたり約 5,100 字）が 44 本ぶん重なって入る。スキルの一覧も 7 個 × 44 本 = 308 件並び、多くは説明文が切れていた。ルールの半分は「検査の走らせ方」と「更新ログの書き方」で、Claude Code ではどちらも hook（`announce-checks`・`remind-changelog`）とスキルがすでに受けもっていた。 | ルールを原則（`gigaschool-standards.md`）と手順（`gigaschool-operations.md`）に分け、Claude Code が `CLAUDE.md` から取りこむのは原則だけにした。原則には、手順のファイルを「コミットや PR の前に読む」と書く。Antigravity は `.agents/rules/` を丸ごと読むので、手順の全文はそのまま届く。配る `CLAUDE.md` も説明を数行にした。1 本あたり約 5,100 字 → 約 2,500 字。原則 2,500 字・`CLAUDE.md` 600 字の上限を `tools/lib/agent-rules.test.mjs` が見る。配る側と照合する側は同じ表（`tools/lib/agent-rules.mjs`）を使う。 |
| **2026-11-29** | GitHub Pages の公開が「成果物が 0 個」で落ち、**直したアプリが公開されなかった**（Quoridor は 3 回続けて） | 9 本の公開の workflow は、上げる（`upload-pages-artifact`）と公開する（`deploy-pages`）を 1 つのジョブで続けて走らせていた。上げた 0.1 秒後に公開の段が成果物を探しにいき、まだ一覧に出ていなくて `No artifacts named "github-pages" were found` で落ちる。同じ日に 4 本・6 回。ジョブを分けてある 9 本は 1 回も落ちていない。GitHub の静的サイト向けのひな形は 1 つのジョブの形なので、そのまま写すと同じことが起きる。 | 9 本とも、上げるジョブ（`build`）と公開するジョブ（`deploy`、`needs: build`）に分けた（マージ後の公開は 9 本とも 1 回目で通った）。公開の workflow は各リポジトリ固有で正本から配っていないので、ポータルの検査からは見えない（`lessons.json` に見張れていないと宣言）。新しく公開の workflow を書くときは、はじめから 2 つのジョブにすること。 |
| **2026-11-30** | 夜の PR の見まわりが、**1 晩目に 1 本も入れなかった**（8 本） | 入れる条件の 1 つは「main に追いついている」で、遅れていれば `@dependabot rebase` を頼んで**次の晩**に見なおしていた。初めての晩は 8 本とも遅れていて頼んだが、同じ日の夜の配布で main がまた進み、次の晩にもまた遅れている。main が毎日動く時期は、いつまでも入らない。しかも頼みなおすのは 20 時間あけてからで、予約の遅れで晩と晩の間が 20 時間を切ると、頼むこともできなかった。 | 頼んだら**同じ回のうちに**、Dependabot が積みなおして CI が終わるのを待ってから見なおす（`tools/fleet-prs.mjs` の `catchUp`。最大 30 分、ジョブの上限は 45 分）。入れる条件はゆるめない（追いついていて CI が緑のものだけ）。前に頼んだものに Dependabot が応えたあとで main がまた進んでいれば、20 時間たっていなくても頼みなおす。1 本のリポジトリで一度に入れるのは 1 本で、残りは入れた 1 本の上で CI が緑になってから、同じ回の見なおしで入れる。 |
| **2026-12-01** | 夜の PR の見まわりが**朝 8:20 に始まり、授業の時間帯にマージと公開が起きた** | 予約（日本時間 19:07）が GitHub の混雑で 13 時間遅れた。11/29〜12/4 の実測で遅れは 2〜22 時間あり、落ちた日もある。「遅れても翌朝の授業より前に終わる時刻に置く」という時刻だけの守りは、前提（1.6〜6.3 時間）が崩れて効かなかった。マージすると配布先の配信（GAS は Apps Script への配布）が走り、教室の端末に新しい版の知らせが出る。 | 予約を 2 回にした（日本時間 13:07 と、予備の 22:07）。片方が落ちても、もう片方が走る。予約で始まった回が授業の時間帯（日本時間の平日 7:30〜16:30）に当たったら、`tools/fleet-prs.mjs --respect-school-hours` が `--dry-run` と同じく知らせるだけにし、入れてよいものは次の回に入れる。手で走らせた回には付けない（押した人の判断に任せる）。枝を消すのは画面に響かないので、時間帯によらず続ける。 |
| **2026-11-29** | 「実ブラウザで測る」道具が **10 本に 10 通り**あり、**34 本には無かった** | どれも GIGA Standard v5 §7 の実測（タップ領域・コントラスト・横スクロール・JS のエラー・CSP）を、そのリポジトリのセッションが手で書いたもの。細かいところが食い違い、8 本は canvas で読んだ色を透明度で割って半透明の面を明るく読み（3.19 を 4.45 と出していた）、1 本は SW の版を決め打ちの文字列で書きかえていて更新の検査が一度も働かなかった。ほかの 34 本では、画面を直したセッションに確かめる手だてが無かった。 | 正本のスキル `giga-measure`（`standards/skills/giga-measure/`）にまとめ、全リポジトリへ配る。3 つの大きさ（320×568・375×667・1366×768）で測って画面写真を撮り、0（無し）・1（直すもの）・2（**測れなかった。合格ではない**）で終わる。タップ領域の下限は `quality.config.json` の `measure.tapMinPx`（無ければ 44）。外への通信の決まりは `verify-no-external` の写しで、食い違いを `tools/lib/measure-parity.test.mjs` が見る。セッションの初めに `announce-checks` が、在るリポジトリでだけ案内する。画面の中で測るところは `measure-ci.yml` が実ブラウザで確かめる。 |
---

## 6. AI開発エージェント（Antigravity / Claude Code）の行動指針

本リポジトリまたは傘下のアプリ群で作業するAIエージェントは、以下の手順を遵守してください。

1. **コード追加・修正時**:
   - 外部CDN（スクリプト・スタイル・フォント）を絶対に追加しない。
   - 児童の個人情報を扱うコードを書かない（Local First）。
   - タッチボタンは `min-height: 48px`, `min-width: 48px` を確保し、学年別配当漢字には `<ruby>` を付与する。
2. **共通コード・モジュール修正時**:
   - 個別リポジトリ側のコピーを直接書き換えない。**必ず `GIGAyama.github.io/standards/` の正本を修正**し、`distribute.mjs` を通じて配布する。
3. **コミット・PR作成前**（**そのリポジトリに在るものだけ**を走らせる）:
   - `npm test` または `node --test`（`scripts.test` があるリポジトリ）。
     ⚠️ ポータル（`GIGAyama.github.io`）に `package.json` は無い。テストは
     `.github/workflows/standards-ci.yml` と同じ並びを直接叩く。
   - `npm run check`（`scripts.check` があるリポジトリ）。
   - `node tools/build-sw.mjs --check`（`tools/build-sw.mjs` があるリポジトリのみ）。
   - 正本との整合性:
     ⚠️ **配布先に `standards/` は無い**。`node standards/check-drift.mjs` は
     配布先では必ず ENOENT で落ちる。また `--standards` は必須（省くと exit 2）。
     - 配布先: `node ../GIGAyama.github.io/standards/check-drift.mjs --standards ../GIGAyama.github.io/standards`
     - ポータル: `node standards/check-drift.mjs --standards standards`
