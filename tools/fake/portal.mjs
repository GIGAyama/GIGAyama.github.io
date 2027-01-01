/**
 * テストのときだけ使う、ポータルの写し（tools/morning.test.mjs・tools/morning-push.test.mjs）。
 *
 * いまの中身を一時フォルダーへ写し、push する先も手元に作る。朝の流れを本物の手順で
 * 走らせても、外へは 1 回もつながらず、ここのファイルにも触らない。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * 絵を作る部品（Pillow）が要るテストを、走らせてよいか。
 *
 * 入っていない手元では飛ばす。**CI では飛ばさない。** 飛ばすと、控えを作るところを
 * 一度も確かめないまま緑になり、確かめたつもりで公開することになる。
 */
export const canDraw = Boolean(process.env.CI) || spawnSync('python3', ['-c', 'import PIL']).status === 0;

/** 外へつなぐ手順。部品の取り寄せと、Issue への書きこみ。**テストで走らせないこと** */
const OUTSIDE = ['絵を作る部品を入れる', '結果を Issue に知らせる'];

/**
 * ワークフローに書いてある手順を、上から順に。
 *
 * テストの側に手順を写さない。写すと、順番や引数を変えたときに、テストだけが
 * 古い並びを確かめつづける。
 */
export const STEPS = readFileSync(join(ROOT, '.github/workflows/sync-updates.yml'), 'utf8')
  .split(/^ {6}- /m).slice(1)
  .map((text) => ({
    name: text.match(/^(?: {8})?name: (.*)$/m)?.[1],
    always: /^ {8}if: .*!cancelled\(\)/m.test(text),
    run: text.match(/^ {8}run: \|\n((?: {10}.*\n|\s*\n)+)/m)?.[1].replace(/^ {10}/gm, '')
      ?? text.match(/^ {8}run: (?!\|)(.*)$/m)?.[1],
  }))
  .filter((step) => step.run && !OUTSIDE.includes(step.name));

/* 手元の鍵や git の設定に左右されないようにする */
const { GITHUB_TOKEN, GH_TOKEN, GITHUB_ACTIONS, ...clean } = process.env;
const ENV = { ...clean, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

export function makePortal() {
  const box = mkdtempSync(join(tmpdir(), 'morning-'));
  const dir = join(box, 'portal');
  const origin = join(box, 'origin.git');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', maxBuffer: 1 << 28 });
  const commit = (cwd, message) => {
    git(cwd, 'add', '-A');
    git(cwd, '-c', 'user.name=人', '-c', 'user.email=hito@example.invalid', 'commit', '-q', '-m', message);
  };

  for (const file of git(ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')) {
    /* . で始まる置き場は、朝の流れに関わらない */
    if (!file || file.startsWith('.') || !existsSync(join(ROOT, file))) continue;
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    cpSync(join(ROOT, file), join(dir, file));
  }
  git(box, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  commit(dir, 'はじめ');
  git(dir, 'push', '-q', '-u', 'origin', 'main');

  return {
    box, dir, git, commit,
    /** 手順を 1 つ、Actions と同じく bash -e で */
    run: (step, env) => spawnSync('bash', ['-e', '-c', step.run],
      { cwd: dir, env: { ...ENV, ...env }, encoding: 'utf8' }),
    /** 別の人の手元 */
    clone(name) { git(box, 'clone', '-q', origin, name); return join(box, name); },
    /** 公開されているもの（push した先の main）の中身。無ければ null */
    published(path) {
      const got = spawnSync('git', ['show', `main:${path}`], { cwd: origin, maxBuffer: 1 << 28 });
      return got.status === 0 ? got.stdout.toString() : null;
    },
    head: () => git(origin, 'rev-parse', 'main'),
    forget: () => rmSync(box, { recursive: true, force: true }),
  };
}
