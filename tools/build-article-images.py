#!/usr/bin/env python3
"""記事の画面写真のうち、GitHub からしか読めないものを自分のドメインに移す。

  python3 tools/build-article-images.py                足りないものと、撮り直されたものを作る
  python3 tools/build-article-images.py --slug qalc    そのアプリだけ（何度でも書ける）
  python3 tools/build-article-images.py --force        ぜんぶ作り直す
  python3 tools/build-article-images.py --check        ページが指す控えが、みな在るかを見る
                                                       （ネットワークは使わない）

  使い方マニュアルの画面写真も、同じ仕組みで移す（--kind manual を足す）。

⚠️ **ふだん、人が走らせることはない。** 記事は tools/build-articles.mjs、マニュアルは
   tools/build-manuals.mjs が、ページを書く手前でこれを呼ぶ（tools/lib/make-pictures.mjs）。
   2026-12 までは人が走らせるまで控えができず、写真が 1 枚足されるたびに朝の更新が
   全部止まっていた（わけは tools/lib/held.mjs）。

終わりかた: 0 ＝ そろった ／ 3 ＝ 作れなかったものがある（❌ の行に名前と理由を出す）

  ⚠️ マニュアルは印刷して配られる。GitHub を塞いでいる学校では、控えが
     無いと画面写真が 1 枚も出ない。記事より効く。

必要なもの: Pillow（手元なら pip install pillow。朝の流れは tools/requirements.txt の版を入れる）。
絵を作るときだけ要る。--check は入っていなくても通る。

── なぜ要るのか ────────────────────────────────

記事の画像 810 枚のうち **234 枚（29%）が raw.githubusercontent.com** から
読まれている。11 本の記事で、1 本あたり約 21 枚。

残る 20 本は自分のサブドメインから出ていて問題ない。
docs/ を配っていない Vite のアプリだけがこうなっている。

危ないところが 2 つある。

  1. 記事の 29 本が「校内のフィルタリングで許可を」と書いているとおり、
     学校は外部ドメインを塞ぐ。GitHub が塞がれている学校では、
     その 11 本は画面写真が 21 枚まとめて出ない。
     説明が絵で成り立っている記事なので、読めなくなる。

  2. 468 か所すべてが /HEAD/（ブランチの先頭）を指していて、
     コミットで固定されているものは 0 件。画像の名前を変えたり
     フォルダを整理した瞬間、過去の記事の画像が黙って消える。

── なぜ全部ではなく 234 枚なのか ──────────────────

31 本ぶんを全部取り込むと 717 枚・約 170MB になる。これは重すぎるので、
build-articles.mjs のコメントにあるとおり見送られている。

ここで移すのは**サブドメインから読めない 11 本ぶんだけ**。
うまく読めている 20 本には触らない。WebP にして約 9MB で収まる。
（1 枚あたり約 39KB。実測した）

── どこに置くか ────────────────────────────────

assets/article/<slug>/<元のファイル名>.webp

assets/thumbs/ と同じ考え方で、自分のドメインから配る。
build-articles.mjs は、ここにそろっている記事だけを、ここを指す形で書き出す。
1 枚でも足りなければ、その記事は前の日のページのまま残る。
"""

import argparse
import http.client
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
APPS = ROOT / 'apps'

# 記事とマニュアルで、置き場も台帳も別にする。どちらも 01-home.png のような
# 名前になるので、同じ入れ物に入れると必ずぶつかる。
KINDS = {
    'article': {
        'out': ROOT / 'assets' / 'article',
        'needs': ROOT / 'data' / 'article-images.json',
        'pages': '*/index.html',
        'builder': 'tools/build-articles.mjs',
        'label': '記事',
    },
    'manual': {
        'out': ROOT / 'assets' / 'manual',
        'needs': ROOT / 'data' / 'manual-images.json',
        'pages': '*/manual/index.html',
        'builder': 'tools/build-manuals.mjs',
        'label': '使い方マニュアル',
    },
}
KIND = KINDS['article']          # main() が --kind で差し替える
OUT = KIND['out']
NEEDS = KIND['needs']

# 画面写真は横 1000px 前後。これ以上は読むのに要らない
MAX_W = 1280
QUALITY = 78

# 答えなかったときの待ちかた。1 回の揺れで 1 本が据え置かれないよう、少し待って
# やり直す。続けて答えなければ相手が落ちているので、残りはもう聞かない
TIMEOUT = 20
WAITS = (1, 4)
GIVE_UP_AFTER = 3

LEFT_UNDONE = 3          # 終わりかた。tools/lib/held.mjs の HELD_EXIT と同じ


class NotThere(Exception):
    """GitHub が「無い」と答えた。待っても直らない。"""


class Unreachable(Exception):
    """GitHub が答えない。次の回には直っているかもしれない。"""


missed = 0               # 続けて答えなかった回数
missed_why = ''


def ask(url: str, method: str = 'GET') -> tuple[int | None, bytes]:
    """取りに行く。戻り値は（Content-Length, 中身）。HEAD なら中身は空。"""
    global missed, missed_why
    if missed >= GIVE_UP_AFTER:
        raise Unreachable(missed_why)              # もう聞かない。文は同じにして、1 行にまとめる
    # 画像の名前に日本語が入っていることがある
    req = urllib.request.Request(urllib.parse.quote(url, safe="%/:?=&#+,;@~!$'()*"),
                                 method=method, headers={'User-Agent': 'giga-school-build'})
    why = ''
    for wait in (*WAITS, None):
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                body = r.read()
                size = r.headers.get('Content-Length')
            missed = 0
            return (int(size) if size else None), body
        except urllib.error.HTTPError as e:
            if e.code in (404, 410):
                missed = 0
                raise NotThere from e
            why = f'HTTP {e.code}'
            if e.code < 500 and e.code != 429:
                break                              # 待っても変わらない断られかた
        except (OSError, http.client.HTTPException) as e:
            why = type(e).__name__
        if wait is not None:
            time.sleep(wait)
    missed += 1
    missed_why = f'GitHub が答えませんでした（{why}）'
    raise Unreachable(missed_why)


def targets(only: list[str]) -> dict[str, list[str]]:
    """どのアプリの、どの画像を移すのか。

    組み立ての側が書き出す台帳（data/article-images.json）を読む。
    ここには「サブドメインから画像が読めなかった記事」と、その画像ぜんぶの
    元 URL が入っている。

    ⚠️ 以前は、書き出し済みのページから raw の URL を拾っていた。
       それだと、いちど控えに載った記事はページに raw が 1 つも出なくなるので、
       あとから足した画像も撮り直した画像も、二度と対象に入らない。
       2026-08-25 に qalc で、足した 2 枚が出ず、撮り直した 5 枚が古いまま
       残っているのが見つかった。
    """
    if not NEEDS.exists():
        return {}
    apps = json.loads(NEEDS.read_text(encoding='utf-8')).get('apps', {})
    return {slug: sorted(set(v.get('images') or []))
            for slug, v in sorted(apps.items()) if not only or slug in only}


def sources_path(slug: str) -> Path:
    """作ったときの元の大きさを控えておく場所。"""
    return OUT / slug / '.sources.json'


def load_sources(slug: str) -> dict:
    try:
        return json.loads(sources_path(slug).read_text(encoding='utf-8'))
    except Exception:                                # noqa: BLE001
        return {}


# 控えと元の関係。3 つある。真偽の 2 つに潰さないこと（下の ⚠️ を読むこと）
FRESH = 'fresh'        # 元と同じ。そのままでよい
CHANGED = 'changed'    # 元が差しかわった、またはいつの控えか分からない。作り直す
UNKNOWN = 'unknown'    # 元に届かなかった。控えは在るので、そのまま使う


def freshness(url: str, name: str, seen: dict) -> str:
    """控えが元と合っているか。FRESH / CHANGED / UNKNOWN のどれかを返す。

    撮り直した画像は、名前が同じまま中身だけ変わる。ここを見ないと、
    古い写真がページに出たまま誰も気づかない。

    ⚠️ ここはかつて is_stale() という真偽を返す関数で、「元に届かなかった」が
       「そのまま」に、「いつの控えかの記録が無い」が「差しかわった」に潰れていた。
       GitHub が落ちた朝は 317 枚ぜんぶが黙って緑になり、記録の無い朝は 230 枚が
       偽の警報になって、混ざっていた本物の欠け 8 枚を埋もれさせた（2026-08-26）。
    """
    was = seen.get(name, {}).get('bytes')
    if not isinstance(was, int):
        return CHANGED         # いつの控えか分からない。作り直せば記録が付く
    try:
        now, _ = ask(url, 'HEAD')
    except NotThere:
        return CHANGED         # 元が消えた。取りに行って、理由を言わせる
    except Unreachable:
        return UNKNOWN
    if now is None:
        return UNKNOWN
    return CHANGED if now != was else FRESH


def local_name(url: str) -> str:
    """URL の最後のファイル名から、置き場所の名前を決める。

    ⚠️ ここは URL の見た目ではなくファイル名だけを使う。
       /HEAD/ を名前に含めると、ブランチ名が変わったときに
       同じ画像が別名で二重に置かれる。
    """
    return re.sub(r'\.[a-z0-9]+$', '.webp', url.rsplit('/', 1)[-1], flags=re.I)


def build(url: str, dst: Path) -> int:
    """1 枚を取ってきて WebP にする。戻り値は元のバイト数。"""
    from PIL import Image

    _, raw = ask(url)
    done = io.BytesIO()
    with Image.open(io.BytesIO(raw)) as im:
        if im.width > MAX_W:
            im = im.resize((MAX_W, round(im.height * MAX_W / im.width)), Image.LANCZOS)
        im.convert('RGB').save(done, 'WEBP', quality=QUALITY, method=6)

    # ⚠️ 置き場へじかに書かない。途中で止まると、欠けた絵が「控えは在る」顔で残る
    dst.parent.mkdir(parents=True, exist_ok=True)
    part = dst.with_name(dst.name + '.part')
    try:
        part.write_bytes(done.getvalue())
        os.replace(part, dst)
    finally:
        part.unlink(missing_ok=True)
    return len(raw)


def why_not(e: Exception) -> str:
    """作れなかったわけ。「待てば直る」のか「人が直す」のかが分かる言い方にする。"""
    if isinstance(e, NotThere):
        return 'アプリのリポジトリに、その名前の写真がありません'
    if isinstance(e, Unreachable):
        return f'{e}。次の回にもう一度取りに行きます'
    if isinstance(e, ImportError):
        return '絵を作る部品（Pillow）が入っていません'
    return f'写真として読めませんでした（{type(e).__name__}）'


def make(only: list[str], force: bool) -> int:
    made = kept = unsure = 0
    failed: dict[tuple[str, str], list[str]] = {}    # (slug, わけ) → 名前

    todo = targets(only)
    for slug, urls in todo.items():
        seen = load_sources(slug)
        before = json.dumps(seen, sort_keys=True)
        for url in urls:
            name = local_name(url)
            dst = OUT / slug / name
            if dst.exists() and not force:
                state = freshness(url, name, seen)
                if state != CHANGED:
                    kept += 1
                    unsure += state == UNKNOWN
                    continue
            try:
                seen[name] = {'url': url, 'bytes': build(url, dst)}
                made += 1
            except Exception as e:                       # noqa: BLE001
                note = '前の写真のまま出しています' if dst.exists() else 'まだ出せません'
                # 人が探すのは、アプリに置いた名前のほう（01-home.png）。控えの名前ではない
                failed.setdefault((slug, f'{why_not(e)}。{note}'), []).append(url.rsplit('/', 1)[-1])
        if json.dumps(seen, sort_keys=True) != before:
            sources_path(slug).write_text(
                json.dumps(seen, ensure_ascii=False, indent=1, sort_keys=True) + '\n',
                encoding='utf-8')

    print(f'{KIND["label"]}の画面写真：新しく {made} 枚 / そのまま {kept} 枚（{len(todo)} 本ぶん）')
    if unsure:
        print(f'  （うち {unsure} 枚は、元に届かず照らせていません。控えは在るので、そのまま使います）')
    for (slug, why), names in failed.items():
        more = f' ほか {len(names) - 4} 枚' if len(names) > 4 else ''
        print(f'❌ {KIND["label"]}の画面写真（{slug}）: {"、".join(names[:4])}{more} … {why}')
    return LEFT_UNDONE if failed else 0


def check() -> int:
    """公開するページが指している控えが、みな手元に在るか。

    ⚠️ 元のリポジトリとは照らさない。照らしていたころは、どこかのアプリが写真を
       1 枚撮り直すだけで、**関係のない PR が赤くなった**（2026-12-31）。
       元と照らすのは作る側の仕事で、毎日の組み立てが済ませている。
    """
    used = re.compile(rf'/assets/{OUT.name}/([^"\'\s)]+)')
    names = {name for page in APPS.glob(KIND['pages'])
             for name in used.findall(page.read_text(encoding='utf-8'))}
    lacking = sorted(name for name in names if not (OUT / name).exists())
    if lacking:
        print(f'❌ ページが指しているのに、手元に無い画面写真が {len(lacking)} 枚あります')
        print(f'   {", ".join(lacking[:5])}')
        print(f'   node {KIND["builder"]} を走らせると、控えを作ってページを組み直します')
        return 1
    print(f'✅ {KIND["label"]}の画面写真はそろっています（{len(names)} 枚）')
    return 0


def main() -> int:
    global KIND, OUT, NEEDS
    parser = argparse.ArgumentParser(description='記事とマニュアルの画面写真の控えを作る')
    parser.add_argument('--kind', choices=KINDS, default='article')
    parser.add_argument('--slug', action='append', default=[], help='このアプリだけ（何度でも）')
    parser.add_argument('--force', action='store_true', help='作り直す')
    parser.add_argument('--check', action='store_true', help='ページが指す控えが在るかだけ見る')
    args = parser.parse_args()

    KIND = KINDS[args.kind]
    OUT, NEEDS = KIND['out'], KIND['needs']
    return check() if args.check else make(args.slug, args.force)


if __name__ == '__main__':
    sys.exit(main())
