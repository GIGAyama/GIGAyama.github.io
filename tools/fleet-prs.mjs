#!/usr/bin/env node
/**
 * 艦隊ぜんぶの open な PR を見まわり、入れてよい Dependabot の PR をマージする。
 * 入れられないもの・長く開いているものは、人に知らせる一覧にする。
 *
 *   node tools/fleet-prs.mjs                    マージする・Dependabot に追いつきを頼む
 *   node tools/fleet-prs.mjs --dry-run          何をするかを出すだけ（GitHub に書かない）
 *   node tools/fleet-prs.mjs --respect-school-hours
 *                                               授業の時間帯（日本時間の平日 7:30〜16:30）に始まったら、
 *                                               --dry-run と同じく知らせるだけにする（予約で走る回に付ける）
 *   node tools/fleet-prs.mjs --repo Typa        1 本だけ
 *   node tools/fleet-prs.mjs --report out.txt   人が見るものだけを書き出す（Issue に貼る）
 *   node tools/fleet-prs.mjs --json             機械が読む形
 *
 * ── なぜ要るのか ──────────────────────────────────────
 *
 * 2026-11-28 に数えたら、艦隊の 36 本に Dependabot の PR が 144 本たまっていた。
 * 8〜9 月に立ったものが多く、CI の結果も当時の main に対するものだった。
 * 依存 1 つにつき 1 本の PR が立ち、**誰もマージせず、知らされもしなかった。**
 * 艦隊の見まわり（fleet-health.yml）は main の CI しか見ていない。
 *
 * 束ねる設定（standards/github/dependabot-*.yml）で本数は減るが、
 * 「マージする人がいない」「たまっても誰も知らない」は残る。この道具がその 2 つを持つ。
 *
 * ⚠️ どれを自動で入れるかの決まりは、**ここにだけ書く**。配布先の dependabot.yml
 *    （standards/github/dependabot-*.yml）には、この場所を指す 1 行しか書かない。
 *    2 か所に書くと、決まりを変えるたびに 43 本へ配りなおすことになり、
 *    配りそこねた 1 本だけが古い説明のまま残る。
 *
 * ── マージする条件（ぜんぶ満たすものだけ）────────────────
 *
 *   1. Dependabot が立てた PR で、乗っているコミットもぜんぶ Dependabot のもの
 *      （認める例外は、下の「作り直したファイル」だけ）
 *   2. 本文と差分から読んだ更新が 1 つ以上あり、npm のメジャー更新を含まない
 *      （GIGA Standard v5 絶対安全規則 6。正本の dependabot.yml でも受け取らない。
 *       届くとすればセキュリティ更新なので、人が見る）
 *      ・Actions のメジャー更新は入れる（2026-11-29 に運営者が決めた。
 *        @v6 → @v7 のような上げは、Actions ではいつもメジャーになる。
 *        壊れれば配布先の CI と配信が赤くなり、朝の見まわりが知らせる）
 *      ・0.x の minor（0.4 → 0.5）は minor として入れる（Dependabot と同じ数えかた。
 *        2026-11-29 に運営者が決めた。CI が緑であることで確かめる）
 *   3. 変えたファイルが package.json / lock / .github/workflows/ だけ
 *      （GAS の .gs / .html は変えない。絶対安全規則 10。
 *       認める例外は、下の「作り直したファイル」だけ）
 *   4. CI（check run と commit status）が終わっていて、ぜんぶ緑。success が 1 つ以上ある
 *   5. いまの既定の枝に追いついている（behind_by が 0）。追いついた PR の CI は、
 *      いまの main の上で走ったものになる。遅れていれば `@dependabot rebase` を頼み、
 *      **同じ回のうちに**、積みなおして CI が終わるのを待ってから見なおす（最大 30 分）。
 *      次の回に回すと、そのあいだに main が進んでまた遅れ、いつまでも入らない
 *      （2026-11-29〜30 に 8 本がこれで残った）。頼みなおすのは、前に頼んだものに
 *      Dependabot が応えたあとか、20 時間たってから
 *   6. hold（または「保留」）ラベルが付いていない。ポータル自身の PR ではない
 *      （ポータルは PAT を持つワークフローを抱えているので、人が見てから入れる）
 *
 *   1 本のリポジトリで一度に入れるのは 1 本まで。マージすると残りの PR はまた遅れるので、
 *   Dependabot に追いつきを頼み、入れた 1 本の上で CI が緑になってから、同じ回の見なおしで入れる。
 *
 * ── 作り直したファイル（下の REBUILT_PLACES に並べたアプリだけ）────────
 *
 *   部品から作ったファイルをコミットして配っているアプリでは、そのファイルに入る部品が
 *   上がると、作り直してコミットするまで CI が赤い。Dependabot は package.json と lock しか
 *   上げないので、そのたびに人の手が要った（2026-11〜2027-01 に、3 つのアプリの 5 本）。
 *   オンライン原稿用紙 Lite では、アプリの側のワークフロー（rebuild-generated.yml）が
 *   作り直して、PR にコミットを 1 つ足すようにした。次をぜんぶ満たすときだけ、それを認める。
 *
 *     ・Dependabot のコミットのあとに、1 つだけ乗っている
 *     ・書いた人も積んだ人も github-actions[bot]（人が手を入れると、積んだ人が変わる）
 *     ・文に [dependabot skip] がある（無いと、追いつきを頼んでも Dependabot が応えない）
 *     ・変えたのは、そのアプリの決まった置き場に前からあるファイルの、中身だけ
 *       （ファイルが増えた・消えた・名前が変わったものは、人が見る）
 *
 *   上の条件は 1 つもゆるめない。見る CI は、作り直したあとの中身で走ったもの。
 *   作り直しは Dependabot が積んでから 1 分ほどで足される。それまで CI は赤いので、
 *   積んでから 10 分のあいだは、赤くても待って、同じ回のうちに見なおす。
 *
 *   ⚠️ アプリを並べる前に、そのアプリの main に 2 つがそろっていることを確かめる。
 *      rebuild-generated.yml と、CI の「乗っているファイルが、いま部品から作り直したものと
 *      同じか」を見る手順。あとのほうが無いと、別のものが混ざっていても緑になる。
 *
 * ── 人に知らせるもの（1 つでもあれば exit 1 → Issue）──────────
 *
 *   ・Dependabot の PR で、CI が赤い・npm のメジャー更新・版を読めない・想定外のファイル・
 *     Dependabot 以外のコミットが乗っている（認める例外のほか）・ポータル自身の PR
 *   ・だれの PR でも、14 日以上開いているもの
 *   ・GitHub を読めなかったリポジトリ（測れなかったものを「たまっていない」に数えない）
 *
 *   CI の途中・追いつき待ち・main とぶつかっている（Dependabot が自分で直す）は、
 *   すぐには知らせない。14 日たっても残っていれば、上の 2 つ目で知らせる。
 *
 * ⚠️ この道具は配布先のコードを 1 行も動かさない（GitHub API だけを読む・書く）。
 *    マージに PAT を使うので、依存のインストールやビルドをここに足さないこと。
 *    乗っ取られた版のインストールスクリプトが、艦隊ぜんぶに書けるトークンを読める形になる。
 *
 * ⚠️ マージは PAT で行う。GITHUB_TOKEN でマージすると、その push では配布先の
 *    ワークフロー（配信）が起動しない。緑でマージされたのに画面だけ古い、という
 *    どこにもエラーの出ない壊れ方をする（XXX_automatic の CLAUDE.md §2 と同じ話）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fleetRepos } from './fleet-status.mjs';
import { jstDate, todayJst } from './lib/dates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT = 'giga-fleet-prs';
const API = 'https://api.github.com';

export const DEPENDABOT = 'dependabot[bot]';
/** ワークフローが GITHUB_TOKEN で積んだコミットの名前 */
export const ACTIONS_BOT = 'github-actions[bot]';
/**
 * 作り直したファイルを認めるアプリと、そのファイルの置き場（冒頭の「作り直したファイル」）。
 * フォルダーは末尾を / にする。
 *
 * 置き場は、そのアプリの rebuild-generated.yml の GENERATED と同じにする。
 * ずれても、入ってしまうことはない（決まった置き場の外のファイルとして、人に回る）。
 */
export const REBUILT_PLACES = {
  'online-manuscript-paper-lite': ['js/', 'css/', 'vendor/', 'sw.js'],
};
/** だれの PR でも、これだけ開いていたら知らせる */
export const STALE_DAYS = 14;
/** 同じ PR に `@dependabot rebase` を頼みなおすまでの間（Dependabot がまだ応えていないとき） */
export const REBASE_EVERY_HOURS = 20;
/** 追いつきを頼んだ PR を、同じ回のうちに見なおす上限と間隔 */
export const CATCH_UP_WAIT_MS = 30 * 60 * 1000;
export const CATCH_UP_POLL_MS = 90 * 1000;
/** 積みなおした直後で、CI がまだ始まっていない・作り直したファイルがまだ足されていない時間 */
export const CI_START_GRACE_MS = 10 * 60 * 1000;
/** 授業の時間帯（日本時間の平日、0 時からの分）。--respect-school-hours の回は、ここでマージしない */
export const SCHOOL_HOURS = { from: 7 * 60 + 30, to: 16 * 60 + 30 };

/**
 * 日本時間の平日 7:30〜16:30 か。GitHub の予約は大きく遅れ（2026-12-01 は 13 時間遅れて朝 8:20 に
 * 始まった）、そのままだと授業の時間帯にマージと公開が起きる。公開されたアプリは、教室の端末で
 * 次に開いたときに新しい版の知らせを出すので、授業のとちゅうで画面が変わりうる。
 * 祝日は見ない（平日の祝日は、知らせるだけにして次の回に回すだけで、困ることはない）。
 */
export function inSchoolHours(date) {
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const day = jst.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return minutes >= SCHOOL_HOURS.from && minutes < SCHOOL_HOURS.to;
}

/**
 * `@dependabot rebase` を頼んだばかりで、まだ応えてもらっていないか。
 * 頼んだあとに Dependabot が積みなおしていれば（先頭のコミットが頼んだ時刻より新しい）、
 * そのあと main がまた進んだということなので、20 時間たっていなくても頼みなおしてよい。
 * 見ないと、予約の遅れで晩と晩の間が 20 時間を切った日に、頼めずに 1 晩むだにする。
 */
export function rebaseAskedRecently(facts, now) {
  const last = facts.lastRebaseAt ? Date.parse(facts.lastRebaseAt) : NaN;
  if (!Number.isFinite(last)) return false;
  const head = facts.headAt ? Date.parse(facts.headAt) : NaN;
  if (Number.isFinite(head) && head > last) return false;
  return now.getTime() - last < REBASE_EVERY_HOURS * 60 * 60 * 1000;
}
export const HOLD_LABELS = new Set(['hold', '保留']);
const GREEN = new Set(['success', 'skipped', 'neutral']);
const DAY_MS = 24 * 60 * 60 * 1000;

/* ── 純粋な関数（テストから直に呼ぶ）─────────────────────── */

/**
 * 版の上がりかたを決める。読めないもの・下がるもの・付け足しの字が変わるものは unknown。
 *
 * @param {string} from
 * @param {string} to
 * @returns {'major'|'minor'|'patch'|'unknown'}
 */
export function bumpKind(from, to) {
  const parse = (s) => {
    const text = String(s ?? '').trim();
    /* コミットに固定した Actions（@<sha>）は版ではない。7 桁以上の 16 進は数えない */
    if (/^[0-9a-f]{7,40}$/i.test(text)) return null;
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?([-+][0-9A-Za-z.+-]*)?$/.exec(text);
    if (!m) return null;
    return { n: [m[1], m[2], m[3]].map((x) => (x === undefined ? 0 : Number(x))), rest: m[4] ?? '' };
  };
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return 'unknown';
  /* 5.3.0-browser → 5.5.2-browser は読めるが、1.0.0 → 1.0.1-beta.1 は読まない（試しの版） */
  if (a.rest !== b.rest) return 'unknown';
  const up = (i) => (b.n[i] > a.n[i] ? 1 : b.n[i] < a.n[i] ? -1 : 0);
  if (up(0) !== 0) return up(0) > 0 ? 'major' : 'unknown';
  /* 0.x の minor（0.4 → 0.5）も minor と数える。Dependabot と同じ数えかたで、
     入れるかどうかは CI で確かめる（2026-11-29 に運営者が決めた。それまではメジャー扱いで、
     lucide-react 0.x などのまとめが毎回人に回っていた） */
  if (up(1) !== 0) return up(1) < 0 ? 'unknown' : 'minor';
  if (up(2) !== 0) return up(2) > 0 ? 'patch' : 'unknown';
  return 'unknown';
}

/**
 * Dependabot の PR の本文から、何をどこからどこへ上げるかを読む。
 *
 *   束ねた PR : "Updates `vite` from 7.1.0 to 7.2.1"（1 行に 1 つ）
 *   1 本の PR : "Bumps [vite](https://…) from 7.1.0 to 7.2.1."
 *
 * 束ねた PR は「with 3 updates」の数と、読めた行の数が合うときだけ信じる。
 * 本文は長いと途中で切られるので、合わなければ「読めない」にする。
 *
 * @param {{title?: string, body?: string}} pr
 * @returns {{updates: Array<{name: string, from: string, to: string}>, problem: string|null}}
 */
export function parseUpdates(pr) {
  const body = String(pr?.body ?? '');
  const title = String(pr?.title ?? '');
  const updates = [];
  for (const m of body.matchAll(/^Updates `([^`]+)` from (\S+) to (\S+?)\.?\s*$/gm)) {
    updates.push({ name: m[1], from: m[2], to: m[3] });
  }
  if (updates.length === 0) {
    const m = /^Bumps \[([^\]]+)\]\([^)]*\) from (\S+) to (\S+?)\.?(?:\s|$)/m.exec(body);
    if (m) updates.push({ name: m[1], from: m[2], to: m[3] });
  }
  if (/^Removes `/m.test(body)) return { updates, problem: '依存を外す更新が混ざっている' };
  if (updates.length === 0) return { updates, problem: '本文から版を読めない' };
  const said = /with (\d+) updates?\b/.exec(`${title}\n${body.split('\n')[0]}`);
  if (said && Number(said[1]) !== updates.length) {
    return { updates, problem: `${said[1]} 件の更新のうち ${updates.length} 件しか読めない（本文が切られている）` };
  }
  return { updates, problem: null };
}

/** 「with 9 updates」の数。書いていなければ null（1 本だけの PR） */
export function statedCount(pr) {
  const m = /with (\d+) updates?\b/.exec(`${pr?.title ?? ''}\n${String(pr?.body ?? '').split('\n')[0]}`);
  return m ? Number(m[1]) : null;
}

/**
 * 変えたファイルの差分から、何をどこからどこへ上げるかを読む。
 *
 * ⚠️ 本文だけでは足りない（2026-11-29 に実測）。束ねた PR の本文はリリースノートを
 *    抱えて長くなり、Dependabot が途中で切る。11 件の更新のうち 3 件しか読めない PR が
 *    5 本あった。差分のほうは切られない。
 *
 *   package.json : `-    "vite": "^7.1.0",` と `+    "vite": "^7.2.1",` の組
 *   ワークフロー : `-  uses: actions/checkout@v5` と `+  uses: actions/checkout@v7` の組
 *
 * Dependabot の版の更新は直接の依存だけを上げ、package.json の範囲も書き替える。
 * 書き替えずに済んだ更新は、もとの範囲（^ や ~）の中に収まっている。
 * だから npm は、package.json の差分が読めれば「読めない更新」は残らない。
 *
 * @param {Array<{filename: string, patch?: string}>} files
 * @returns {{updates: Array<{name: string, from: string, to: string}>, npmPatch: boolean}}
 */
export function updatesFromFiles(files) {
  const updates = [];
  let npmPatch = false;
  const pairUp = (minus, plus) => {
    for (const [name, froms] of minus) {
      const tos = plus.get(name);
      if (!tos) continue;
      for (const from of froms) for (const to of tos) if (from !== to) updates.push({ name, from, to });
    }
  };
  const add = (map, name, value) => map.set(name, new Set([...(map.get(name) ?? []), value]));
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f?.patch !== 'string') continue;
    const minus = new Map();
    const plus = new Map();
    if (f.filename === 'package.json') {
      npmPatch = true;
      for (const line of f.patch.split('\n')) {
        const m = /^([-+])\s+"([^"]+)":\s*"([^"]*)",?\s*$/.exec(line);
        /* 範囲の記号（^ ~ =）だけを落とす。>= や || や * のような書きかたは版として読まない */
        if (m) add(m[1] === '-' ? minus : plus, m[2], m[3].replace(/^[\^~=]+/, ''));
      }
    } else if (/^\.github\/workflows\//.test(f.filename)) {
      for (const line of f.patch.split('\n')) {
        const m = /^([-+])(?![-+]{2}).*?\buses:\s*["']?([\w.-]+\/[\w./-]+)@([\w.-]+)/.exec(line);
        if (m) add(m[1] === '-' ? minus : plus, m[2], m[3]);
      }
    }
    pairUp(minus, plus);
  }
  return { updates, npmPatch };
}

/**
 * Dependabot が変えてよいファイルか（リポジトリの直下の package.json と lock、ワークフロー）。
 *
 * @param {string} filename
 */
export function fileAllowed(filename) {
  const f = String(filename ?? '');
  return ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(f)
    || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f);
}

/**
 * 決まった置き場のファイルか。フォルダーはその下のぜんぶ、ファイルは名前がぴったり同じもの。
 *
 * @param {string} filename
 * @param {string[]} places REBUILT_PLACES の 1 本ぶん
 */
export function inPlaces(filename, places) {
  const f = String(filename ?? '');
  return places.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
}

/**
 * アプリの側のワークフローが、作り直して積んだコミットか。
 * 人がこのコミットを直して積みなおすと、書いた人は同じままで、積んだ人（committer）が変わる。
 * 名前は git の設定で名乗れるので、これだけでは信じない（変えたファイルと CI を decide が見る）。
 */
export function isRebuildCommit(commit) {
  return commit?.author?.login === ACTIONS_BOT
    && commit?.committer?.login === ACTIONS_BOT
    && /\[dependabot skip\]/i.test(String(commit?.commit?.message ?? ''));
}

/**
 * CI の状態。check run と commit status の両方を見る。
 *
 * @param {Array<{name: string, status: string, conclusion: string|null}>} checkRuns
 * @param {{state?: string, statuses?: Array<{context: string, state: string}>}} combined
 * @returns {{state: 'green'|'pending'|'red'|'none', failing: string[]}}
 */
export function ciState(checkRuns, combined) {
  const runs = Array.isArray(checkRuns) ? checkRuns : [];
  const statuses = Array.isArray(combined?.statuses) ? combined.statuses : [];
  const failing = [
    ...runs.filter((c) => c.status === 'completed' && !GREEN.has(c.conclusion)).map((c) => `${c.name}: ${c.conclusion}`),
    ...statuses.filter((s) => s.state === 'failure' || s.state === 'error').map((s) => `${s.context}: ${s.state}`),
  ];
  if (failing.length) return { state: 'red', failing };
  if (runs.length === 0 && statuses.length === 0) return { state: 'none', failing };
  if (runs.some((c) => c.status !== 'completed') || statuses.some((s) => s.state === 'pending')) {
    return { state: 'pending', failing };
  }
  /* ぜんぶ skipped は「CI が無い」と同じ。何も確かめていないものを緑に数えない */
  const succeeded = runs.some((c) => c.conclusion === 'success') || statuses.some((s) => s.state === 'success');
  return { state: succeeded ? 'green' : 'none', failing };
}

/** 本文と差分の両方から読んだ同じ更新を、1 つにまとめて並べる */
const listOf = (updates) => [...new Set(updates.map((u) => `${u.name} ${u.from} → ${u.to}`))].join('、');

/**
 * 1 本の PR をどうするか決める。
 *
 * @param {object} pr GitHub の pulls の 1 件（number, title, body, user, draft, labels, created_at）
 * @param {object} facts 読んだもの
 * @param {boolean} facts.isSelf ポータル自身の PR か
 * @param {Array<{author?: {login?: string}, commit?: {author?: {name?: string}}}>} [facts.commits] 古い順
 * @param {Array<{filename: string}>} [facts.files]
 * @param {number|null} [facts.changedFiles] GitHub が数えた、変えたファイルの数（files を読みきれたかを見る）
 * @param {string[]} [facts.rebuiltPlaces] 作り直したファイルを認める置き場（認めないアプリでは空）
 * @param {Array<{filename: string, status: string}>} [facts.rebuiltFiles] 作り直しのコミットが変えたファイル
 * @param {{state: string, failing: string[]}} [facts.ci] ciState の結果
 * @param {boolean|null} [facts.mergeable]
 * @param {string} [facts.mergeableState]
 * @param {number} [facts.behindBy]
 * @param {string|null} [facts.lastRebaseAt] 最後に `@dependabot rebase` を頼んだ時刻
 * @param {Date} now
 * @returns {{action: 'merge'|'rebase'|'wait'|'attention'|'skip', reason: string, retry?: boolean}}
 *   retry: 同じ回のうちに待てば片づきそうか（追いつき待ち・CI の途中）。catchUp が見なおす
 */
export function decide(pr, facts, now) {
  const ageDays = (now.getTime() - Date.parse(pr.created_at)) / DAY_MS;
  const stale = ageDays >= STALE_DAYS;
  const staleReason = (what) => `${STALE_DAYS} 日以上開いている（${jstDate(pr.created_at)} から。${what}）`;
  const login = pr.user?.login ?? '';

  if (login !== DEPENDABOT) {
    return stale ? { action: 'attention', reason: staleReason(`作った人: ${login || '不明'}`) } : { action: 'skip', reason: '人の PR' };
  }
  const labels = (pr.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
  if (labels.some((l) => HOLD_LABELS.has(l))) {
    return stale ? { action: 'attention', reason: staleReason('hold ラベルで止めてある') } : { action: 'skip', reason: 'hold ラベルで止めてある' };
  }
  if (pr.draft) {
    return stale ? { action: 'attention', reason: staleReason('下書き') } : { action: 'skip', reason: '下書き' };
  }

  /* 版は本文と差分の両方から読み、どちらかでメジャーならメジャーとする。
     本文は切られることがあるので、数が足りないかどうかは差分と合わせて見る */
  const fromBody = parseUpdates(pr);
  const fromFiles = updatesFromFiles(facts.files);
  /* 同じ依存が両方に出たら差分のほうを使う（本文は「4 → 7」、差分は「v4 → v7」のように
     書きかたが違うだけで、上がりかたは同じになる。^ の範囲の下限と入っている版は、
     どちらも同じメジャーの中にあるため） */
  const inFiles = new Set(fromFiles.updates.map((u) => u.name));
  const updates = [...fromFiles.updates, ...fromBody.updates.filter((u) => !inFiles.has(u.name))];
  const names = new Set(updates.map((u) => u.name));
  const said = statedCount(pr);
  if (/外す/.test(fromBody.problem ?? '')) return { action: 'attention', reason: `${fromBody.problem}。人が見てからマージする` };
  if (names.size === 0) return { action: 'attention', reason: '本文からも差分からも版を読めない。人が見てからマージする' };
  if (said !== null && names.size < said && !fromFiles.npmPatch) {
    return { action: 'attention', reason: `${said} 件の更新のうち ${names.size} 件しか読めない。人が見てからマージする` };
  }
  /* Actions のメジャー更新は入れる（2026-11-29 に運営者が決めた）。止めるのは npm のメジャーだけ。
     どちらの PR かは、Dependabot の枝の名前（dependabot/github_actions/…）と、変えたファイルで見る */
  const workflowsOnly = (facts.files ?? []).length > 0
    && (facts.files ?? []).every((f) => /^\.github\/workflows\//.test(f.filename));
  const actionsPr = /^dependabot\/github_actions\//.test(pr.head?.ref ?? '') || workflowsOnly;
  const major = actionsPr ? [] : updates.filter((u) => bumpKind(u.from, u.to) === 'major');
  if (major.length) {
    return { action: 'attention', reason: `npm のメジャー更新（${listOf(major)}）。人が見てからマージする（絶対安全規則 6）` };
  }
  const unread = updates.filter((u) => bumpKind(u.from, u.to) === 'unknown');
  if (unread.length) {
    return { action: 'attention', reason: `版の上がりかたを読めない（${listOf(unread)}）。人が見てからマージする` };
  }

  const files = facts.files ?? [];
  const commits = facts.commits ?? [];
  if (files.length === 0) return { action: 'attention', reason: '変えたファイルを読めない' };
  if (commits.length === 0) return { action: 'attention', reason: 'コミットを読めない' };
  /* ファイルの一覧は 100 個ずつしか返らない。読んでいないものを「問題なし」に数えない */
  if (facts.changedFiles != null && facts.changedFiles !== files.length) {
    return { action: 'attention', reason: `変えたファイル ${facts.changedFiles} 個のうち ${files.length} 個しか読めない。人が見てからマージする` };
  }

  /* 作り直しのコミットを認めるのは、Dependabot のコミットのあとに 1 つだけ乗っているとき。
     2 つ目や、途中にはさまったものは、「Dependabot 以外のコミット」に数える */
  const places = facts.rebuiltPlaces ?? [];
  const rebuilt = places.length > 0 && commits.length > 1 && isRebuildCommit(commits[commits.length - 1]);
  const others = (rebuilt ? commits.slice(0, -1) : commits)
    .filter((c) => (c.author?.login ?? c.commit?.author?.name) !== DEPENDABOT);
  if (others.length) {
    return { action: 'attention', reason: 'Dependabot 以外のコミットが乗っている。人が見てからマージする' };
  }
  if (rebuilt) {
    const remade = facts.rebuiltFiles ?? [];
    const odd = remade.filter((f) => f.status !== 'modified' || !inPlaces(f.filename, places));
    if (remade.length === 0) return { action: 'attention', reason: '作り直しのコミットが変えたファイルを読めない' };
    if (odd.length) {
      return { action: 'attention', reason: `作り直しのコミットが、決まった置き場のファイルの中身のほかも変えている（${odd.map((f) => f.filename).join('、')}）` };
    }
  }
  const foreign = files.map((f) => f.filename).filter((f) => !fileAllowed(f) && !(rebuilt && inPlaces(f, places)));
  if (foreign.length) return { action: 'attention', reason: `Dependabot が想定外のファイルを変えている（${foreign.join('、')}）` };

  const ci = facts.ci ?? { state: 'none', failing: [] };
  const head = facts.headAt ? Date.parse(facts.headAt) : NaN;
  const justPushed = Number.isFinite(head) && now.getTime() - head < CI_START_GRACE_MS;
  if (ci.state === 'red') {
    /* 配るファイルに入る部品が上がると、作り直したファイルが足されるまで CI は赤い。ここで
       「赤い」と決めると、同じ回の見なおしがそこで終わり、足されて緑になっても、その晩は入らない
       （Actions の PR では作り直しは動かないので、待たない） */
    if (places.length > 0 && !actionsPr && !rebuilt && justPushed && !stale) {
      return { action: 'wait', reason: '作り直したファイルが足されるのを待っている', retry: true };
    }
    return { action: 'attention', reason: `CI が赤い（${ci.failing.join('、')}）` };
  }
  if (ci.state !== 'green') {
    /* 作り直したあとの CI は、アプリの側のワークフローが起こす。起こしそこねると、待っても始まらない */
    if (rebuilt && ci.state === 'none' && !justPushed) {
      return { action: 'attention', reason: '作り直したあとの CI が走っていない。Actions の CI で Run workflow を押し、この PR の枝を選ぶ' };
    }
    const what = ci.state === 'pending' ? 'CI の途中' : 'CI が走っていない';
    /* 同じ回のうちに見なおす値うちがあるのは、CI が走っているか、積みなおした直後で
       まだ CI が始まっていないときだけ（PR で CI が走らないリポジトリを 30 分待たない） */
    return stale
      ? { action: 'attention', reason: staleReason(what) }
      : { action: 'wait', reason: what, retry: ci.state === 'pending' || justPushed };
  }

  if (facts.mergeable === false || facts.mergeableState === 'dirty') {
    /* ぶつかったものは Dependabot が自分で rebase する */
    return stale ? { action: 'attention', reason: staleReason('main とぶつかっている') } : { action: 'wait', reason: 'main とぶつかっている（Dependabot が直すのを待つ）' };
  }
  if (facts.mergeableState === 'blocked') return { action: 'attention', reason: 'ブランチの保護ルールで止まっている' };

  if ((facts.behindBy ?? 0) > 0) {
    if (stale) return { action: 'attention', reason: staleReason('main に追いつかない') };
    return rebaseAskedRecently(facts, now)
      ? { action: 'wait', reason: 'main に追いつくのを待っている（rebase は頼んである）', retry: true }
      : { action: 'rebase', reason: `main より ${facts.behindBy} コミット遅れている`, retry: true };
  }
  if (facts.mergeable == null) return { action: 'wait', reason: 'GitHub がマージできるかを計算している途中', retry: true };

  if (facts.isSelf) {
    return { action: 'attention', reason: '入れてよい形だが、ポータル自身の PR は自動ではマージしない（PAT を持つワークフローがあるため）' };
  }
  return { action: 'merge', reason: `${listOf(updates)}${rebuilt ? `（作り直したファイル ${facts.rebuiltFiles.length} 個を含む）` : ''}` };
}

/**
 * 結果を人が読む形にする。Issue に貼るのは attention と unmeasured だけ
 * （マージした一覧は毎晩変わる。Issue に貼ると、毎晩「中身が変わった」コメントが付く）。
 *
 * @param {Array<{repo: string, number: number, title: string, url: string, action: string, reason: string, done?: string}>} rows
 * @param {Array<{repo: string, error: string}>} unmeasured
 * @param {{repos: number, today: string, dryRun: boolean, dryRunWhy?: string|null}} meta
 */
export function summarize(rows, unmeasured, { repos, today, dryRun, dryRunWhy = null }) {
  const pick = (action) => rows.filter((r) => r.action === action);
  const line = (r, withUrl) => `  ${r.repo}#${r.number}  ${r.reason}${r.done ? `（${r.done}）` : ''}${withUrl ? ` — ${r.url}` : ''}`;
  const section = (head, items, withUrl = false) => (items.length ? [`${head}（${items.length} 本）`, ...items.map((r) => line(r, withUrl)), ''] : []);
  const will = dryRun ? `（${dryRunWhy ?? '--dry-run な'}ので、実際にはしていない）` : '';
  const attention = [
    ...section('👀 人が見る', pick('attention'), true),
    ...(unmeasured.length
      ? [`❓ GitHub を読めなかったリポジトリ（${unmeasured.length} 本）`, ...unmeasured.map((u) => `  ${u.repo}: ${u.error}`), '']
      : []),
  ];
  const lines = [
    `艦隊 ${repos} 本の open な PR（${today}）${will}`,
    '',
    ...section(`✅ マージした${will}`, pick('merge')),
    ...section(`🔄 main に追いつくよう Dependabot に頼んだ${will}`, pick('rebase')),
    ...section('⏳ 待っている（次の回にまた見る）', pick('wait')),
    ...attention,
  ];
  if (!attention.length) lines.push('人が見る PR はありません。');
  return {
    lines,
    report: attention.length ? [`人が見る PR があります（${today}）`, '', ...attention] : [],
    code: attention.length ? 1 : 0,
  };
}

/* ── GitHub を読む・書くところ ────────────────────────── */

function headers(json = false) {
  const token = process.env.GITHUB_TOKEN;
  return {
    accept: 'application/vnd.github+json',
    'user-agent': AGENT,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

async function api(method, p, body) {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${p}`, { method, headers: headers(Boolean(body)), body: body ? JSON.stringify(body) : undefined });
    /* GitHub は朝夕に 1 回だけこけることがある。読むときだけ 1 回やり直す（書くときはやり直さない） */
    if (res.status >= 500 && method === 'GET' && i === 0) continue;
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
      throw new Error(`${method} ${p}: HTTP ${res.status} ${text}`);
    }
    return res.status === 204 ? null : res.json();
  }
}

const get = (p) => api('GET', p);

async function lastRebaseRequest(owner, repo, number, me) {
  const comments = await get(`/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`);
  const mine = (Array.isArray(comments) ? comments : [])
    .filter((c) => /^@dependabot rebase\s*$/.test(String(c.body ?? '').trim()))
    .filter((c) => !me || c.user?.login === me)
    .map((c) => c.created_at)
    .sort();
  return mine.length ? mine[mine.length - 1] : null;
}

export async function factsFor(owner, repo, info, pr, me) {
  const [detail, commits, files, checks, status, compare] = await Promise.all([
    get(`/repos/${owner}/${repo}/pulls/${pr.number}`),
    get(`/repos/${owner}/${repo}/pulls/${pr.number}/commits?per_page=100`),
    get(`/repos/${owner}/${repo}/pulls/${pr.number}/files?per_page=100`),
    get(`/repos/${owner}/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`),
    get(`/repos/${owner}/${repo}/commits/${pr.head.sha}/status`),
    get(`/repos/${owner}/${repo}/compare/${encodeURIComponent(info.default_branch)}...${pr.head.sha}`),
  ]);
  const behindBy = Number(compare?.behind_by ?? 0);
  /* 先頭のコミットを積んだ時刻（GitHub は古い順に返す）。Dependabot が積みなおすと新しくなる */
  const list = Array.isArray(commits) ? commits : [];
  const last = list[list.length - 1];
  const headAt = last?.commit?.committer?.date ?? null;
  /* 作り直しを認めるアプリでだけ、そのコミットが変えたファイルを読む */
  const rebuiltPlaces = REBUILT_PLACES[repo] ?? [];
  const rebuild = rebuiltPlaces.length > 0 && isRebuildCommit(last) ? await get(`/repos/${owner}/${repo}/commits/${last.sha}`) : null;
  return {
    isSelf: false,
    commits,
    files,
    changedFiles: detail?.changed_files ?? null,
    rebuiltPlaces,
    rebuiltFiles: rebuild?.files ?? [],
    ci: ciState(checks?.check_runs, status),
    mergeable: detail?.mergeable ?? null,
    mergeableState: detail?.mergeable_state ?? '',
    behindBy,
    headAt,
    lastRebaseAt: behindBy > 0 ? await lastRebaseRequest(owner, repo, pr.number, me) : null,
  };
}

function mergeMethod(info) {
  if (info.allow_merge_commit !== false) return 'merge';
  if (info.allow_squash_merge !== false) return 'squash';
  return 'rebase';
}

export async function inspectRepo(owner, repo, { isSelf, dryRun, me, now }) {
  const info = await get(`/repos/${owner}/${repo}`);
  if (info.archived) return [];
  const pulls = await get(`/repos/${owner}/${repo}/pulls?state=open&sort=created&direction=asc&per_page=100`);
  const rows = [];
  let mergedHere = false;
  for (const pr of Array.isArray(pulls) ? pulls : []) {
    const row = { repo, number: pr.number, title: pr.title, url: pr.html_url };
    const facts = pr.user?.login === DEPENDABOT ? await factsFor(owner, repo, info, pr, me) : {};
    facts.isSelf = isSelf;
    let { action, reason, retry = false } = decide(pr, facts, now);
    /* このリポジトリでは今 1 本入れた。残りは遅れるので、追いつきを頼む。
       追いついた（入れた 1 本の上で CI が緑になった）ら、同じ回の見なおしで入れる */
    if (action === 'merge' && mergedHere) {
      ({ action, reason, retry } = rebaseAskedRecently(facts, now)
        ? { action: 'wait', reason: '同じリポジトリで先に 1 本マージした（追いつくのを待っている）', retry: true }
        : { action: 'rebase', reason: '同じリポジトリで先に 1 本マージした（追いついてから入れる）', retry: true });
    }
    Object.assign(row, { action, reason, retry });

    if (action === 'merge') {
      if (!dryRun) {
        try {
          await api('PUT', `/repos/${owner}/${repo}/pulls/${pr.number}/merge`, { merge_method: mergeMethod(info), sha: pr.head.sha });
          row.done = 'マージ済み';
        } catch (error) {
          Object.assign(row, { action: 'attention', reason: `マージできなかった: ${error.message}` });
        }
      }
      if (row.action === 'merge') mergedHere = true;
    } else if (action === 'rebase' && !dryRun) {
      /* ⚠️ 本文は命令の 1 行だけにする。Dependabot は余計な字のついたコメントを命令として読まない */
      try { await api('POST', `/repos/${owner}/${repo}/issues/${pr.number}/comments`, { body: '@dependabot rebase' }); }
      catch (error) { Object.assign(row, { action: 'attention', reason: `rebase を頼めなかった: ${error.message}`, retry: false }); }
    }
    rows.push(row);
  }
  return rows;
}

/** 同じ回のうちに見なおすリポジトリ（待てば片づきそうな PR が残っているもの） */
export function reposToRetry(rows) {
  return [...new Set(rows.filter((r) => r.retry).map((r) => r.repo))];
}

/**
 * 追いつきを頼んだ PR を、同じ回のうちに見なおして入れる。
 *
 * 次の回まで待つと、そのあいだに main が進んで（配布・ほかのマージ）また遅れ、いつまでも入らない。
 * 2026-11-29 の初めての回では 8 本とも遅れていて rebase を頼んだが、同じ日の夜の配布で
 * main がまた進み、翌日の回でもまた遅れている、という形で 1 本も入らなかった。
 * Dependabot が積みなおし、その上で CI が終わるのを待ってから、同じ決まりで見なおす
 * （入れる条件はゆるめない。追いついていて、CI が緑のものだけを入れる）。
 *
 * @param {Array<object>} rows 1 回目の結果
 * @param {(repo: string) => Promise<Array<object>>} inspect 1 本のリポジトリを見なおす
 * @returns {Promise<Array<object>>} 見なおしたあとの結果（入れたものは残す）
 */
export async function catchUp(rows, inspect, {
  waitMs = CATCH_UP_WAIT_MS, pollMs = CATCH_UP_POLL_MS,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now(),
} = {}) {
  const end = clock() + waitMs;
  let current = rows;
  const gaveUp = new Set();
  let pending = reposToRetry(current);
  while (pending.length && clock() + pollMs <= end) {
    await sleep(pollMs);
    for (const repo of pending) {
      let fresh;
      try { fresh = await inspect(repo); } catch { gaveUp.add(repo); continue; }
      /* 入れたものは、もう open な PR の一覧に出ない。結果から消さずに残す */
      current = current.filter((r) => r.repo !== repo || (r.action === 'merge' && r.done)).concat(fresh);
    }
    pending = reposToRetry(current).filter((repo) => !gaveUp.has(repo));
  }
  return current;
}

async function main(argv) {
  const ledger = JSON.parse(fs.readFileSync(path.join(HERE, 'distribution.json'), 'utf8'));
  /* 予約で始まった回が授業の時間帯に当たったら、マージも rebase の依頼もせず、知らせるだけにする。
     入れてよいものは次の回（夜の予約か予備の回）に入れる */
  const schoolHours = argv.includes('--respect-school-hours') && inSchoolHours(new Date());
  const dryRun = argv.includes('--dry-run') || schoolHours;
  if (schoolHours) {
    console.log('授業の時間帯（日本時間の平日 7:30〜16:30）に始まった回なので、マージも rebase の依頼もせず、知らせるだけにする');
  }
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const only = at('--repo');
  const reportPath = at('--report');
  const repos = [...new Set([...fleetRepos(ledger), ledger.self])]
    .filter((r) => !only || r.toLowerCase() === String(only).toLowerCase())
    .sort();
  if (repos.length === 0) { console.error(`❌ 見るリポジトリがありません${only ? `（--repo ${only} は台帳にありません）` : ''}`); return 1; }
  if (!dryRun && !process.env.GITHUB_TOKEN) {
    console.error('❌ GITHUB_TOKEN がありません。マージには艦隊ぜんぶに書けるトークン（PAT_TOKEN）が要ります。'
      + '書かずに見るだけなら --dry-run を付けてください。');
    return 1;
  }

  let me = null;
  if (process.env.GITHUB_TOKEN) { try { me = (await get('/user'))?.login ?? null; } catch { me = null; } }
  const now = new Date();
  let rows = [];
  const unmeasured = [];
  /* 1 本ずつ順に見る。マージと rebase の依頼を、同じリポジトリの中で順番どおりにするため */
  for (const repo of repos) {
    try { rows.push(...await inspectRepo(ledger.owner, repo, { isSelf: repo === ledger.self, dryRun, me, now })); }
    catch (error) { unmeasured.push({ repo, error: error.message }); }
  }
  /* 追いつきを頼んだものは、同じ回のうちに見なおして入れる（--dry-run では頼んでいないので待たない） */
  if (!dryRun && reposToRetry(rows).length) {
    console.log(`追いつきを待って見なおす: ${reposToRetry(rows).join('、')}（最大 ${CATCH_UP_WAIT_MS / 60000} 分）`);
    rows = await catchUp(rows, (repo) => inspectRepo(ledger.owner, repo, { isSelf: repo === ledger.self, dryRun, me, now: new Date() }));
  }

  const out = summarize(rows, unmeasured, {
    repos: repos.length, today: todayJst(now), dryRun, dryRunWhy: schoolHours ? '授業の時間帯な' : null,
  });
  if (argv.includes('--json')) console.log(JSON.stringify({ rows, unmeasured }, null, 2));
  else for (const l of out.lines) console.log(l);
  if (reportPath) fs.writeFileSync(reportPath, out.report.join('\n') + (out.report.length ? '\n' : ''), 'utf8');
  return out.code;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
    .catch((error) => { console.error(`❌ ${error.stack ?? error.message}`); process.exit(1); });
}
