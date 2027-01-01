#!/usr/bin/env python3
"""共有されたときに出る絵（og:image）を、カードのサムネイルから作る。

  python3 tools/build-og.py               足りないものだけ作る
  python3 tools/build-og.py --slug qalc   そのアプリの絵を作る（何度でも書ける）
  python3 tools/build-og.py --force       作り直す
  python3 tools/build-og.py --check       足りていないものがあるかだけ見る

⚠️ **ふだん、人が走らせることはない。** tools/build-articles.mjs が、記事のページを書く
   手前で --slug を付けて呼ぶ（tools/lib/make-pictures.mjs）。先に作っておかないと、
   ページが共通の絵を指したまま公開される。

終わりかた: 0 ＝ そろった ／ 1 ＝ --check で足りない ／ 3 ＝ 作れなかったものがある

必要なもの: Pillow（手元なら pip install pillow。朝の流れは tools/requirements.txt の版を入れる）。
絵を作るときだけ要る。--check は入っていなくても通る。
サイトの組み立て（tools/*.mjs）は依存なしのままで、これが無くても壊れない。

── なぜ要るのか ────────────────────────────────

紹介ページの og:image は、記事の 1 枚目の画面写真を使っている。
ただし自分のドメインから出せるものに限る（SNS のクローラは
raw.githubusercontent.com を取りに行けないことがあり、
ブランチの先頭を指すので壊れやすくもある）。

Vite で dist/ だけを配っているアプリは、記事の画像がサブドメインから読めない。
そのため 31 本のうち 11 本が、中身と関係のない共通の絵で共有されていた。
X や LINE に貼られたとき、3 本に 1 本が「どのアプリの話か分からないカード」になる。

── なぜサムネイルから作るのか ──────────────────────

assets/thumbs/<slug>-1.webp は、そのアプリの画面を作者が選んだもので、
すでに自分のドメインにある。材料はもう手元にあった。

足りなかったのは形式だけ。WebP はクローラが読めないことがあるので
（似顔絵の og-profile.jpg を JPEG にしてあるのと同じ理由）、JPEG に変える。

── 足りていない記事にだけ作る理由 ──────────────────

サムネイルは記事の 1 枚目とは限らず、途中の画面のこともある
（「ハンデ設定（カベの枚数）」のような）。それでも、サイト共通の絵よりは
「そのアプリの実際の画面」のほうが手がかりになる。

一方、いま記事の画面写真が使えている 20 本まで差し替えると、
うまくいっているものを、より弱い絵に変えることになる。
だから**共通の絵に落ちている記事にだけ**作る。

── 文字を焼き込まない理由 ────────────────────────

アプリ名を絵の中に入れると見栄えはよくなるが、日本語のフォントが要る。
どのフォントが入っているかは環境によって違うので、作った人によって
出来上がりが変わる。題と説明は og:title / og:description で渡るので、
絵は画面写真だけにしてある。
"""

import argparse
import os
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
THUMBS = ROOT / 'assets' / 'thumbs'
APPS = ROOT / 'apps'
OUT = ROOT / 'assets' / 'og'

# 「この記事は記事の画面写真を使えていない」の目印。
# ⚠️ 2 つ見る。作ったあとは og:image が assets/og/<slug>.jpg に変わるので、
#    共通の絵だけを目印にすると、次からは対象から外れてしまう。
#    そうなると --check が素通りし、--force も何も作り直さなくなる。
GENERIC = 'og:image" content="https://giga-school.com/assets/og.png"'
MADE = 'og:image" content="https://giga-school.com/assets/og/'

# SNS のカードの大きさ。og:image:width / height にも同じ数を書いている
SIZE = (1200, 630)
PAD = 40
# 地の色。style.css の --brand（#0f4a94）と同じ
BG = (15, 74, 148)
QUALITY = 82


LEFT_UNDONE = 3          # 終わりかた。tools/lib/held.mjs の HELD_EXIT と同じ


def build(src: Path, dst: Path) -> None:
    """サムネイル 1 枚を 1200×630 の JPEG にする。"""
    from PIL import Image

    with Image.open(src) as im:
        im = im.convert('RGB')
        # 縦横比が違う（サムネイルは 16:10、カードは約 1.9:1）ので、
        # 切らずに収める。切ると画面の端の説明が消えることがある
        box = (SIZE[0] - PAD * 2, SIZE[1] - PAD * 2)
        scale = min(box[0] / im.width, box[1] / im.height)
        shot = im.resize((round(im.width * scale), round(im.height * scale)),
                         Image.LANCZOS)
        card = Image.new('RGB', SIZE, BG)
        card.paste(shot, ((SIZE[0] - shot.width) // 2, (SIZE[1] - shot.height) // 2))
        dst.parent.mkdir(parents=True, exist_ok=True)
        part = dst.with_name(dst.name + '.part')
        try:
            card.save(part, 'JPEG', quality=QUALITY, optimize=True, progressive=True)
            os.replace(part, dst)
        finally:
            part.unlink(missing_ok=True)


def needed() -> list[str]:
    """共通の絵に落ちている記事の slug。書き出し済みのページから見分ける。"""
    out = []
    for page in sorted(APPS.glob('*/index.html')):
        slug = page.parent.name
        html = page.read_text(encoding='utf-8')
        if GENERIC in html or f'{MADE}{slug}.jpg"' in html:
            out.append(slug)
    return out


def make(slugs: list[str], force: bool) -> int:
    made = kept = 0
    failed = []
    for slug in slugs:
        dst = OUT / f'{slug}.jpg'
        if dst.exists() and not force:
            kept += 1
            continue
        try:
            build(THUMBS / f'{slug}-1.webp', dst)
            made += 1
        except ImportError:
            failed.append(f'{slug}（絵を作る部品（Pillow）が入っていません）')
        except FileNotFoundError:
            failed.append(f'{slug}（サムネイルがありません）')
        except Exception as e:                           # noqa: BLE001
            failed.append(f'{slug}（{type(e).__name__}）')

    print(f'共有の絵：新しく {made} 本 / そのまま {kept} 本')
    if failed:
        print(f'❌ 共有の絵を作れませんでした: {"、".join(failed)}。サイト共通の絵のまま出しています')
    return LEFT_UNDONE if failed else 0


def check() -> int:
    slugs = needed()
    lacking = [s for s in slugs if not (OUT / f'{s}.jpg').exists()]
    if lacking:
        print(f'❌ 共有の絵が足りません（{len(lacking)} 本）: {", ".join(lacking)}')
        print('   python3 tools/build-og.py で作れます')
        return 1
    print(f'✅ 共有の絵はそろっています（{len(slugs)} 本）')
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description='共有されたときに出る絵を作る')
    parser.add_argument('--slug', action='append', default=[], help='このアプリの絵を作る（何度でも）')
    parser.add_argument('--force', action='store_true', help='作り直す')
    parser.add_argument('--check', action='store_true', help='足りていないものがあるかだけ見る')
    args = parser.parse_args()
    return check() if args.check else make(args.slug or needed(), args.force)


if __name__ == '__main__':
    sys.exit(main())
