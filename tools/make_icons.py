"""eTOR 앱 아이콘 생성 스크립트 (원본: tools/etor-icon-source.png, 1254x1254).

사용법: python tools/make_icons.py icons
생성: etor-192.png, etor-512.png      purpose any. 원본의 둥근 사각형만 남기고 바깥 검정은 투명
      etor-maskable-512.png           전면 배경. 그림 전체가 안전 영역(지름 80% 원) 안에 들어간다
      etor-apple-180.png              전면 배경, 투명 없음 (모서리는 iOS가 자른다)

아이콘을 또 바꿀 때는 파일 이름도 바꾼다. Chrome은 설치된 앱의 아이콘을 주소가 바뀌어야 새로 받는다.
"""
import os
import sys

import numpy as np
from PIL import Image

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'etor-icon-source.png')
BOX = (9, 5, 1245, 1246)          # 원본에서 둥근 사각형이 차지하는 범위
ART = (100, 268, 1152, 1112)      # 글자와 곡선이 있는 범위
ART_CENTER = (625.5, 690)         # 글자 + 곡선의 가운데
SAFE_RADIUS = 0.40                # maskable 안전 영역 반지름(한 변 대비)


def blur(arr, radius):
    """2차원 float 배열의 가우시안 흐림."""
    half = int(radius * 3)
    k = np.exp(-np.arange(-half, half + 1) ** 2 / (2 * radius * radius))
    k /= k.sum()

    def along(a):
        padded = np.pad(a, ((0, 0), (half, half)), mode='edge')
        return np.stack([np.convolve(row, k, mode='valid') for row in padded])

    return along(along(np.asarray(arr, np.float64)).T).T


def shape_mask(rgb):
    """둥근 사각형 안쪽 = 1. 줄마다 검정이 아닌 첫/끝 화소 사이를 채운 뒤 경계를 다듬는다."""
    lit = rgb.max(2) > 18
    mask = np.zeros(lit.shape, np.float32)
    for y in range(lit.shape[0]):
        xs = np.where(lit[y])[0]
        if len(xs) > 200:
            mask[y, xs[0]:xs[-1] + 1] = 1
    soft = blur(mask, 4)
    return np.clip((soft - 0.62) * 4 + 0.5, 0, 1)  # 약 1px 안쪽으로


def art_alpha(rgb):
    """글자·곡선 = 1, 남색 배경 = 0."""
    a = np.clip((rgb.max(2) - 60) / 130, 0, 1)
    keep = np.zeros_like(a)
    x0, y0, x1, y1 = ART
    keep[y0:y1, x0:x1] = 1
    return a * keep


def make_any(rgb, mask):
    rgba = np.dstack([rgb, mask * 255]).round().astype(np.uint8)
    im = Image.fromarray(rgba).crop(BOX)
    side = max(im.size)
    sq = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    sq.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    return sq


def make_background(rgb, mask, alpha):
    """그림을 걷어 내고 주변 색으로 메운 남색 배경 (테두리 빛은 제외)."""
    weight = (blur(mask, 30) > 0.97) * (blur(alpha, 10) < 0.01) * 1.0
    den = blur(weight, 60)
    out = np.dstack([blur(rgb[..., c] * weight, 60) / np.maximum(den, 1e-4) for c in range(3)])
    inner = Image.fromarray(np.clip(out, 0, 255).round().astype(np.uint8))
    return inner.crop((150, 150, 1104, 1104))


def make_full_bleed(rgb, alpha, bg, scale, size=1024):
    """전면 배경 위에 그림을 scale(한 변 대비 원본 배율)로 가운데에 놓는다."""
    canvas = np.asarray(bg.resize((size, size), Image.LANCZOS)).astype(np.float32)
    n = rgb.shape[0]
    k = size * scale / n
    # 출력 (x, y) → 원본 좌표
    inv = (1 / k, 0, ART_CENTER[0] - size / 2 / k, 0, 1 / k, ART_CENTER[1] - size / 2 / k)

    def warp(ch):
        im = Image.fromarray(ch.astype(np.float32))
        return np.asarray(im.transform((size, size), Image.AFFINE, inv, Image.BICUBIC))

    a = np.clip(warp(alpha), 0, 1)[..., None]
    art = np.dstack([warp(rgb[..., c]) for c in range(3)])
    out = canvas * (1 - a) + art * a
    return Image.fromarray(np.clip(out, 0, 255).round().astype(np.uint8))


def main(out_dir):
    rgb = np.asarray(Image.open(SRC).convert('RGB')).astype(np.float32)
    mask, alpha = shape_mask(rgb), art_alpha(rgb)
    bg = make_background(rgb, mask, alpha)

    ys, xs = np.where(alpha > 0.5)
    reach = np.hypot(xs - ART_CENTER[0], ys - ART_CENTER[1]).max() / rgb.shape[0]
    safe_scale = SAFE_RADIUS / reach * 0.99
    print(f'maskable 배율 {safe_scale:.3f}')

    def save(im, name, size):
        im.resize((size, size), Image.LANCZOS).save(os.path.join(out_dir, name), optimize=True)

    rounded = make_any(rgb, mask)
    save(rounded, 'etor-192.png', 192)
    save(rounded, 'etor-512.png', 512)
    save(make_full_bleed(rgb, alpha, bg, safe_scale), 'etor-maskable-512.png', 512)
    save(make_full_bleed(rgb, alpha, bg, 1.0), 'etor-apple-180.png', 180)


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'icons')
