"""Files that are whole or not there, and the little of PNG the server has to know."""
import json
import os
import struct
import time
import zlib
from pathlib import Path


def write(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + '.tmp')
    with open(tmp, 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    for wait in (.05, .1, .2, .4, None):
        try:
            return os.replace(tmp, path)
        except PermissionError:  # a virus scanner or backup has the old one open for a moment
            if wait is None:
                raise
            time.sleep(wait)


def write_json(path: Path, value) -> None:
    write(path, json.dumps(value, ensure_ascii=False, indent=1).encode())


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text('utf-8-sig'))
    except (OSError, ValueError):
        return default


def png_size(data: bytes) -> tuple[int, int]:
    if len(data) < 33 or data[:16] != b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR':
        raise ValueError('not a PNG')
    return struct.unpack('>II', data[16:24])


def flat_png(w: int, h: int, rgb: bytes) -> bytes:
    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress((b'\0' + rgb * w) * h)) + chunk(b'IEND', b''))
