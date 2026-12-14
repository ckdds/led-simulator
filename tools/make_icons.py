"""반한시 특성 PWA 아이콘 생성 스크립트.

사용법: python make_icons.py <출력 폴더>   (예: "C:/vs_project/led simulator/icons")
생성: icon-192.png, icon-512.png (purpose any, 둥근 사각형),
      icon-maskable-512.png (전면 배경, 그림은 가운데 안전 영역 안),
      apple-touch-icon.png (180, 전면 배경, 투명 없음)
그림: 시안 배경색(#1b1f24) 위에 로그-로그 축과 Cold 곡선(파랑) + 현재 위치 점(흰색).
곡선은 thermal.html의 coldTime(τ=292.4922, k=1.1)을 그대로 써서 실제 모양과 같다.
"""
import math
import os
import sys

from PIL import Image, ImageDraw

BG = (27, 31, 36, 255)        # --bg #1b1f24
AXIS = (107, 116, 128, 255)   # --axis #6b7480
HATCH = (69, 76, 86, 255)     # --border-strong #454c56
COLD = (77, 163, 255, 255)    # --cold #4da3ff
WHITE = (232, 236, 241, 255)  # --text #e8ecf1
SS = 4                        # 안티앨리어싱용 확대 배율

TAU, K = 292.4922, 1.1


def cold_time(r):
    i2 = r * r
    p2 = K * K
    if i2 <= p2:
        return math.inf
    return TAU * math.log(i2 / (i2 - p2))


def thick_polyline(draw, pts, width, color):
    r = width / 2
    for a, b in zip(pts, pts[1:]):
        draw.line([a, b], fill=color, width=int(width))
    for x, y in pts:
        draw.ellipse([x - r, y - r, x + r, y + r], fill=color)


def draw_art(draw, size, box):
    """box = (left, top, right, bottom) 비율(0~1). 이 안에 축과 곡선을 그린다."""
    s = size
    l, t, r, b = (v * s for v in box)
    w, h = r - l, b - t
    stroke = s * 0.045

    def x_px(ratio):  # X: 1~10배 로그
        return l + math.log10(ratio) * w

    def y_px(sec):    # Y: 1~1000초 로그 (아이콘에서는 위아래 범위를 좁혀 곡선을 크게)
        sec = min(1000.0, max(1.0, sec))
        return b - (math.log10(sec) / 3.0) * h

    # 동작 안 함 구간(1.0~1.1배) 빗금 느낌의 세로 띠
    hx = x_px(1.1)
    draw.rectangle([l, t, hx, b], fill=HATCH)

    # 축 (왼쪽, 아래)
    ax = s * 0.022
    draw.line([(l, t), (l, b)], fill=AXIS, width=int(ax))
    draw.line([(l, b), (r, b)], fill=AXIS, width=int(ax))

    # Cold 곡선
    pts = []
    n = 300
    for i in range(n + 1):
        ratio = 1.1 * (10 / 1.1) ** (i / n)
        t_sec = cold_time(ratio * 1.0000001)
        if math.isfinite(t_sec):
            pts.append((x_px(ratio), y_px(t_sec)))
    thick_polyline(draw, pts, stroke, COLD)

    # 현재 위치 점 (부하율 2배)
    cx, cy = x_px(2.0), y_px(cold_time(2.0))
    rr = s * 0.055
    draw.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=WHITE)
    rr2 = rr * 0.55
    draw.ellipse([cx - rr2, cy - rr2, cx + rr2, cy + rr2], fill=COLD)


def render(size, kind):
    big = size * SS
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if kind == 'any':
        # 둥근 사각형 배경 (투명 모서리)
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.22), fill=BG)
        box = (0.2, 0.2, 0.8, 0.78)
    else:
        # maskable / apple: 전면 배경. 그림은 지름 80% 안전 원 안 (정사각 0.217~0.783)
        d.rectangle([0, 0, big, big], fill=BG)
        box = (0.25, 0.25, 0.75, 0.73)
    draw_art(d, big, box)
    out = img.resize((size, size), Image.LANCZOS)
    if kind != 'any':
        out = out.convert('RGB')  # 투명 없음
    return out


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else 'icons'
    os.makedirs(out_dir, exist_ok=True)
    render(192, 'any').save(os.path.join(out_dir, 'icon-192.png'), optimize=True)
    render(512, 'any').save(os.path.join(out_dir, 'icon-512.png'), optimize=True)
    render(512, 'maskable').save(os.path.join(out_dir, 'icon-maskable-512.png'), optimize=True)
    render(180, 'apple').save(os.path.join(out_dir, 'apple-touch-icon.png'), optimize=True)
    for name in sorted(os.listdir(out_dir)):
        p = os.path.join(out_dir, name)
        with Image.open(p) as im:
            print(name, im.size, im.mode, os.path.getsize(p), 'bytes')


if __name__ == '__main__':
    main()
