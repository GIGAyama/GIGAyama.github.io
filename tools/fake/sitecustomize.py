"""テストのときだけ使う、偽の raw.githubusercontent.com（tools/morning.test.mjs）。

Python は、PYTHONPATH の上にあるこの名前のファイルを、起動のときに自分で読む。
画面写真の控えを作る道具は 1 文字も変えずに、取りに行く先だけを差しかえられる。
何を答えるかは github.mjs と同じ JSON（FAKE_WORLD）で決める。
"""
import json
import os
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib


def picture(size: int) -> bytes:
    """size × size の PNG。大きさが違えばバイト数も変わる。"""
    def part(kind: bytes, data: bytes) -> bytes:
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    rows = b''.join(b'\0' + bytes((x * y) % 251 for x in range(size * 3)) for y in range(size))
    return (b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
            + part(b'IDAT', zlib.compress(rows)) + part(b'IEND', b''))


class Answer:
    def __init__(self, body: bytes):
        self.body, self.headers = body, {'Content-Length': str(len(body))}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self) -> bytes:
        return self.body


def urlopen(req, timeout=None):
    with open(os.environ['FAKE_WORLD'], encoding='utf-8') as f:
        world = json.load(f)
    url = urllib.parse.unquote(req.full_url)
    name, path = url.removeprefix('https://raw.githubusercontent.com/GIGAyama/').split('/HEAD/')
    repo = world['repos'].get(name, {'files': {}})
    if world.get('down') or repo.get('busy'):
        raise urllib.error.URLError('ECONNREFUSED')
    if path not in repo['files']:
        raise urllib.error.HTTPError(url, 404, 'Not Found', {}, None)
    size = repo['files'][path]
    return Answer(picture(size) if isinstance(size, int) else size.encode())


if 'FAKE_WORLD' in os.environ:
    urllib.request.urlopen = urlopen
    time.sleep = lambda _: None
