#!/usr/bin/env python3
"""Rasterize the existing app-icon.svg geometry without third-party dependencies.

The 32-unit artwork stays inside the maskable central safe circle (radius 12.8).
Run from any directory after changing the icon; review the SVG geometry below
when updating the brand artwork.
"""

from pathlib import Path
import math
import struct
import zlib

PUBLIC = Path(__file__).resolve().parents[1] / 'public'
BACKGROUND = (15, 17, 21)
FOREGROUND = (241, 243, 247)
STROKE_RADIUS = 2.5 / 2
SEGMENTS = (((3, 11), (7, 15)), ((7, 15), (25, 15)), ((25, 15), (29, 11)), ((10, 15), (10, 19)), ((22, 15), (22, 19)))
WHEELS = ((10, 22), (22, 22))


def segment_distance_squared(x, y, start, end):
    ax, ay = start
    dx, dy = end[0] - ax, end[1] - ay
    t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
    return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2


def covered(x, y):
    # Undo the SVG group's translate(4 4) scale(.75).
    x, y = (x - 4) / .75, (y - 4) / .75
    if not (1.5 <= x <= 30.5 and 9.5 <= y <= 26.5):
        return False
    return any(segment_distance_squared(x, y, a, b) <= STROKE_RADIUS ** 2 for a, b in SEGMENTS) or any(abs(math.hypot(x - cx, y - cy) - 3) <= STROKE_RADIUS for cx, cy in WHEELS)


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)


def render(size):
    rows = bytearray()
    scale = 32 / size
    samples = (.125, .375, .625, .875)
    for y in range(size):
        rows.append(0)
        for x in range(size):
            hits = sum(covered((x + sx) * scale, (y + sy) * scale) for sy in samples for sx in samples)
            rows.extend(round(bg + (fg - bg) * hits / 16) for bg, fg in zip(BACKGROUND, FOREGROUND))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b'')


def render_favicon():
    # ICO supports a PNG image payload. Keep the same artwork as the install icons.
    data = render(32)
    header = struct.pack('<HHH', 0, 1, 1)
    entry = struct.pack('<BBBBHHII', 32, 32, 0, 0, 1, 32, len(data), 22)
    return header + entry + data


if __name__ == '__main__':
    (PUBLIC / 'favicon.ico').write_bytes(render_favicon())
    for name, size in (('apple-touch-icon.png', 180), ('app-icon-192.png', 192), ('app-icon-512.png', 512)):
        data = render(size)
        (PUBLIC / name).write_bytes(data)
        print(f'{name}: {size}x{size}, {len(data)} bytes')
