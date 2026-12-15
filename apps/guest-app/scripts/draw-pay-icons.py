"""
Draws the order page's payment icons (cash, card, new card) in the hand-printed look of the
opening screen's fire (assets/fire-*.webp): flat orange and gold ink with a dry-brush grain and
ragged, hand-cut edges. Writes assets/pay-*.png at 3x (56x40 pt each).

Run from apps/guest-app: python3 scripts/draw-pay-icons.py  (needs Pillow and numpy)
Seeded, so the same drawings come out every time.
"""
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ORANGE = np.array([243, 89, 14])
DEEP = np.array([206, 63, 4])
GOLD = np.array([253, 174, 32])
W, H = 168, 120  # 3x of 56x40 pt
S = 4  # drawn at 4x that, then shrunk
rng = np.random.default_rng(7)


def smooth_noise(n, scale, amp, harmonics=5):
    """1-D wobble along an outline: a few random sine waves."""
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    out = np.zeros(n)
    for k in range(1, harmonics + 1):
        out += rng.normal(0, amp / k) * np.sin(k * scale * t + rng.uniform(0, 2 * math.pi))
    return out + rng.normal(0, amp * 0.15, n)


def rough_rect(x0, y0, x1, y1, r, amp):
    """A rounded rectangle traced by hand: its outline wobbles a little all the way round."""
    pts = []
    corners = [(x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)]
    for cx, cy, a0 in corners:
        for a in np.linspace(a0, a0 + 90, 12):
            pts.append((cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))))
        # straight run to the next corner
    dense = []
    for i in range(len(pts)):
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % len(pts)]
        steps = max(2, int(math.hypot(bx - ax, by - ay) / 6))
        for k in range(steps):
            dense.append((ax + (bx - ax) * k / steps, ay + (by - ay) * k / steps))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    wob = smooth_noise(len(dense), 3, amp)
    out = []
    for (x, y), w in zip(dense, wob):
        d = math.hypot(x - cx, y - cy) or 1
        out.append((x + (x - cx) / d * w, y + (y - cy) / d * w))
    return out


def rough_ellipse(cx, cy, rx, ry, amp, n=120):
    wob = smooth_noise(n, 1, amp, harmonics=3)
    return [(cx + (rx + w) * math.cos(t), cy + (ry + w) * math.sin(t)) for t, w in zip(np.linspace(0, 2 * math.pi, n, endpoint=False), wob)]


def mask(draw_fn):
    m = Image.new("L", (W * S, H * S), 0)
    draw_fn(ImageDraw.Draw(m))
    return np.asarray(m, dtype=np.float32) / 255


def grain(shape):
    """Dry-brush texture: soft streaks running mostly one way, plus speckle where the ink skipped."""
    h, w = shape
    streak = rng.normal(0, 1, (h // 8 + 1, w // 40 + 1))
    streak = np.asarray(Image.fromarray(((streak - streak.min()) / (np.ptp(streak) or 1) * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC), dtype=np.float32) / 255
    speck = rng.random((h, w))
    return streak, speck


def ink(canvas, alpha, m, color, edge=0.55):
    """Lays one colour of ink through mask m, with ragged edges and grain."""
    h, w = m.shape
    blur = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(S * 1.2)), dtype=np.float32) / 255
    edge_noise = rng.random((h, w)) * 0.5 + 0.25
    cut = (blur > edge_noise * edge + (1 - edge) * 0.5).astype(np.float32) * np.clip(m * 3, 0, 1)
    # A few hairline bristle gaps where the brush ran dry.
    streak, speck = grain((h, w))
    skip = (speck > 0.985).astype(np.float32)
    cover = np.clip(cut - skip * 0.85, 0, 1)
    shade = (0.9 + 0.2 * streak)[..., None]
    rgb = np.clip(color[None, None, :] * shade, 0, 255)
    # Darker ink pools at the edges, like the fire's outlines.
    rim = np.clip((cut - (blur > 0.85).astype(np.float32)), 0, 1)[..., None]
    rgb = rgb * (1 - rim * 0.35) + DEEP[None, None, :] * rim * 0.35
    a = cover[..., None]
    canvas[:] = canvas * (1 - a) + rgb * a
    alpha[:] = np.maximum(alpha, cover)


def save(name, layers):
    canvas = np.zeros((H * S, W * S, 3), dtype=np.float32)
    alpha = np.zeros((H * S, W * S), dtype=np.float32)
    for m, color in layers:
        ink(canvas, alpha, m, color)
    img = Image.fromarray(np.dstack([canvas, alpha * 255]).astype(np.uint8), "RGBA").resize((W, H), Image.LANCZOS)
    img.save(f"assets/pay-{name}.png", optimize=True)


def card_layers(plus=False):
    body = mask(lambda d: d.polygon(rough_rect(14 * S, 14 * S, 154 * S, 106 * S, 12 * S, 1.3 * S), fill=255))
    stripe = mask(lambda d: d.polygon(rough_rect(14 * S, 32 * S, 154 * S, 48 * S, 2 * S, 0.8 * S), fill=255))
    chip = mask(lambda d: d.polygon(rough_rect(30 * S, 60 * S, 58 * S, 82 * S, 4 * S, 1.2 * S), fill=255))
    dashes = mask(lambda d: [d.line([(x * S, 94 * S), ((x + 14) * S, 93.4 * S)], fill=255, width=5 * S) for x in (30, 52, 74)])
    layers = [(body, ORANGE), (stripe, GOLD), (chip, GOLD), (dashes, GOLD)]
    if plus:
        dot = mask(lambda d: d.polygon(rough_ellipse(130 * S, 82 * S, 22 * S, 22 * S, 1.6 * S), fill=255))
        cross = mask(lambda d: (d.line([(130 * S, 70 * S), (130 * S, 94 * S)], fill=255, width=7 * S), d.line([(118 * S, 82 * S), (142 * S, 82 * S)], fill=255, width=7 * S)))
        layers += [(dot, GOLD), (cross, ORANGE)]
    return layers


def cash_layers():
    back = mask(lambda d: d.polygon(rough_rect(22 * S, 10 * S, 160 * S, 84 * S, 6 * S, 1.2 * S), fill=255))
    note = mask(lambda d: d.polygon(rough_rect(8 * S, 26 * S, 146 * S, 100 * S, 6 * S, 1.3 * S), fill=255))
    oval = mask(lambda d: d.polygon(rough_ellipse(77 * S, 63 * S, 22 * S, 22 * S, 1.4 * S), fill=255))
    ends = mask(lambda d: (d.polygon(rough_ellipse(28 * S, 63 * S, 6 * S, 6 * S, 0.8 * S), fill=255), d.polygon(rough_ellipse(126 * S, 63 * S, 6 * S, 6 * S, 0.8 * S), fill=255)))
    coin = mask(lambda d: d.polygon(rough_ellipse(140 * S, 96 * S, 20 * S, 20 * S, 1.4 * S), fill=255))
    coin_ring = mask(lambda d: d.polygon(rough_ellipse(140 * S, 96 * S, 12 * S, 12 * S, 1 * S), fill=255))
    return [(back, GOLD), (note, ORANGE), (oval, GOLD), (ends, GOLD), (coin, GOLD), (coin_ring, ORANGE)]


save("cash", cash_layers())
save("card", card_layers())
save("new-card", card_layers(plus=True))
print("wrote assets/pay-cash.png, pay-card.png, pay-new-card.png")
