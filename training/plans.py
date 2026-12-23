"""Draws random floor plans together with the right answer (0 nothing, 1 wall, 2 door, 3 window).
Everything is generated, so the network trained on it carries no one else's licence."""
import glob, random, numpy as np, cv2
from PIL import Image, ImageDraw, ImageFont
R = random.Random()
U = R.uniform
P = lambda p: R.random() < p
FONTS = [f for f in glob.glob('/usr/share/fonts/**/*.ttf', recursive=True) if not any(k in f.lower() for k in ('emoji', 'symbol', 'math'))]
WORDS = 'BEDROOM KITCHEN LIVING BATH WC HALL STORE DINING LOBBY OFFICE BALCONY TERRACE GARAGE ENTRY STUDY CLOSET UTILITY MH OH K KH ET VH S TK KK Zimmer Küche Bad Flur Cuisine Chambre Salon Cocina Dormitorio Lift DN UP Toilet'.split()

class Plan:
    def __init__(s, ppm, w, h, pad):
        s.k = ppm; s.pad = pad
        s.W, s.H = int((w + 2 * pad) * ppm), int((h + 2 * pad) * ppm)
        s.im = np.full((s.H, s.W), 255, np.uint8)
        s.lw = max(1, int(round(U(.9, 2.6)))); s.ink = R.choice([0, 0, 0, 20, 60, 90])
    def p(s, x, y): return int(round((x + s.pad) * s.k)), int(round((y + s.pad) * s.k))
    def line(s, a, b, c=None, w=None): cv2.line(s.im, s.p(*a), s.p(*b), s.ink if c is None else c, w or s.lw, cv2.LINE_AA)
    def poly(s, pts, c=None, w=None, closed=True, fill=None):
        q = np.array([s.p(*t) for t in pts], np.int32)
        if fill is not None: cv2.fillPoly(s.im, [q], fill, cv2.LINE_AA)
        if w != 0: cv2.polylines(s.im, [q], closed, s.ink if c is None else c, w or s.lw, cv2.LINE_AA)
    def rect(s, x, y, a, b, **k): s.poly([(x, y), (x + a, y), (x + a, y + b), (x, y + b)], **k)
    def arc(s, x, y, r, a0, a1, c=None, w=None, ry=None): cv2.ellipse(s.im, s.p(x, y), (max(1, int(r * s.k)), max(1, int((ry or r) * s.k))), 0, a0, a1, s.ink if c is None else c, w or s.lw, cv2.LINE_AA)
    def dash(s, a, b, on=.15, off=.08, c=None, w=None):
        L = np.hypot(b[0] - a[0], b[1] - a[1]); t = 0
        while t < L:
            e = min(L, t + on); f = lambda q: (a[0] + (b[0] - a[0]) * q / L, a[1] + (b[1] - a[1]) * q / L)
            s.line(f(t), f(e), c, w); t = e + off
    def text(s, x, y, t, h, ang=0, c=None):
        px = max(5, int(h * s.k)); f = ImageFont.truetype(R.choice(FONTS), px)
        b = f.getbbox(t); im = Image.new('L', (b[2] + 4, b[3] + 4), 0); ImageDraw.Draw(im).text((2, 2), t, 255, font=f)
        m = np.array(im.rotate(ang, expand=True)); X, Y = s.p(x, y); X -= m.shape[1] // 2; Y -= m.shape[0] // 2
        x0, y0, x1, y1 = max(0, X), max(0, Y), min(s.W, X + m.shape[1]), min(s.H, Y + m.shape[0])
        if x1 > x0 and y1 > y0:
            m = m[y0 - Y:y1 - Y, x0 - X:x1 - X] / 255.; s.im[y0:y1, x0:x1] = (s.im[y0:y1, x0:x1] * (1 - m) + (s.ink if c is None else c) * m).astype(np.uint8)

def split(r, out, walls, ti, least):
    x, y, w, h = r
    if (w < 2 * least and h < 2 * least) or (w * h < 28 and P(.18)): out.append(r); return
    if (w > h and w >= 2 * least) or h < 2 * least:
        c = U(least, w - least); walls.append([x + c, y, x + c, y + h, ti()]); split((x, y, c, h), out, walls, ti, least); split((x + c, y, w - c, h), out, walls, ti, least)
    else:
        c = U(least, h - least); walls.append([x, y + c, x + w, y + c, ti()]); split((x, y, w, c), out, walls, ti, least); split((x, y + c, w, h - c), out, walls, ti, least)

def hatch(shape, k):
    m = np.full(shape, 255, np.uint8); H, W = shape; kind = R.choice(['diag', 'diag', 'cross', 'zig', 'dots', 'brick', 'long']); g = max(3, int(U(.05, .16) * k)); c = R.choice([0, 0, 60, 120]); s = R.choice([1, -1])
    if kind in ('diag', 'cross'):
        for i in range(-H, W + H, g):
            cv2.line(m, (i, 0), (i + s * H, H), c, 1, cv2.LINE_AA)
            if kind == 'cross': cv2.line(m, (i, 0), (i - s * H, H), c, 1, cv2.LINE_AA)
    elif kind == 'zig':
        for y in range(0, H, g * 2): cv2.polylines(m, [np.array([(x, y + (g if (x // g) % 2 else 0)) for x in range(0, W + g, g)], np.int32)], False, c, 1, cv2.LINE_AA)
        if P(.5): m = np.minimum(m, m.T[:H, :W] if H <= W and W <= H else m)
    elif kind == 'dots':
        n = int(H * W / g / g * U(.5, 1.5)); ys, xs = np.random.randint(0, H, n), np.random.randint(0, W, n); m[ys, xs] = c
        for i in range(n // 8): cv2.circle(m, (int(xs[i]), int(ys[i])), max(1, g // 4), c, 1, cv2.LINE_AA)
    elif kind == 'brick':
        for y in range(0, H, g): cv2.line(m, (0, y), (W, y), c, 1)
        for x in range(0, W, g * 2): cv2.line(m, (x, 0), (x, H), c, 1)
    else:
        for i in range(0, H, g): cv2.line(m, (0, i), (W, i), c, 1)
    return m

def furniture(d, r, lines):
    """symbols that must not be taken for walls"""
    x, y, w, h = r; c = R.choice([None, None, None, 100, 150])
    def spot(a, b):
        if a > w - .3 or b > h - .3: return None
        q = R.choice('nsewm'); return (x + (.12 if q == 'w' else w - a - .12 if q == 'e' else U(.12, w - a - .12)), y + (.12 if q == 'n' else h - b - .12 if q == 's' else U(.12, h - b - .12)))
    kind = R.choice(['bed', 'sofa', 'table', 'wc', 'sink', 'counter', 'counter', 'closet', 'closet', 'stairs', 'stairs', 'spiral', 'bath', 'plant', 'car', 'box', 'tiles', 'dashbox', 'chair', 'rug'])
    if kind == 'counter':
        t = U(.4, .65); L = U(1, max(1.1, max(w, h) - .4)); a, b = (L, t) if P(.5) else (t, L); s = spot(a, b)
        if s:
            d.rect(*s, a, b, c=c); n = int(max(a, b) / U(.4, .65))
            for i in range(1, n + 1):
                q = i / (n + 1); d.line((s[0] + a * q, s[1]) if a > b else (s[0], s[1] + b * q), (s[0] + a * q, s[1] + b) if a > b else (s[0] + a, s[1] + b * q), c)
            if P(.5): d.dash((s[0], s[1] + b / 2), (s[0] + a, s[1] + b / 2), c=c) if a > b else d.dash((s[0] + a / 2, s[1]), (s[0] + a / 2, s[1] + b), c=c)
            if P(.6):
                q = s[0] + t / 2, s[1] + t / 2
                for i in (-1, 1):
                    for j in (-1, 1): d.arc(q[0] + i * t / 4, q[1] + j * t / 4, t / 7, 0, 360, c)
        return
    if kind == 'closet':
        t = U(.35, .7); L = U(.6, 2.6); a, b = (L, t) if P(.5) else (t, L); s = spot(a, b)
        if s:
            d.rect(*s, a, b, c=c); v = R.randrange(4)
            if v == 0: d.line(s, (s[0] + a, s[1] + b), c)
            if v == 1: d.line(s, (s[0] + a, s[1] + b), c); d.line((s[0] + a, s[1]), (s[0], s[1] + b), c)
            if v == 2:
                n = int(max(a, b) / U(.05, .15))
                for i in range(1, n): q = i / n; d.line((s[0] + a * q, s[1]) if a > b else (s[0], s[1] + b * q), (s[0] + a * q, s[1] + b) if a > b else (s[0] + a, s[1] + b * q), c)
        return
    if kind == 'stairs':
        a, b = U(.8, 1.3), U(1.8, 4)
        if P(.5): a, b = b, a
        s = spot(a, b)
        if s:
            g = U(.22, .32); n = int(max(a, b) / g)
            if P(.8): d.rect(*s, a, b, c=c)
            for i in range(n + 1): q = min(1, i * g / max(a, b)); d.line((s[0] + a * q, s[1]) if a > b else (s[0], s[1] + b * q), (s[0] + a * q, s[1] + b) if a > b else (s[0] + a, s[1] + b * q), c)
            if P(.6): d.line((s[0] + a / 2, s[1] + .1) if b > a else (s[0] + .1, s[1] + b / 2), (s[0] + a / 2, s[1] + b - .1) if b > a else (s[0] + a - .1, s[1] + b / 2), c)
        return
    if kind == 'spiral':
        r_ = U(.6, 1.1); s = spot(2 * r_, 2 * r_)
        if s:
            q = s[0] + r_, s[1] + r_; d.arc(*q, r_, 0, 360, c); d.arc(*q, r_ * .15, 0, 360, c)
            for i in range(R.randint(10, 18)): a = i * .4; d.line((q[0] + .15 * r_ * np.cos(a), q[1] + .15 * r_ * np.sin(a)), (q[0] + r_ * np.cos(a), q[1] + r_ * np.sin(a)), c)
        return
    if kind == 'tiles':
        g = U(.2, .6); cc = R.choice([None, 150, 200])
        if P(.5) and w * h < 14:
            for i in np.arange(x, x + w, g): d.line((i, y), (i, y + h), cc, 1)
            if P(.7):
                for i in np.arange(y, y + h, g): d.line((x, i), (x + w, i), cc, 1)
        return
    if kind == 'plant':
        s = spot(.7, .7)
        if s:
            for i in range(9): a = U(0, 6.3); d.line((s[0] + .35, s[1] + .35), (s[0] + .35 + .33 * np.cos(a), s[1] + .35 + .33 * np.sin(a)), c)
        return
    a, b = {'bed': (U(.9, 1.8), 2), 'sofa': (U(1.4, 2.6), U(.7, .95)), 'table': (U(.7, 2), U(.6, 1)), 'wc': (.4, .65), 'sink': (.55, .45), 'bath': (1.6, .7), 'car': (1.8, 4.4), 'box': (U(.3, 1.2), U(.3, 1.2)), 'dashbox': (U(.5, 2.5), U(.5, 2.5)), 'chair': (.5, .5), 'rug': (U(1, 2.4), U(1, 2.4))}[kind]
    if P(.5): a, b = b, a
    s = spot(a, b)
    if not s: return
    sx, sy = s
    if kind == 'dashbox':
        for q in (((sx, sy), (sx + a, sy)), ((sx + a, sy), (sx + a, sy + b)), ((sx + a, sy + b), (sx, sy + b)), ((sx, sy + b), (sx, sy))): d.dash(*q, c=c)
        if P(.4): d.dash((sx, sy), (sx + a, sy + b), c=c)
        return
    if kind in ('wc', 'sink') : d.arc(sx + a / 2, sy + b / 2, a / 2, 0, 360, c, ry=b / 2); d.rect(sx, sy, a, b * U(.2, .4), c=c) if P(.6) else None; return
    d.rect(sx, sy, a, b, c=c, fill=R.choice([None, None, None, 225, 200]))
    if kind in ('bed', 'sofa', 'bath', 'car', 'rug'): e = U(.05, .18); d.rect(sx + e, sy + e, a - 2 * e, b - 2 * e, c=c)
    if kind == 'bed': d.line((sx, sy + b * .3), (sx + a, sy + b * .3), c); d.line((sx, sy + b * .3), (sx + a * .6, sy + b * .6), c)
    if kind == 'sofa':
        for i in (1, 2): d.line((sx + a * i / 3, sy), (sx + a * i / 3, sy + b), c)
    if kind == 'car': d.rect(sx + .25, sy + b * .3, a - .5, b * .4, c=c); d.arc(sx + a / 2, sy + b * .2, a * .4, 180, 360, c)
    if kind == 'table':
        for i in range(R.randint(0, 3)):
            for q in (-.38, b + .05): d.rect(sx + .1 + i * .6, sy + q, .38, .33, c=c)

def make():
    ppm = float(np.exp(U(np.log(17), np.log(85)))); ss = 2 if ppm < 50 else 1; k = ppm * ss
    big = U(5, 15) if ppm < 40 else U(4, 10); w, h = big, big * U(.5, 1.3); pad = U(.3, 3.4)
    d = Plan(k, w, h, pad); d.lw = max(1, int(round(d.lw * ss * (.6 if ppm < 28 else 1))))
    te, ti0 = U(.12, .5), U(.06, .2); ti = lambda: ti0 if P(.8) else min(te, ti0 * U(1, 2))
    rooms, inner = [], []; least = U(1.2, 2.4); parts = [(0, 0, w, h)]; outer = []
    if P(.45): # L-shapes and steps
        a, b = w * U(.3, .7), h * U(.3, .7); parts = [(0, 0, w, b), (0, b, a, h - b)] if P(.5) else [(0, 0, a, h), (a, h - b, w - a, b)]
    occ = lambda x, y: any(q[0] < x < q[0] + q[2] and q[1] < y < q[1] + q[3] for q in parts)
    for q in parts:
        split(q, rooms, inner, ti, least); x, y, a, b = q
        for (x0, y0, x1, y1, nx, ny) in ((x, y, x + a, y, 0, -1), (x, y + b, x + a, y + b, 0, 1), (x, y, x, y + b, -1, 0), (x + a, y, x + a, y + b, 1, 0)):
            # a side may be partly inside the other part
            cuts = sorted({0., 1.} | {((c - x0) / (x1 - x0) if ny else (c - y0) / (y1 - y0)) for r in parts for c in ((r[0], r[0] + r[2]) if ny else (r[1], r[1] + r[3])) if 0 < ((c - x0) / (x1 - x0) if ny else (c - y0) / (y1 - y0)) < 1})
            for s, e in zip(cuts, cuts[1:]):
                A = (x0 + (x1 - x0) * s, y0 + (y1 - y0) * s); B = (x0 + (x1 - x0) * e, y0 + (y1 - y0) * e); m = ((A[0] + B[0]) / 2 + nx * .01, (A[1] + B[1]) / 2 + ny * .01)
                (inner if occ(*m) else outer).append([*A, *B, ti() if occ(*m) else te])
    if P(.12): outer = [o for o in outer if P(.85)]
    wall = np.zeros((d.H, d.W), np.uint8); ext = wall.copy(); lab = wall.copy(); ops = []
    def box(m, a, b, t, v, grow=0.):
        L = np.hypot(b[0] - a[0], b[1] - a[1]) or 1; ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L; g, q = t / 2, grow
        c = [d.p(a[0] - ux * q - uy * g, a[1] - uy * q + ux * g), d.p(b[0] + ux * q - uy * g, b[1] + uy * q + ux * g), d.p(b[0] + ux * q + uy * g, b[1] + uy * q - ux * g), d.p(a[0] - ux * q + uy * g, a[1] - uy * q - ux * g)]
        cv2.fillPoly(m, [np.array(c, np.int32)], v)
    for q in inner: box(wall, q[:2], q[2:4], q[4], 255, ti0 / 2)
    for q in outer: box(wall, q[:2], q[2:4], q[4], 255, te / 2); box(ext, q[:2], q[2:4], q[4], 255, te / 2)
    for _ in range(R.choice([0, 0, 1, 3])): # columns and stubs
        q = R.choice(rooms); c = U(.2, .5); X, Y = q[0] + U(0, q[2]), q[1] + U(0, q[3]); box(wall, (X, Y), (X + c, Y), c, 255)
    full = wall.copy()
    for kind, L in (('i', inner), ('o', outer)):
        for q in L:
            a, b, t = np.array(q[:2]), np.array(q[2:4]), q[4]; n = np.hypot(*(b - a)); u = (b - a) / (n or 1); pos = U(.15, .8)
            while n > 1.2:
                door = P(.75) if kind == 'i' else P(.2); o = U(.6, 1.1) if door else U(.5, 2.4)
                if door and P(.12): o = U(1.2, 2)
                if pos + o > n - .15: break
                A, B = a + u * pos, a + u * (pos + o); ops.append((door, A, B, t, u)); pos += o + U(.4, 3.5 if kind == 'o' else 6)
                if door and kind == 'i' and P(.75): break
    for door, A, B, t, u in ops: box(wall, A, B, t + .06, 0); box(ext, A, B, t + .06, 0)
    lab[wall > 0] = 1
    for door, A, B, t, u in ops:
        m = np.zeros_like(lab); box(m, A, B, t, 1); lab[(m > 0) & (full > 0)] = 2 if door else 3
    thin0 = max(1, d.lw - 1)
    # everything that is not wall goes first, walls cover it
    for r in rooms:
        for _ in range(R.choice([0, 1, 2, 3, 4])): furniture(d, r, None)
    if P(.35): # terrace, deck or neighbour outside
        X, Y = R.choice([(-pad, U(0, h)), (w + te, U(0, h)), (U(0, w), -pad), (U(0, w), h + te)]); furniture(d, (X, Y, max(1, pad), max(1, pad)), None); d.rect(X, Y, U(.8, 3), U(.8, 3), c=R.choice([None, 130]))
    if P(.4): # roof edge: one or two dashed or thin lines around the building
        o = te + U(.25, 1.1); g = U(.05, .25); c = R.choice([None, None, 120]); q = d.dash if P(.75) else (lambda a, b, on, off, c, w: d.line(a, b, c, w)); on, off = U(.1, .6), U(.05, .15)
        for e in ([o] if P(.6) else [o, o + g]):
            for a, b in (((-e, -e), (w + e, -e)), ((w + e, -e), (w + e, h + e)), ((w + e, h + e), (-e, h + e)), ((-e, h + e), (-e, -e))):
                if P(.8): q(a, b, on, off, c, thin0)
    for _ in range(R.choice([0, 0, 1, 1, 2])): # boarded or tiled terrace, porch, steps against an outer wall
        W_, D_ = U(1.2, 5), U(.8, max(.9, min(3, pad + .5))); sd = R.randrange(4); at = U(0, max(.1, (w if sd < 2 else h) - W_)); g = U(.08, .45); c = R.choice([None, None, 130]); D0 = te / 2
        X, Y, a, b = [(at, -D0 - D_, W_, D_), (at, h + D0, W_, D_), (-D0 - D_, at, D_, W_), (w + D0, at, D_, W_)][sd]
        d.rect(X, Y, a, b, c=c, w=thin0); m = R.randrange(4)
        if m in (0, 2):
            for q in np.arange(X, X + a, g): d.line((q, Y), (q, Y + b), c, thin0)
        if m in (1, 2):
            for q in np.arange(Y, Y + b, g): d.line((X, q), (X + a, q), c, thin0)
        if P(.3): d.rect(X - .06, Y - .06, a + .12, b + .12, c=c, w=thin0)
    # wall drawing style
    def style(m, st):
        if st == 'none' or not m.any(): return
        if st in ('solid', 'grey'): d.im[m > 0] = d.ink if st == 'solid' else int(U(70, 205))
        else:
            d.im[m > 0] = 255
            if 'hatch' in st: hh = hatch(m.shape, k); d.im[m > 0] = hh[m > 0]
        if st != 'solid' or P(.3):
            cs, _ = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE); cv2.drawContours(d.im, cs, -1, d.ink, d.lw, cv2.LINE_AA)
            if st == 'layer':
                e = max(1, int(U(.03, .3) * te * k)); mm = cv2.erode(m, np.ones((2 * e + 1,) * 2, np.uint8)); cs, _ = cv2.findContours(mm, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE); cv2.drawContours(d.im, cs, -1, d.ink, 1, cv2.LINE_AA)
                if P(.5) and mm.any(): hh = hatch(m.shape, k); d.im[mm > 0] = np.minimum(d.im, hh)[mm > 0]
    def bands(m):
        # outer wall built up in layers seen from outside: brick, air, insulation, board
        house = np.zeros_like(m)
        for q in parts: a, b = d.p(q[0] - te / 2, q[1] - te / 2), d.p(q[0] + q[2] + te / 2, q[1] + q[3] + te / 2); cv2.rectangle(house, a, b, 255, -1)
        ds_ = cv2.distanceTransform(cv2.copyMakeBorder(house, 1, 1, 1, 1, cv2.BORDER_CONSTANT), cv2.DIST_L2, 3)[1:-1, 1:-1]; T = max(4., te * k); cuts = np.sort([U(.1, .9) for _ in range(R.randint(1, 3))]) * T; lo = 0; d.im[m > 0] = 255; edge = R.choice([None, None, 100, 150])
        for hi in [*cuts, T * 3]:
            z = (m > 0) & (ds_ >= lo) & (ds_ < hi); f = R.choice(['none', 'none', 'hatch', 'hatch', 'hatch', 'grey', 'dash'])
            if f == 'hatch': d.im[z] = hatch(m.shape, k)[z]
            if f == 'grey': d.im[z] = int(U(60, 220))
            if f == 'dash':
                g = max(4, int(U(.1, .5) * k)); yy, xx = np.nonzero(z); on = ((xx + yy) // g) % 2 == 0; d.im[yy[on], xx[on]] = R.choice([0, 90, 150])
            if lo and P(.85): zz = z & (ds_ < lo + max(1, thin0)); d.im[zz] = d.ink if edge is None else edge
            lo = hi
        if P(.85): cs, _ = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE); cv2.drawContours(d.im, cs, -1, d.ink if edge is None else edge, d.lw, cv2.LINE_AA)
    A = R.choice(['solid', 'solid', 'double', 'double', 'hatch', 'hatch', 'grey', 'layer', 'layer']); B = A if P(.5) else R.choice(['solid', 'double', 'double', 'hatch', 'grey'])
    e1 = cv2.bitwise_and(wall, cv2.dilate(ext, np.ones((3, 3), np.uint8)))
    if P(.3): style(cv2.bitwise_and(wall, cv2.bitwise_not(e1)), R.choice(['solid', 'double', 'double', 'double', 'hatch', 'grey'])); bands(e1)
    elif A == B: style(wall, A)
    else: style(cv2.bitwise_and(wall, cv2.bitwise_not(e1)), B); style(e1, A)
    # openings
    thin = max(1, d.lw - 1); ds, ws = R.randrange(5), R.randrange(6); dc = R.choice([None, None, None, 110, 170]); jamb = P(.5); leaf = U(.02, .05)
    for door, A, B, t, u in ops:
        nrm = np.array([-u[1], u[0]]) * R.choice([1, -1]); o = np.hypot(*(B - A)); L = lambda p, q, c=dc, w=thin: d.line(tuple(p), tuple(q), c, w)
        if jamb or P(.1):
            for q in (A, B): L(q - nrm * t / 2, q + nrm * t / 2)
        if door:
            v = ds if P(.85) else R.randrange(5)
            if P(.4): L(A + nrm * t / 2, B + nrm * t / 2); 
            if P(.3): L(A - nrm * t / 2, B - nrm * t / 2)
            if v < 4:
                H = [(A, u, o)] if o < 1.25 else [(A, u, o / 2), (B, -u, o / 2)]
                if len(H) == 1 and P(.5): H = [(B, -u, o)]
                off = nrm * t / 2 * R.choice([1, 1, 0, -1]); op = R.choice([90, 90, 90, 90, 60, 45, 30])
                for c0, e, r in H:
                    c0 = c0 + off; a0 = np.degrees(np.arctan2(e[1], e[0])); sgn = np.sign(e[0] * nrm[1] - e[1] * nrm[0]) or 1; a1 = a0 + sgn * op; q = c0 + r * np.array([np.cos(np.radians(a1)), np.sin(np.radians(a1))])
                    if v != 3 or P(.7):
                        X, Y = d.p(*c0); cv2.ellipse(d.im, (X, Y), (int(r * k),) * 2, 0, min(a0, a1), max(a0, a1), d.ink if dc is None else dc, thin, cv2.LINE_AA)
                    L(c0, q, w=thin if v else d.lw * 2)
                    if v == 2: f = (e * leaf if op == 90 else e * 0); L(c0 + f, q + f); L(q, q + f)
            elif P(.7): m = (A + B) / 2; L(A + nrm * .03, m + nrm * .03 + u * .05); L(m - nrm * .03 - u * .05, B - nrm * .03) # sliding
        else:
            v = ws if P(.85) else R.randrange(6); s = {0: [0], 1: [-.5, .5], 2: [-.5, 0, .5], 3: [-.5, -.1, .1, .5], 4: [-.2, .2], 5: [-.5, -.25, .5]}[v]
            for q in s: L(A + nrm * t * q, B + nrm * t * q)
            if P(.35): g = U(.03, .12); L(A - nrm * (t / 2 + g) - u * .05, B - nrm * (t / 2 + g) + u * .05)
            if P(.25):
                for q in np.linspace(0, 1, R.randint(3, 5))[1:-1]: L(A + u * o * q - nrm * t * .3, A + u * o * q + nrm * t * .3)
            if P(.1): c0 = A + nrm * t / 2; L(c0, c0 + (u * .8 + nrm * .5) * o * .6)
    # writing on top
    fs = U(.14, .34)
    if P(.85):
        for r in rooms:
            if P(.8): d.text(r[0] + r[2] * U(.3, .7), r[1] + r[3] * U(.3, .7), R.choice(WORDS) + (f' {U(2, 40):.1f}' + R.choice([' m2', ' m²', '']) if P(.5) else ''), fs, R.choice([0, 0, 0, 90, 270, 180]))
        for _ in range(R.randint(0, 8)): d.text(U(-pad, w + pad), U(-pad, h + pad), R.choice([str(R.randint(100, 12000)), f'{R.randint(5, 30)}\'-{R.randint(0, 11)}"', R.choice(WORDS), f'{R.randint(6, 21)}M']), fs * (U(.5, 1.1) if P(.85) else U(1.2, 2.2)), R.choice([0, 90]))
    if P(.55): # dimension chains and grid lines
        for _ in range(R.randint(1, 5)):
            v = P(.5); o = R.choice([-U(.2, pad), (w if v else h) + U(.2, pad), U(0, w if v else h)]); cs = np.sort([U(0, h if v else w) for _ in range(R.randint(2, 5))]); f = (lambda q: (o, q)) if v else (lambda q: (q, o)); sty = R.randrange(3)
            d.line(f(cs[0] - .15), f(cs[-1] + .15), w=1)
            for c in cs:
                x, y = f(c); e = .08
                if sty == 0: d.line((x - e, y + e), (x + e, y - e), w=thin)
                if sty == 1: d.line((x - e, y - e), (x + e, y + e), w=1); d.line((x - .15 * v, y - .15 * (not v)), (x + .15 * v, y + .15 * (not v)), w=1)
                if sty == 2: d.arc(x, y, .05, 0, 360)
            for a, b in zip(cs, cs[1:]): x, y = f((a + b) / 2); d.text(x - .16 * v, y - .16 * (not v), str(int((b - a) * 1000)), fs * .7, 90 if v else 0)
    if P(.4): # rows of dimensions close together outside, with extension lines to the building
        for _ in range(R.randint(1, 2)):
            v = P(.5); far = P(.5); L = h if v else w; W_ = w if v else h; o = (W_ + te if far else -te); sg = 1 if far else -1; f = (lambda q, z: (z, q)) if v else (lambda q, z: (q, z)); base = U(.3, 1.2)
            for i in range(R.randint(1, 4)):
                z = o + sg * (base + i * U(.15, .45)); cs = np.sort([0, L] + [U(0, L) for _ in range(R.randint(0, 5))]); d.line(f(-.2, z), f(L + .2, z), w=1)
                for a in cs:
                    d.line(f(a, z - .12), f(a, z + .12), w=1); x, y = f(a, z); d.line((x - .07, y + .07), (x + .07, y - .07), w=thin)
                    if P(.3): d.line(f(a, o + sg * .15), f(a, z), w=1)
                for a, b in zip(cs, cs[1:]):
                    if b - a > .4: x, y = f((a + b) / 2, z - .14); d.text(x, y, str(int((b - a) * 1000)), U(.13, .25), 90 if v else 0)
    for _ in range(R.choice([0, 0, 1, 2])): # level marks, room and unit numbers
        x, y, r_ = U(0, w), U(0, h), U(.3, .9); d.arc(x, y, r_, 0, 360, w=thin); d.text(x, y, f'+{U(1, 99):.2f}', r_ * .45, R.choice([0, 180]))
    for door, A, B, t, u in ops: # sizes written beside doors and windows
        if P(.25): q = (A + B) / 2 + np.array([-u[1], u[0]]) * (t / 2 + U(.1, .5)) * R.choice([1, -1]); d.text(q[0], q[1], R.choice(['09', '08', 'D 9', '10x21', '15x16', '9', 'W1', 'D2', 'EI30', '900']), U(.1, .22), 90 if abs(u[1]) > .5 else 0)
    if P(.25):
        for _ in range(R.randint(1, 4)): v = P(.5); o = U(0, w if v else h); a, b = ((o, -pad), (o, h + pad)) if v else ((-pad, o), (w + pad, o)); d.dash(a, b, U(.2, .6), .1, w=1, c=R.choice([None, 140]))
    if P(.15): d.rect(-pad * .9, -pad * .9, w + pad * 1.8, h + pad * 1.8)
    im = d.im
    if P(.15): # highlighter or shading
        o = im.copy(); q = np.array([d.p(U(-1, w), U(-1, h)) for _ in range(R.randint(2, 6))], np.int32); cv2.polylines(o, [q], False, int(U(170, 230)), int(U(.1, .5) * k)); im = np.minimum(im, o)
    if P(.12):
        for _ in range(R.randint(1, 5)): q = np.cumsum(np.array([d.p(U(0, w), U(0, h))] + [(U(-.4, .4) * k, U(-.3, .3) * k) for _ in range(12)]), 0).astype(np.int32); cv2.polylines(im, [q], False, int(U(0, 140)), d.lw, cv2.LINE_AA)
    # turn it a little, or a lot
    ang = R.choice([0, 0, 0, U(-1.5, 1.5), U(-3, 3), U(-45, 45) if P(.3) else 0])
    if ang:
        M = cv2.getRotationMatrix2D((d.W / 2, d.H / 2), ang, 1); im = cv2.warpAffine(im, M, (d.W, d.H), flags=cv2.INTER_LINEAR, borderValue=255); lab = cv2.warpAffine(lab, M, (d.W, d.H), flags=cv2.INTER_NEAREST)
    if ss > 1: im = cv2.resize(im, (d.W // ss, d.H // ss), interpolation=cv2.INTER_AREA); lab = cv2.resize(lab, (d.W // ss, d.H // ss), interpolation=cv2.INTER_NEAREST)
    return im, lab

def spoil(im):
    """scanner, photo and file damage"""
    f = im.astype(np.float32); H, W = im.shape
    if P(.25): f = 255 - (255 - f) * U(.35, .9)
    if P(.3): f = cv2.GaussianBlur(f, (0, 0), U(.3, 1.1))
    if P(.2): q = U(.5, .85); f = cv2.resize(cv2.resize(f, (max(8, int(W * q)), max(8, int(H * q))), interpolation=cv2.INTER_AREA), (W, H))
    if P(.2): f = np.where(f < U(110, 215), 0, 255).astype(np.float32)
    if P(.15): # lines that broke up in copying
        n = cv2.resize(np.random.rand(H // 3 + 1, W // 3 + 1).astype(np.float32), (W, H)); f[n > U(.75, .95)] = 255
    if P(.3): # paper tone and uneven light
        g = cv2.resize(np.random.rand(3, 3).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC); b = U(150, 250); f = f / 255 * (b + (g - .5) * U(0, 70))
    if P(.35): f += np.random.randn(H, W) * U(1, 14)
    if P(.12): f[np.random.rand(H, W) < U(.0005, .01)] = U(0, 120)
    f = np.clip(f, 0, 255).astype(np.uint8)
    if P(.35): f = cv2.imdecode(cv2.imencode('.jpg', f, [1, int(U(25, 85))])[1], 0)
    return f

def sample(n=384):
    while True:
        im, lab = crop(n)
        if im.std() > 5 or not lab.any(): return im, lab

def crop(n):
    im, lab = make(); H, W = im.shape; ph, pw = max(0, n - H), max(0, n - W)
    a, b = R.randint(0, ph), R.randint(0, pw); im = np.pad(im, ((a, ph - a), (b, pw - b)), constant_values=255); lab = np.pad(lab, ((a, ph - a), (b, pw - b)))
    y, x = R.randint(0, im.shape[0] - n), R.randint(0, im.shape[1] - n); im, lab = spoil(im[y:y + n, x:x + n].copy()), lab[y:y + n, x:x + n]
    r = R.randrange(4); im, lab = np.rot90(im, r), np.rot90(lab, r)
    if P(.5): im, lab = im[:, ::-1], lab[:, ::-1]
    return im.copy(), lab.copy()

def seed(s): R.seed(s); np.random.seed(s % 2 ** 32); cv2.setNumThreads(1)
if __name__ == '__main__':
    import time; seed(3); t = time.time(); o = np.zeros((384 * 4, 384 * 6, 3), np.uint8)
    for i in range(12):
        im, lab = sample(); r, c = i // 6 * 2, i % 6; o[r * 384:(r + 1) * 384, c * 384:(c + 1) * 384] = im[..., None]
        o[(r + 1) * 384:(r + 2) * 384, c * 384:(c + 1) * 384] = (im[..., None] * .4 + np.array([[90, 90, 90], [0, 100, 255], [60, 200, 0], [255, 60, 0]])[lab] * .6).astype(np.uint8)
    print((time.time() - t) / 12, 's each'); cv2.imwrite('gen.png', o)
