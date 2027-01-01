#!/usr/bin/env node
/* =====================================================================
 * tools/run-step.mjs — 朝の流れの 1 手順を、ほかを道連れにしない形で走らせる
 * =====================================================================
 * 使い方（.github/workflows/sync-updates.yml から呼ぶ）
 *
 *   node tools/run-step.mjs tools/build-manuals.mjs [その道具への引数…]
 *   node tools/run-step.mjs --gate tools/check-cards.mjs    公開の前の検査
 *   node tools/run-step.mjs --report                        つまずきを読み上げる
 *
 * ── なぜ要るのか ──────────────────────────────────
 *
 * Actions は、手順が 1 つ落ちると残りを全部飛ばす。朝の流れは 5 つの組み立てと
 * 4 つの検査が並んでいるので、マニュアルの組み立てが落ちただけで、更新情報も
 * 紹介ページもサイトマップも公開されない。2026-11 には、そうやって 14 回つづけて
 * 何も出なかった（わけは tools/lib/held.mjs）。
 *
 * ── 組み立ての手順 ────────────────────────────────
 *
 *   終わりかた            ここですること
 *   0                     そのまま次へ
 *   3（HELD_EXIT）        一部を据え置いた。書いたものは公開してよいので、残して次へ
 *   それ以外・時間切れ     途中で止まった。**書きかけを捨てて、走らせる前に戻して**次へ
 *
 * どれでも、ここは 0 で終わる。つまずきは帳面（$RUNNER_TEMP/stumbles.txt）に書き、
 * 公開したあとで --report が赤くする。帳面は Issue の本文にもなる。
 *
 * ⚠️ 書きかけを捨てるのを省かないこと。台帳だけ新しくてページが古い、といった形が
 *    残ると、あとの手順はそれを正しいものとして読む。
 *
 * ── 公開の前の検査（--gate） ──────────────────────
 *
 * こちらは通らなければ止める（1 で終わる）。まちがったものを公開しないための
 * 最後の線なので、据え置きにはできない。止めた理由だけは、帳面に写しておく。
 * ===================================================================== */
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELD_EXIT } from './lib/held.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOTES = join(process.env.RUNNER_TEMP || tmpdir(), 'stumbles.txt');

/** 1 手順の持ち時間。ふだんは長くても 1 分。固まった手順に、朝ぜんぶを使わせない */
const LIMIT_MS = Number(process.env.STEP_LIMIT_MS) || 8 * 60 * 1000;

const note = (lines) => appendFileSync(NOTES, `${lines.join('\n')}\n`);

/**
 * いまの作業場所を写しておき、あとで戻せるようにする。
 *
 * 別の索引（GIT_INDEX_FILE）を使うので、コミットの手順が見る本物の索引には触らない。
 */
function snapshot() {
  const dir = mkdtempSync(join(tmpdir(), 'run-step-'));
  const git = (...args) => execFileSync('git', args, {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') },
  }).trim();
  git('add', '-A');
  const tree = git('write-tree');
  return {
    restore() {
      git('add', '-A');                        // いまの様子を写してから
      git('read-tree', '--reset', '-u', tree); // 走らせる前へ戻す（増えたものは消える）
    },
    forget() { rmSync(dir, { recursive: true, force: true }); },
  };
}

/** 道具を走らせる。出力はそのまま流しながら、手元にも残す */
function launch(tool, args) {
  return new Promise((done) => {
    /* detached にするのは、時間切れのときに孫（絵を作る Python）ごと止めるため */
    const child = spawn(process.execPath, [tool, ...args],
      { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', late = false;
    child.stdout.setEncoding('utf8').on('data', (s) => { out += s; process.stdout.write(s); });
    child.stderr.setEncoding('utf8').on('data', (s) => { err += s; process.stderr.write(s); });
    const timer = setTimeout(() => {
      late = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ちょうど終わったところ */ }
    }, LIMIT_MS);
    child.on('close', (code) => { clearTimeout(timer); done({ code, out, err, late }); });
  });
}

const marked = (text, mark) => text.split('\n').filter((line) => mark.test(line)).map((line) => line.trim());

async function step(tool, args) {
  const before = snapshot();
  const { code, out, err, late } = await launch(tool, args);
  const marks = marked(out, /^❌/);

  if (code === 0 || code === HELD_EXIT) {
    if (marks.length) note(marks);
    else if (code) note([`❌ ${tool} にやり残しがあります（わけは実行の記録にあります）`]);
  } else {
    before.restore();
    const why = late ? `${Math.round(LIMIT_MS / 60000)} 分たっても終わらなかったため`
      : (marked(err, /^(\w*Error|SyntaxError)\b/)[0] ?? `終わりかた ${code}`);
    const line = `❌ ${tool} が途中で止まりました（${why}）。`
      + '書きかけは捨てました。この手順の受け持ちは、前の日のまま公開しています';
    console.log(line);
    note([line, ...marks]);
  }
  before.forget();
  return 0;
}

async function gate(tool, args) {
  const { code, out, err } = await launch(tool, args);
  if (code === 0) return 0;
  note([`❌ 公開の前の検査（${tool}）が通らなかったので、この回は何も公開していません`,
    ...marked(`${out}\n${err}`, /FAIL|❌/).slice(0, 20).map((line) => `   ${line}`)]);
  return 1;
}

function report() {
  const notes = existsSync(NOTES) ? readFileSync(NOTES, 'utf8').trim() : '';
  if (!notes) { console.log('✅ やり残しはありません'); return 0; }
  for (const line of notes.split('\n')) {
    console.log(process.env.GITHUB_ACTIONS ? `::error::${line.replace(/^❌ /, '')}` : line);
  }
  return 1;
}

const [first, ...rest] = process.argv.slice(2);
if (!first) {
  console.error('使い方: node tools/run-step.mjs [--gate] <道具> [引数…] ／ --report');
  process.exit(2);
}
process.exitCode = first === '--report' ? report()
  : first === '--gate' ? await gate(rest[0], rest.slice(1))
    : await step(first, rest);
