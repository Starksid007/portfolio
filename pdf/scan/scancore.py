"""Edit text inside a scanned page so the result is made of the scan's own pixels.

This file is the shared core: plain numpy, no PDF library. The desktop editor (PyMuPDF) and the web
editor (MuPDF.js + Pyodide) both run this exact file; each host supplies the page pixels, the OCR
lines, the fonts, and writes the result back into the PDF.

  1. per OCR line: separate ink from paper, split ink into letter shapes, find the closest font
     (used ONLY for spacing and to tell which shape is which letter), fit baseline / tilt / size
  2. build a letter library from the page itself
  3. an edit keeps unchanged letters untouched, reuses real letter shapes from the page for new
     ones, and only simulates a letter (font shape degraded to match the scan) when the page has none
"""
import difflib
import math

import numpy as np

DIGITS = "0123456789"
WEIGHT_TOL = 0.12           # stroke widths within e^0.12 (13 %) of each other are one weight; regular to bold is 25 % and more
LOOKALIKES = "OIlSBZ"       # letters that text recognition confuses with digits inside numbers

# ------------------------------------------------------------------ small image helpers


def gauss(a, sigma):
    if sigma <= 0.05:
        return a
    r = max(1, int(math.ceil(3 * sigma)))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    p = np.pad(a, ((r, r), (0, 0)), mode="edge")
    a = sum(k[i] * p[i:i + a.shape[0]] for i in range(2 * r + 1))
    p = np.pad(a, ((0, 0), (r, r)), mode="edge")
    return sum(k[i] * p[:, i:i + a.shape[1]] for i in range(2 * r + 1))


def dilate(m, r):
    if r <= 0:
        return m.copy()
    H, W = m.shape
    p = np.pad(m, r, mode="constant")
    out = np.zeros_like(m)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            if dx * dx + dy * dy <= r * r + 1:
                out |= p[r + dy:r + dy + H, r + dx:r + dx + W]
    return out


def steps(mask, n):
    """How many one-pixel growth steps each pixel is away from the mask (0 on it, n + 1 = further)."""
    out = np.full(mask.shape, n + 1, np.int16)
    out[mask] = 0
    cur = mask
    for k in range(1, n + 1):
        nxt = dilate(cur, 1)
        out[nxt & ~cur] = k
        cur = nxt
    return out


def components(mask):
    """8-connected components -> list of (ys, xs) index arrays."""
    H, W = mask.shape
    m = mask.tolist()
    seen = [[False] * W for _ in range(H)]
    out = []
    ys, xs = np.nonzero(mask)
    for y, x in zip(ys.tolist(), xs.tolist()):
        if seen[y][x]:
            continue
        seen[y][x] = True
        stack, py, px = [(y, x)], [], []
        while stack:
            cy, cx = stack.pop()
            py.append(cy)
            px.append(cx)
            for ny in (cy - 1, cy, cy + 1):
                if ny < 0 or ny >= H:
                    continue
                row, srow = m[ny], seen[ny]
                for nx in (cx - 1, cx, cx + 1):
                    if 0 <= nx < W and row[nx] and not srow[nx]:
                        srow[nx] = True
                        stack.append((ny, nx))
        out.append((np.array(py), np.array(px)))
    return out


def resize(a, nh, nw):
    """Bilinear resize of HxW or HxWxC array."""
    H, W = a.shape[:2]
    if (nh, nw) == (H, W):
        return a
    y = (np.arange(nh) + 0.5) * H / nh - 0.5
    x = (np.arange(nw) + 0.5) * W / nw - 0.5
    y0 = np.clip(np.floor(y).astype(int), 0, H - 1); y1 = np.clip(y0 + 1, 0, H - 1)
    x0 = np.clip(np.floor(x).astype(int), 0, W - 1); x1 = np.clip(x0 + 1, 0, W - 1)
    fy = np.clip(y - y0, 0, 1); fx = np.clip(x - x0, 0, 1)
    if a.ndim == 3:
        fy = fy[:, None, None]; fx = fx[None, :, None]
    else:
        fy = fy[:, None]; fx = fx[None, :]
    top = a[y0][:, x0] * (1 - fx) + a[y0][:, x1] * fx
    bot = a[y1][:, x0] * (1 - fx) + a[y1][:, x1] * fx
    return top * (1 - fy) + bot * fy


def shrink(a, nh, nw):
    """Area-average resize of a 2-D array: every output pixel is the mean of its footprint (what a
    scanner's sensor does). Exact, via the integral image."""
    H, W = a.shape
    c = np.zeros((H + 1, W + 1))
    c[1:, 1:] = a.cumsum(axis=0).cumsum(axis=1)
    ys, xs = np.linspace(0, H, nh + 1), np.linspace(0, W, nw + 1)
    y0, x0 = np.minimum(ys.astype(int), H - 1), np.minimum(xs.astype(int), W - 1)
    fy, fx = (ys - y0)[:, None], (xs - x0)[None, :]
    cy = c[y0] * (1 - fy) + c[y0 + 1] * fy
    cc = cy[:, x0] * (1 - fx) + cy[:, x0 + 1] * fx
    out = cc[1:, 1:] - cc[:-1, 1:] - cc[1:, :-1] + cc[:-1, :-1]
    return (out / ((H / nh) * (W / nw))).astype(np.float32)


def turn(a, angle):
    """Rotate a 2-D array clockwise (as seen on the page) by `angle` degrees about its centre; the result
    is large enough to hold all of it. Bilinear, empty outside."""
    if abs(angle) < 0.01:
        return a
    H, W = a.shape
    t = math.radians(angle)
    c, s_ = math.cos(t), math.sin(t)
    nw = int(math.ceil(abs(W * c) + abs(H * s_))) + 2
    nh = int(math.ceil(abs(W * s_) + abs(H * c))) + 2
    yy, xx = np.mgrid[0:nh, 0:nw].astype(np.float32)
    dx, dy = xx - (nw - 1) / 2, yy - (nh - 1) / 2
    sx = c * dx + s_ * dy + (W - 1) / 2             # inverse rotation: where each output pixel comes from
    sy = -s_ * dx + c * dy + (H - 1) / 2
    x0, y0 = np.floor(sx).astype(int), np.floor(sy).astype(int)
    fx, fy = sx - x0, sy - y0
    p = np.pad(a, 1)

    def at(y, x):
        return p[np.clip(y + 1, 0, H + 1), np.clip(x + 1, 0, W + 1)]
    out = (at(y0, x0) * (1 - fx) + at(y0, x0 + 1) * fx) * (1 - fy) + (at(y0 + 1, x0) * (1 - fx) + at(y0 + 1, x0 + 1) * fx) * fy
    return out.astype(np.float32)


def nudge(a, dx, dy):
    """`a` read at (x + dx, y + dy): a shift by part of a pixel. Bilinear, empty outside. HxW or HxWxC."""
    H, W = a.shape[:2]
    x0, y0 = int(math.floor(dx)), int(math.floor(dy))
    fx, fy = dx - x0, dy - y0
    r = max(abs(x0), abs(y0)) + 1
    p = np.pad(a, ((r, r + 1), (r, r + 1)) + ((0, 0),) * (a.ndim - 2))

    def at(oy, ox):
        return p[r + y0 + oy:r + y0 + oy + H, r + x0 + ox:r + x0 + ox + W]
    return (at(0, 0) * (1 - fx) + at(0, 1) * fx) * (1 - fy) + (at(1, 0) * (1 - fx) + at(1, 1) * fx) * fy


_RING = [(math.cos(k * math.pi / 6), math.sin(k * math.pi / 6)) for k in range(12)]


def thicken(a, d):
    """Ink given as grey levels (0 = paper) with every stroke grown by d pixels on each side; d < 0 thins it.
    The grey levels themselves move, so the edges stay as soft or as sharp as they were."""
    if abs(d) < 0.01:
        return a
    n = int(math.ceil(abs(d) / 0.6))
    best = np.maximum if d > 0 else np.minimum
    for _ in range(n):
        out = a
        for ux, uy in _RING:
            out = best(out, nudge(a, ux * abs(d) / n, uy * abs(d) / n))
        a = out
    return a


def stretch(a, fy, fx, y0, x0):
    """Rows scaled by fy about height y0 and columns by fx about x0 (pixel edges count 0, 1, 2 ...).
    Bilinear, empty outside. HxW or HxWxC."""
    def along(a, f, c, axis):
        if abs(f - 1) < 1e-4:
            return a
        n = a.shape[axis]
        pos = c + (np.arange(n) + 0.5 - c) / f - 0.5
        i = np.floor(pos).astype(int)
        t = pos - i
        sh = [1] * a.ndim
        sh[axis] = n
        w0 = ((1 - t) * ((i >= 0) & (i < n))).reshape(sh)
        w1 = (t * ((i + 1 >= 0) & (i + 1 < n))).reshape(sh)
        return np.take(a, np.clip(i, 0, n - 1), axis=axis) * w0 + np.take(a, np.clip(i + 1, 0, n - 1), axis=axis) * w1
    return along(along(a, fy, y0, 0), fx, x0, 1)


def stroke_width(c):
    """How wide the strokes of some ink are, in pixels. c: the ink as grey levels, 0 = paper .. 1 = full ink.
    Twice the ink's area over the length of its outline, both taken from the grey levels, so it tells a
    difference of a fraction of a pixel and does not care which letter it is looking at as much as counting
    pixels across a stroke does."""
    gy = np.diff(c, axis=0, append=c[-1:])
    gx = np.diff(c, axis=1, append=c[:, -1:])
    return 2.0 * float(c.sum()) / max(float(np.hypot(gx, gy).sum()), 1e-6)


def edge_width(c):
    """How soft the edges of some ink are: the width in pixels of the band of in-between greys along its
    outline. Sharp print on a clean picture gives about a quarter of a pixel, a soft scan one and more."""
    gy = np.diff(c, axis=0, append=c[-1:])
    gx = np.diff(c, axis=1, append=c[:, -1:])
    return float((c * (1 - c)).sum()) / max(float(np.hypot(gx, gy).sum()), 1e-6)


def extent(c):
    """Where some ink begins and ends, to a fraction of a pixel: (top, bottom, left, right), each where the
    darkest grey of a row or column crosses half ink. None when there is no such ink."""
    def ends(p):
        on = np.nonzero(p >= 0.5)[0]
        if not len(on):
            return None
        i, j = int(on[0]), int(on[-1])
        a = float(p[i - 1]) if i > 0 else 0.0
        b = float(p[j + 1]) if j + 1 < len(p) else 0.0
        return i - (float(p[i]) - 0.5) / max(float(p[i]) - a, 1e-6), j + 1 + (float(p[j]) - 0.5) / max(float(p[j]) - b, 1e-6)
    v, h = ends(c.max(axis=1)), ends(c.max(axis=0))
    return None if v is None or h is None else v + h


def family(name):
    """A font's name without its weight: 'Arial-BoldMT' and 'ArialMT' are one family."""
    n = name.lower().replace("-", "").replace(" ", "")
    for w in ("bold", "regular", "roman", "psmt", "mt", "ps"):
        n = n.replace(w, "")
    return n


# ------------------------------------------------------------------ fonts


class FontModel:
    """A typeface the page may be printed in. `face` comes from the host and offers
         advance(ch) -> em            has_glyph(ch) -> bool
         render(text, size, pad, fx, fy) -> (coverage 0..1 as 2-D array, pen x, baseline y)
         render_many(chars, size, pad) -> [same, per char]        (optional, faster)"""
    BASE = 96.0

    def __init__(self, name, face, bold=None, first=False):
        self.name, self.face = name, face
        self.bold = ("bold" in name.lower()) if bold is None else bool(bold)
        self.first = first              # tried first when pairing letter shapes with letters
        self._m, self._g = {}, {}

    def render(self, text, size, pad=6, fx=0.0, fy=0.0):
        a, ox, oy = self.face.render(text, float(size), int(pad), float(fx), float(fy))
        return np.asarray(a, np.float32), float(ox), float(oy)

    def _keep(self, ch, a, ox, oy):
        a = np.asarray(a, np.float32)
        ys, xs = np.nonzero(a > 0.5)
        if len(xs):
            B = self.BASE
            self._g[ch] = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
            self._m[ch] = (self._m[ch][0], ((xs.min() - ox) / B, (xs.max() + 1 - ox) / B,
                                            (ys.min() - oy) / B, (ys.max() + 1 - oy) / B))

    def warm(self, chars):
        """Measure many letters in one go (one render call instead of one per letter)."""
        todo = []
        for ch in sorted(set(chars)):
            if ch in self._m:
                continue
            self._m[ch] = (float(self.face.advance(ch)), None)
            if not ch.isspace() and self.face.has_glyph(ch):
                todo.append(ch)
        if not todo:
            return
        pad = int(self.BASE // 2)
        many = getattr(self.face, "render_many", None)
        res = many(todo, self.BASE, pad) if many else [self.face.render(c, self.BASE, pad, 0.0, 0.0) for c in todo]
        for ch, (a, ox, oy) in zip(todo, res):
            self._keep(ch, a, float(ox), float(oy))

    def metrics(self, ch):
        """(advance, ink) in em; ink = (left, right, top, bottom) with y down from the baseline, or None."""
        if ch not in self._m:
            self.warm(ch)
        return self._m[ch]

    def shape(self, ch):
        """Tight coverage picture of the letter at BASE pixels per em (None if the font lacks it)."""
        if ch not in self._m:
            self.warm(ch)
        return self._g.get(ch)

    def layout(self, text):
        """pen positions (em) for each char, and ink box per char shifted by its pen."""
        pens, inks, x = [], [], 0.0
        for ch in text:
            adv, ink = self.metrics(ch)
            pens.append(x)
            inks.append(None if ink is None else (x + ink[0], x + ink[1], ink[2], ink[3]))
            x += adv
        return pens, inks, x


# ------------------------------------------------------------------ page


class Line:
    pass


def box_mean(a, valid, r):
    """Mean of `a` over valid pixels in a (2r+1) box, via integral images."""
    def integ(x):
        c = np.cumsum(np.cumsum(np.pad(x, ((r + 1, r), (r + 1, r))), axis=0), axis=1)
        n = 2 * r + 1
        return c[n:, n:] - c[:-n, n:] - c[n:, :-n] + c[:-n, :-n]
    v = valid.astype(np.float64)
    cnt = integ(v)
    if a.ndim == 3:
        tot = np.stack([integ(a[..., c] * v) for c in range(a.shape[2])], axis=2)
        return tot / np.maximum(cnt, 1)[..., None], cnt
    return integ(a * v) / np.maximum(cnt, 1), cnt


class ScanPage:
    """One scanned page. rgb: HxWx3 float 0..1 on the scan's own pixel grid. ocr: {"lines": [{"text",
    "bbox": [x0, y0, x1, y1] in pixels, "conf": 0..1}]}. fonts: {name: FontModel} candidates.
    paper: optional HxWx3 picture of the page WITHOUT its text layer (layered scans); erased letters
    then show exactly that paper.
    reader, writer: optional helpers for handwriting (see handcore.Hand)."""

    def __init__(self, rgb, ocr, fonts, paper=None, verbose=False, reader=None, writer=None):
        self.rgb = np.ascontiguousarray(rgb, np.float32)
        self.paper = None if paper is None else np.ascontiguousarray(paper, np.float32)
        self.H, self.W = self.rgb.shape[:2]
        self.verbose = verbose
        self.fms = dict(fonts)
        if not self.fms:
            raise ValueError("no fonts available")
        self._tcache, self._lsim, self._cal, self._pcache, self._look_ = {}, {}, {}, {}, None
        self._kcache, self._usim, self._fsw, self._made = {}, None, {}, {}
        self.reset()
        self.lines, self.skipped = [], {}
        self.ocr_lines = ocr["lines"]
        for i, o in enumerate(self.ocr_lines):
            try:
                ln = self._segment(i, o)
            except Exception as e:                 # one odd line must never break the page
                ln = None
                if verbose:
                    print("segment failed", i, repr(e))
            if ln is not None:
                self.lines.append(ln)
            else:
                self.skipped[i] = "the letters could not be told apart from the background here"
        self.by_idx = {l.idx: l for l in self.lines}
        self._local_tilt()
        chars = {c for l in self.lines for c in l.text}
        prov = [f for f in self.fms.values() if f.first] or list(self.fms.values())[:1]
        for fm in prov:
            fm.warm(chars)
        for l in self.lines:                       # provisional font, only to pair shapes with letters
            best = None
            for fm in prov:
                l.font = fm
                self._align(l)
                if best is None or l.cost < best[0]:
                    best = (l.cost, fm)
            l.font = best[1]
            self._align(l)
        for fm in self.fms.values():
            fm.warm(chars)
        self._pick_fonts()                         # final font per line, judged on letter shapes
        for l in self.lines:
            self._align(l)
        unsure = []
        try:
            import handcore                        # handwriting is edited from the writer's own words, never a font
            self.hand = handcore.Hand(self, reader, writer)
        except Exception as e:                     # handwriting support must never cost the printed text...
            self.hand = None
            if verbose:
                print("handwriting analysis failed", repr(e))
            unsure = self._not_surely_print()      # ...nor leave a signature open to editing as if it were print
        for i in (self.hand.lines if self.hand else unsure):
            if i in self.by_idx:
                self.by_idx[i].ok = False
        self._build_library()
        for i in unsure:
            self.doubt[i] = ("the handwriting on this page could not be analysed, and this line may be handwriting "
                             "or a signature")

    def _not_surely_print(self):
        """Lines that do not both read and look like print (the first test of handcore.Hand._classify)."""
        printed = [l for l in self.lines if l.ok and getattr(l, "font_score", 0.0) >= 0.72]
        usual = float(np.median([l.font_score for l in printed])) if len(printed) >= 3 else 0.83
        out = []
        for ln in self.lines:
            if not ln.blobs:
                continue
            cap = float(np.percentile([q["b"] - q["t"] for q in ln.blobs], 90))
            n = sum(1 for c in ln.text if not c.isspace())
            widest = max(q["r"] - q["l"] for q in ln.blobs) / max(cap, 1.0)
            joined = widest >= 2.2 or (len(ln.blobs) < 0.6 * n and n >= 4)
            if not (ln.ok and getattr(ln, "font_score", 0.0) >= usual - 0.12 and not joined):
                out.append(ln.idx)
        return out

    def reset(self):
        """Forget all edits: the output is the scan again."""
        self.out = self.rgb.copy()
        self.ink_set = np.zeros((self.H, self.W), bool)      # pixels an edit turned into ink
        self.ink_clear = np.zeros((self.H, self.W), bool)    # pixels an edit turned into paper

    def _local_tilt(self):
        """Tilt can differ across a page (pre-printed letterhead vs. printed body): use nearby long lines."""
        own = [(0.5 * (l.bbox[1] + l.bbox[3]), l.slope) for l in self.lines if l.slope is not None]
        self.page_slope = float(np.median([s for _, s in own])) if own else 0.0
        for l in self.lines:
            if l.slope is None:
                y = 0.5 * (l.bbox[1] + l.bbox[3])
                near = sorted(own, key=lambda t: abs(t[0] - y))[:5]
                l.slope = float(np.median([s for _, s in near])) if near else 0.0

    # ---- 1. ink / paper separation and letter shapes
    def _segment(self, idx, o):
        text = o["text"]
        bx0, by0, bx1, by1 = [int(round(v)) for v in o["bbox"]]
        lh = by1 - by0
        if lh < 6 or not text.strip():
            return None
        X0, X1 = max(0, bx0 - lh), min(self.W, bx1 + lh)
        Y0, Y1 = max(0, by0 - lh // 2 - 2), min(self.H, by1 + lh // 2 + 2)
        crop = self.rgb[Y0:Y1, X0:X1]
        bg = np.median(crop.reshape(-1, 3), axis=0)
        dark = (bg - crop).max(axis=2)
        inner = dark[by0 - Y0:by1 - Y0, bx0 - X0:bx1 - X0]
        if inner.size == 0:
            return None
        ref = float(np.percentile(inner, 99.0))
        if ref < 0.08:
            return None
        d = np.clip(dark / ref, 0, 1)
        mask = d > 0.5
        foreign = np.zeros_like(mask)
        Hc = mask.shape[0]
        cand = []
        for ys, xs in components(mask):
            l, r, t, b = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
            cx = (l + r) / 2 + X0
            if (len(xs) >= 3 and bx0 - 0.3 * lh <= cx <= bx1 + 0.3 * lh and t > 0 and b < Hc
                    and not (r - l > 4 * lh and b - t < 0.3 * lh)):
                cand.append({"l": l, "r": r, "t": t, "b": b, "ys": ys, "xs": xs})
            else:
                foreign[ys, xs] = True
        core = [q for q in cand if by0 - Y0 - 2 <= (q["t"] + q["b"]) / 2 <= by1 - Y0 + 2]
        if not core:
            return None
        # baseline by voting: the tilt and offset on which most letter bottoms agree
        hmed = float(np.median([q["b"] - q["t"] for q in core]))
        big = [q for q in core if q["b"] - q["t"] >= 0.6 * hmed] or core
        xs_ = np.array([(q["l"] + q["r"]) / 2 for q in big]); bs_ = np.array([q["b"] for q in big], float)
        best = (-1, 0.0, 0.0)
        for sl in np.linspace(-0.05, 0.05, 41):
            r = bs_ - sl * xs_
            c = float(np.median(r))
            for _ in range(2):
                inl = np.abs(r - c) <= 1.5
                if inl.any():
                    c = float(np.median(r[inl]))
            cnt = int((np.abs(r - c) <= 1.5).sum())
            if cnt > best[0] or (cnt == best[0] and abs(sl) < abs(best[1])):
                best = (cnt, float(sl), c)
        _, sl0, c0 = best
        inl = np.abs(bs_ - sl0 * xs_ - c0) <= 1.5
        cap = float(np.percentile([q["b"] - q["t"] for q, i in zip(big, inl) if i] or [hmed], 90))
        slope = None
        if inl.sum() >= 6 and xs_[inl].max() - xs_[inl].min() > 6 * cap:
            A = np.vstack([xs_[inl], np.ones(inl.sum())]).T
            (sl1, c1), *_ = np.linalg.lstsq(A, bs_[inl], rcond=None)
            slope, sl0, c0 = float(sl1), float(sl1), float(c1)
        blobs = []
        for q in cand:
            base = c0 + sl0 * (q["l"] + q["r"]) / 2
            if q["b"] <= base + 0.45 * cap and q["t"] >= base - 1.4 * cap and q["b"] >= base - 1.15 * cap:
                blobs.append(q)
            else:
                foreign[q["ys"], q["xs"]] = True
        if not blobs:
            return None
        blobs.sort(key=lambda q: q["l"])
        merged = [blobs[0]]
        for q in blobs[1:]:
            p = merged[-1]
            ov = min(p["r"], q["r"]) - max(p["l"], q["l"])
            if ov >= 0.5 * min(p["r"] - p["l"], q["r"] - q["l"]):
                p.update(l=min(p["l"], q["l"]), r=max(p["r"], q["r"]), t=min(p["t"], q["t"]), b=max(p["b"], q["b"]),
                         ys=np.concatenate([p["ys"], q["ys"]]), xs=np.concatenate([p["xs"], q["xs"]]))
            else:
                merged.append(q)
        lh = int(round(max(cap * 1.35, 6)))
        ln = Line()
        ln.idx, ln.text, ln.conf = idx, text, o["conf"]
        ln.bbox, ln.lh = (bx0, by0, bx1, by1), lh
        ln.X0, ln.Y0, ln.crop, ln.bg, ln.ref, ln.d = X0, Y0, crop, bg, ref, d
        ln.mask, ln.foreign, ln.blobs = mask, foreign, merged
        sel = d > 0.9
        ln.ink = np.median(crop[sel], axis=0) if sel.sum() >= 5 else bg - ref
        far = ~dilate(mask, 3)                     # paper well away from any ink: its noise sets the fade threshold
        dv = d[far]
        noise = float(np.median(np.abs(dv - np.median(dv)))) * 1.4826 if dv.size > 20 else 0.0
        ln.tau = max(0.06, 4.0 * noise)
        ln.R = int(min(6, max(3, round(0.2 * lh))))
        ln.slope = slope
        return ln

    # ---- 2. which shape is which letter (uses the font only for relative widths and gaps)
    def _align(self, ln):
        try:
            self._align0(ln)
        except Exception as e:
            ln.map, ln.ok, ln.cost = {}, False, 9.0
            if self.verbose:
                print("align failed", ln.idx, repr(e))

    def _align0(self, ln):
        fm, text = ln.font, ln.text
        chars = [(k, c) for k, c in enumerate(text) if not c.isspace()]
        pens, inks, _ = fm.layout(text)
        ln.pens, ln.inks = pens, inks
        ln.map, ln.ok, ln.cost = {}, False, 9.0
        if not chars or any(inks[k] is None for k, _ in chars):
            return
        B = ln.blobs
        n, m = len(chars), len(B)
        he = sorted((inks[k][3] - inks[k][2] for k, _ in chars), reverse=True)
        ho = sorted((q["b"] - q["t"] for q in B), reverse=True)
        S = float(np.median(ho[:max(1, len(ho) // 2)])) / float(np.median(he[:max(1, len(he) // 2)]))   # size from letter heights
        K = [k for k, _ in chars]
        same = [False] + [K[i] == K[i - 1] + 1 for i in range(1, n)]           # same word as previous letter
        go = [None] + [B[j]["l"] - B[j - 1]["r"] for j in range(1, m)]

        def gapc(i, j):
            if i == 0 or go[j] is None:
                return 0.0
            if same[i]:
                return 0.7 * abs(go[j] - (inks[K[i]][0] - inks[K[i - 1]][1]) * S) / S
            return max(0.0, 0.15 * S - go[j]) / S
        INF = 1e9
        cost = np.full((n + 1, m + 1), INF)
        back = {}
        cost[0, 0] = 0
        for i in range(n + 1):
            for j in range(m + 1):
                c0 = cost[i, j]
                if c0 >= INF:
                    continue
                if j < m:
                    for a in (1, 2, 3):          # a letters share one shape (touching letters)
                        if i + a > n or (a > 1 and not all(same[i + 1:i + a])):
                            break
                        pw = (inks[K[i + a - 1]][1] - inks[K[i]][0]) * S
                        c = c0 + abs(B[j]["r"] - B[j]["l"] - pw) / S + gapc(i, j) + 0.25 * (a - 1)
                        if c < cost[i + a, j + 1]:
                            cost[i + a, j + 1] = c; back[(i + a, j + 1)] = (i, j, a, 1)
                    if i < n:
                        pw = (inks[K[i]][1] - inks[K[i]][0]) * S
                        for b in (2, 3):         # one letter made of b shapes (broken letter, quotes, %)
                            if j + b > m:
                                break
                            c = c0 + abs(B[j + b - 1]["r"] - B[j]["l"] - pw) / S + gapc(i, j) + 0.25 * (b - 1)
                            if c < cost[i + 1, j + b]:
                                cost[i + 1, j + b] = c; back[(i + 1, j + b)] = (i, j, 1, b)
                    if c0 + 0.6 < cost[i, j + 1]:        # stray speck
                        cost[i, j + 1] = c0 + 0.6; back[(i, j + 1)] = (i, j, 0, 1)
                if i < n and c0 + 0.8 < cost[i + 1, j]:  # letter with no ink found
                    cost[i + 1, j] = c0 + 0.8; back[(i + 1, j)] = (i, j, 1, 0)
        if cost[n, m] >= INF:
            return
        steps, cur = [], (n, m)
        while cur != (0, 0):
            i, j, a, b = back[cur]
            steps.append((i, j, a, b)); cur = (i, j)
        steps.reverse()
        ln.cost = float(cost[n, m]) / n
        for i, j, a, b in steps:
            if a == 1 and b >= 1:
                q = B[j] if b == 1 else {
                    "l": min(B[j + t]["l"] for t in range(b)), "r": max(B[j + t]["r"] for t in range(b)),
                    "t": min(B[j + t]["t"] for t in range(b)), "b": max(B[j + t]["b"] for t in range(b)),
                    "ys": np.concatenate([B[j + t]["ys"] for t in range(b)]),
                    "xs": np.concatenate([B[j + t]["xs"] for t in range(b)])}
                ln.map[K[i]] = dict(q, clean=(b == 1))
            elif a > 1:    # touching letters: cut at the weakest column near the expected boundary
                q = B[j]
                col = np.bincount(q["xs"], minlength=q["r"] + 1)
                span = max(inks[K[i + a - 1]][1] - inks[K[i]][0], 1e-6)
                cuts = [q["l"]]
                for t in range(1, a):
                    exp = q["l"] + (q["r"] - q["l"]) * ((inks[K[i + t - 1]][1] + inks[K[i + t]][0]) / 2 - inks[K[i]][0]) / span
                    lo, hi = max(q["l"] + 1, int(exp) - 2), min(q["r"] - 1, int(exp) + 3)
                    cuts.append(lo + int(np.argmin(col[lo:hi + 1])) if hi >= lo else int(exp))
                cuts.append(q["r"])
                for t in range(a):
                    sel = (q["xs"] >= cuts[t]) & (q["xs"] < cuts[t + 1])
                    if sel.sum() < 3:
                        continue
                    ys, xs = q["ys"][sel], q["xs"][sel]
                    ln.map[K[i + t]] = {"l": int(xs.min()), "r": int(xs.max()) + 1, "t": int(ys.min()),
                                        "b": int(ys.max()) + 1, "ys": ys, "xs": xs, "clean": False}
        # spacing: one scale for the line, one free start per word (so tabs / wide gaps do not matter)
        words, cur = [], []
        for k, c in enumerate(text):
            if c.isspace():
                if cur:
                    words.append(cur); cur = []
            else:
                cur.append(k)
        if cur:
            words.append(cur)
        num = den = 0.0
        for w in words:
            ks = [k for k in w if k in ln.map and ln.map[k]["clean"]]
            if len(ks) >= 2:
                pc = np.array([(inks[k][0] + inks[k][1]) / 2 for k in ks])
                oc = np.array([(ln.map[k]["l"] + ln.map[k]["r"]) / 2 for k in ks])
                num += float(((pc - pc.mean()) * (oc - oc.mean())).sum()); den += float(((pc - pc.mean()) ** 2).sum())
        hs = [(g["b"] - g["t"]) / (inks[k][3] - inks[k][2]) for k, g in ln.map.items()
              if g["clean"] and inks[k][3] - inks[k][2] > 0.4]
        ln.Sh = float(np.median(hs)) if hs else S
        Sx = num / den if den > 0.5 else ln.Sh
        if not 0.75 < Sx / ln.Sh < 1.35:
            Sx = ln.Sh
        ln.S = Sx
        penx, last = [None] * len(text), None
        for w in words:
            ks = [k for k in w if k in ln.map]
            if ks:
                xw = float(np.mean([(ln.map[k]["l"] + ln.map[k]["r"]) / 2 - Sx * (inks[k][0] + inks[k][1]) / 2 for k in ks]))
            else:
                xw = (last if last is not None else B[0]["l"]) - Sx * pens[w[0]]
            for k in w:
                penx[k] = xw + Sx * pens[k]
            last = penx[w[-1]] + Sx * fm.metrics(text[w[-1]])[0] + Sx * fm.metrics(" ")[0]
        for k in range(len(text)):                 # spaces: right after the previous letter
            if penx[k] is None:
                penx[k] = penx[k - 1] + Sx * fm.metrics(text[k - 1])[0] if k else float(B[0]["l"])
        ln.penx = penx
        pts = [(0.5 * (g["l"] + g["r"]), g["b"]) for k, g in ln.map.items()
               if abs(inks[k][3]) < 0.03 and inks[k][3] - inks[k][2] > 0.3]
        if not pts:
            pts = [(0.5 * (g["l"] + g["r"]), g["b"]) for g in ln.map.values()]
        if not pts:
            return
        ln.base0 = float(np.median([y - ln.slope * x for x, y in pts]))     # baseline(x) = base0 + slope*x (crop coords)
        own = np.zeros(ln.mask.shape, np.int8)
        for g in ln.map.values():
            own[g["ys"], g["xs"]] = 1
        dd = np.diff(np.pad(own, ((0, 0), (1, 1))), axis=1)
        runs = np.nonzero(dd == -1)[1] - np.nonzero(dd == 1)[1]
        runs = runs[runs <= 0.5 * ln.Sh]
        ln.stroke = float(runs.mean()) / ln.Sh if len(runs) else 0.1
        ln.ok = len(ln.map) >= 0.7 * n and ln.cost < 0.35

    # ---- 3. closest font per line, judged on letter shapes
    def _template(self, fm, ch, h, w):
        key = (fm.name, ch, h, w)
        c = self._tcache.get(key)
        if c is None:
            base = fm.shape(ch)
            if base is None:
                base = np.zeros((1, 1), np.float32)
            if base.shape[0] >= 2 * h and base.shape[1] >= w:      # scanner-like: average, then a little blur
                t = gauss(shrink(base, h, w), 0.69)
            else:
                t = resize(gauss(base, 0.75 * base.shape[0] / max(h, 1)), h, w)
            c = (t, base.shape[1] / base.shape[0])
            self._tcache[key] = c
        return c

    def _obs(self, ln, g):
        o = g.get("_obs")
        if o is None:
            own = np.zeros(ln.mask.shape, bool)
            own[g["ys"], g["xs"]] = True
            sl = (slice(g["t"], g["b"]), slice(g["l"], g["r"]))
            o = g["_obs"] = ln.d[sl] * dilate(own[sl], 1)
        return o

    def shape_score(self, ln, g, fm, ch):
        """How much a letter shape looks like `ch` in font `fm` (1 = same)."""
        h, w = g["b"] - g["t"], g["r"] - g["l"]
        if fm.metrics(ch)[1] is None:
            return -1.0
        t, asp = self._template(fm, ch, h, w)
        obs = self._obs(ln, g)
        ncc = float((t * obs).sum()) / (math.sqrt(float((t * t).sum()) * float((obs * obs).sum())) + 1e-6)
        return ncc - min(0.3, 0.5 * abs(math.log((w / h) / asp))) * (1.0 if min(w, h) >= 6 else 0.3)

    def _pick_fonts(self):
        fms = self.fms
        names = list(fms)
        rows = []
        for l in self.lines:
            gs = [(k, g) for k, g in l.map.items() if g["clean"] and (g["b"] - g["t"]) * (g["r"] - g["l"]) >= 30]
            if len(gs) < 3 or not l.ok:
                rows.append(None)
                continue
            rows.append(np.array([np.mean([self.shape_score(l, g, fms[n], l.text[k]) for k, g in gs]) for n in names]))
        M = np.array([r for r in rows if r is not None])
        chosen = []
        if len(M):
            cur = np.full(len(M), -1.0)
            for _ in range(4):                     # a few fonts that together explain the page
                gain = [np.maximum(M[:, j] - cur, 0).sum() for j in range(len(names))]
                j = int(np.argmax(gain))
                if chosen and int(((M[:, j] - cur) > 0.03).sum()) < max(2, 0.05 * len(M)):
                    break
                chosen.append(j)
                cur = np.maximum(cur, M[:, j])
        self.fonts = [names[j] for j in chosen] or names[:1]
        if self.verbose:
            print("fonts explaining the page:", self.fonts)
        for l, r in zip(self.lines, rows):
            if r is None:
                l.font_score, l.font = 0.0, None
                continue
            sc = [r[names.index(n)] for n in self.fonts]
            j = int(np.argmax(sc))
            if sc[j] - sc[0] < 0.02:
                j = 0
            l.font, l.font_score = fms[self.fonts[j]], float(sc[j])
        judged = [m for m in self.lines if m.font is not None]
        for l in self.lines:                        # too short to judge: copy the nearest judged line of similar size
            if l.font is None:
                m = min(judged, key=lambda m: abs(m.bbox[1] - l.bbox[1]) + 400 * abs(math.log(m.lh / l.lh))) if judged else None
                l.font = m.font if m else fms[self.fonts[0]]

    # ---- 4. letter library from the page itself
    def _glyph(self, ln, k):
        g = ln.map[k]
        fm, ch = ln.font, ln.text[k]
        H, W = ln.mask.shape
        M = ln.R + 1
        y0, y1, x0, x1 = max(0, g["t"] - M), min(H, g["b"] + M), max(0, g["l"] - M), min(W, g["r"] + M)
        own = np.zeros((H, W), bool)
        own[g["ys"], g["xs"]] = True
        others = (ln.mask | ln.foreign) & ~own
        sl = (slice(y0, y1), slice(x0, x1))
        do, dn = steps(own[sl], ln.R), steps(others[sl], ln.R)
        halo = ((do <= 2) | ((do <= ln.R) & (ln.d[sl] > ln.tau))) & (do < dn) & (dn > 1)   # the letter with its fade
        rec = {
            "halo": halo,
            "ch": ch, "line": ln.idx, "k": k, "font": fm.name, "Sh": ln.Sh, "clean": g["clean"],
            "patch": ln.crop[y0:y1, x0:x1].copy(), "own": own[y0:y1, x0:x1].copy(),
            "others": others[y0:y1, x0:x1].copy(), "obs": self._obs(ln, g),
            "ox": g["l"] - x0, "oy": g["b"] - y0,             # ink left / ink bottom inside the patch
            "w": g["r"] - g["l"], "h": g["b"] - g["t"],
            "ex": (g["l"] - ln.penx[k]) / ln.S,               # ink left relative to the pen, em
            "ey": (g["b"] - (ln.base0 + ln.slope * 0.5 * (g["l"] + g["r"]))) / ln.Sh,   # ink bottom relative to baseline, em
            "bg": ln.bg, "ink": ln.ink, "fit": self.shape_score(ln, g, fm, ch),
            "solo": (k == 0 or ln.text[k - 1].isspace()) and (k + 1 >= len(ln.text) or ln.text[k + 1].isspace()),
            "S": ln.S,
        }
        rec["sw"] = stroke_width(self._cover(rec))
        return rec

    @staticmethod
    def _cover(rec):
        """The letter of a record as grey levels: 0 = paper .. 1 = full ink, and nothing of its neighbours."""
        c = np.clip(((rec["bg"] - rec["patch"]) / np.maximum(rec["bg"] - rec["ink"], 0.05)).mean(axis=2), 0, 1)
        m = rec["halo"] | rec["own"] if "halo" in rec else (dilate(rec["own"], 2) & ~dilate(rec["others"], 1)) | rec["own"]
        return np.where(m, c, 0).astype(np.float32)

    def _build_library(self):
        self.lib, self.line_glyphs, self.doubt = {}, {}, {}
        self._kcache, self._usim, self._made = {}, None, {}
        for ln in self.lines:
            ln.sw, ln.unsure = None, set()
            if not ln.ok:
                continue
            for k in ln.map:
                self.line_glyphs.setdefault(ln.idx, {})[k] = self._glyph(ln, k)
            ws = [r["sw"] for r in self.line_glyphs.get(ln.idx, {}).values() if r["w"] * r["h"] >= 30]
            ln.sw = float(np.median(ws)) if ws else None       # how heavy this line prints: stroke width, pixels
        self._trust()
        for ln in self.lines:
            if not ln.ok:
                continue
            for rec in self.line_glyphs.get(ln.idx, {}).values():
                if ln.conf >= 0.85 and rec["fit"] >= 0.6:
                    self.lib.setdefault(rec["ch"], []).append(rec)
        self.offs = {}       # typical placement per (letter, font): removes per-line fitting noise
        for ch, recs in self.lib.items():
            for fn in {r["font"] for r in recs}:
                for solo in (False, True):
                    rs = [r for r in recs if r["font"] == fn and r["clean"] and r["fit"] > 0.75 and r["solo"] == solo]
                    if rs:
                        self.offs[(ch, fn, solo)] = (float(np.median([r["ex"] for r in rs])),
                                                     float(np.median([r["ey"] for r in rs])))

    def _trust(self):
        """Text recognition makes mistakes. A line is left alone when the reader itself was unsure, or when
        the letter shapes on the page do not look like the text it reported (judged against the other lines
        of this page, so an unusual typeface does not count against a line)."""
        fits = {}
        for ln in self.lines:
            if ln.ok:
                v = [r["fit"] for r in self.line_glyphs.get(ln.idx, {}).values() if r["w"] * r["h"] >= 30]
                if v:
                    fits[ln.idx] = (float(np.median(v)), float(min(v)))
        usual = float(np.median([m for m, _ in fits.values()])) if fits else 1.0
        wrong_digit = self._misread_digits()
        for ln in self.lines:
            if not ln.ok:
                continue
            med, low = fits.get(ln.idx, (usual, 1.0))
            odd = self._odd_sign(ln, med) if low < min(0.45, med - 0.3) else None
            if ln.conf < 0.5 and low < 0.7:        # unsure, and the shapes do not vouch for the reading either
                why = "the text reader was not sure what it says"
            elif med < usual - 0.25 or (low < min(0.45, med - 0.3) and odd is None):
                why = "its letters do not look like the text that was read here, so it was probably misread"
            elif ln.idx in wrong_digit:
                why = "one of its digits looks like a different digit than the one that was read, so it was probably misread"
            else:
                if odd is not None:
                    ln.unsure = {odd}
                continue
            ln.ok = False
            self.doubt[ln.idx] = why
            self.line_glyphs.pop(ln.idx, None)

    def _odd_sign(self, ln, med):
        """A line in which one single sign (a currency sign, a bullet: never a letter or a digit) does not look
        like what was read, and everything else clearly does: which character that is, else None. Such a
        line stays editable. The sign is not touched by an edit that leaves it alone, and with a shape that
        fits this badly it is never taken as an example of the character it was read as."""
        thr = min(0.45, med - 0.3)
        g = {k: r["fit"] for k, r in self.line_glyphs.get(ln.idx, {}).items() if r["w"] * r["h"] >= 30}
        bad = [k for k, f in g.items() if f < thr]
        rest = [f for k, f in g.items() if f >= thr]
        if len(bad) == 1 and not ln.text[bad[0]].isalnum() and len(rest) >= 5 and min(rest) >= 0.6:
            return bad[0]
        return None

    def _misread_digits(self):
        """A digit is the character whose misreading matters most and shows least. -> the lines that have a
        digit whose shape is a different digit. Each digit is compared with the digits printed on the OTHER
        lines of this page in the same style and size (real shapes tell digits apart far better than a font
        does); where the page has no such example, the matched font decides."""
        recs = []
        for ln in self.lines:
            if not ln.ok:
                continue
            text = ln.text
            for k, r in self.line_glyphs.get(ln.idx, {}).items():
                if r["w"] * r["h"] < 30:
                    continue
                if r["ch"] in DIGITS:
                    recs.append((ln, k, r))
                elif r["ch"] in LOOKALIKES:             # only inside a number: "O11 4471", "2B/05"
                    i = j = k
                    while i > 0 and not text[i - 1].isspace():
                        i -= 1
                    while j < len(text) and not text[j].isspace():
                        j += 1
                    if sum(c in DIGITS for c in text[i:j]) * 2 >= j - i:
                        recs.append((ln, k, r))
        if not recs:
            return set()
        G = np.stack([resize(r["obs"], 24, 16).ravel() for _, _, r in recs]).astype(np.float32)
        G -= G.mean(axis=1, keepdims=True)              # correlation of the shapes: stroke weight and darkness
        G /= np.linalg.norm(G, axis=1, keepdims=True) + 1e-6      # drop out, the structure of the digit stays
        w = np.array([r["w"] for _, _, r in recs], np.float32)
        h = np.array([r["h"] for _, _, r in recs], np.float32)
        lab = np.array([r["ch"] for _, _, r in recs])
        lns = {ln.idx: ln for ln, _, _ in recs}
        order = {idx: n for n, idx in enumerate(lns)}
        alike = np.array([[a != b and self.same_style(lns[a], lns[b]) for b in lns] for a in lns])   # line x line
        row = np.array([order[ln.idx] for ln, _, _ in recs])
        size = ((np.abs(w[:, None] - w[None]) <= np.maximum(2, 0.15 * w[:, None]))
                & (np.abs(h[:, None] - h[None]) <= np.maximum(2, 0.12 * h[:, None])) & (row[:, None] != row[None]))
        near = size & alike[row][:, row]
        bad = set()
        for i, (ln, k, r) in enumerate(recs):
            if ln.idx in bad:
                continue
            sim = G @ G[i]
            # first against lines of the same style; a line that is alone in its style (a bold total) is
            # judged against every line of its size, where only a clear difference counts
            for pool, margin in ((near[i], 0.12), (size[i], 0.25)):
                score = {}
                for d in DIGITS + LOOKALIKES:
                    v = np.sort(sim[pool & (lab == d)])[::-1][:3]
                    if len(v):
                        score[d] = float(v.mean())
                own = score.get(r["ch"])
                if own is not None:
                    break
            rivals = [v for d, v in score.items() if d != r["ch"] and d in DIGITS]
            if own is not None and rivals and max(rivals) > own + margin:
                bad.add(ln.idx)
                if self.verbose:
                    print(f"digit doubt: {ln.text!r} char {k} read {r['ch']!r} {own:.2f}; other digits score",
                          {d: round(v, 2) for d, v in score.items() if d != r["ch"]})
            if ln.idx not in bad and r["ch"] in DIGITS:
                g = ln.map[k]
                if any(self.shape_score(ln, g, ln.font, d) > r["fit"] + 0.08 for d in DIGITS if d != r["ch"]):
                    bad.add(ln.idx)
        return bad

    @staticmethod
    def glyph_sim(a, b):
        """Overlap of two letter shapes (1 = identical)."""
        if abs(a["w"] - b["w"]) > max(2, 0.15 * a["w"]) or abs(a["h"] - b["h"]) > max(2, 0.12 * a["h"]):
            return 0.0
        A = a["obs"]
        Bm = resize(b["obs"], A.shape[0], A.shape[1])
        return float(np.minimum(A, Bm).sum() / (np.maximum(A, Bm).sum() + 1e-6))

    def _usual_sim(self):
        """How alike two prints of one letter look on this page when they stand in one line (so in one style
        for sure). What 'the same letter shape' means differs between a sharp picture and a rough scan."""
        if self._usim is None:
            v = []
            for g in self.line_glyphs.values():
                by = {}
                for r in g.values():
                    if r["clean"] and r["w"] * r["h"] >= 30:
                        by.setdefault(r["ch"], []).append(r)
                v += [self.glyph_sim(a, b) for rs in by.values() for i, a in enumerate(rs[:3]) for b in rs[i + 1:3]]
            self._usim = min(0.92, float(np.median(v))) if len(v) >= 5 else 0.85
        return self._usim

    def _kin(self, la, lb):
        """What the letters that two lines both have tell about the lines. None when they share no letter, else
        sim: how alike the same letters look (1 = identical);  n: how many letters they share;
        wt, hy: how much heavier (stroke width) and taller line la prints them than line lb, as ratios;
        dw: how many pixels wider (a heavier cut of a typeface adds much the same width to every letter);
        dy: how much lower la puts them than lb, in pixels, each measured from its own line's baseline;
        pairs: the letters themselves, (la's, lb's)."""
        key = (la.idx, lb.idx)
        if key not in self._kcache:
            A, B = {}, {}
            for d, ln in ((A, la), (B, lb)):
                for r in self.line_glyphs.get(ln.idx, {}).values():
                    if r["clean"] and r["w"] * r["h"] >= 30 and r["ch"].isalnum():
                        d.setdefault(r["ch"], []).append(r)
            rows = []
            for ch in sorted(set(A) & set(B)):
                v, a, b = max(((self.glyph_sim(x, y), x, y) for x in A[ch][:3] for y in B[ch][:3]), key=lambda t: t[0])
                rows.append((v, a["sw"] / b["sw"], self._span(a)[1] - self._span(b)[1], a["h"] / b["h"],
                             a["ey"] * a["Sh"] + self._span(a)[2] - b["ey"] * b["Sh"] - self._span(b)[2], a, b))
            med = lambda i: float(np.median([r[i] for r in rows]))
            self._kcache[key] = None if not rows else {
                "sim": med(0), "n": len(rows), "wt": med(1), "dw": med(2), "hy": med(3), "dy": med(4),
                "pairs": [(r[5], r[6]) for r in rows]}
        return self._kcache[key]

    def same_style(self, la, lb):
        """Same typeface, weight, colour: letters can be exchanged between these two lines.
        The page decides wherever it can. The weight is the stroke width measured on the ink itself. The
        typeface is judged on the letters both lines have: when those look the same the lines are one
        typeface whatever fonts they were matched to, and when they clearly do not, they are not. Only lines
        that share no letter are judged by the font they were matched to."""
        if la.idx == lb.idx:
            return True
        if float(np.abs(la.ink - lb.ink).max()) > 0.1 or float(np.abs(la.bg - lb.bg).max()) > 0.1:
            return False
        wa, wb = getattr(la, "sw", None), getattr(lb, "sw", None)
        if wa and wb:
            if abs(math.log(wa / wb)) > WEIGHT_TOL:
                return False
        elif abs(math.log(la.stroke / lb.stroke)) > 0.22:
            return False
        k = self._kin(la, lb)
        if k:
            usual = self._usual_sim()
            if k["sim"] >= usual - 0.05:
                return True
            if k["sim"] < usual - 0.10 and k["n"] >= 2:
                return False
        if la.font.name != lb.font.name:
            return False
        return not (la.font_score > 0 and lb.font_score > 0 and abs(la.font_score - lb.font_score) > 0.08)

    def pick(self, ln, ch, nth=0, allow_own=True, exclude=(), solo=False):
        """Best real letter shape on the page for `ch` in the style of line `ln` (or None)."""
        key = (ln.idx, ch, nth, allow_own, tuple(exclude), solo)
        if key not in self._pcache:
            self._pcache[key] = self._pick(ln, ch, nth, allow_own, exclude, solo)
        return self._pcache[key]

    def _pick(self, ln, ch, nth, allow_own, exclude, solo):
        ink = ln.font.metrics(ch)[1]
        if ink is None:
            return None
        hexp = (ink[3] - ink[2]) * ln.Sh
        cands = []
        for e in self.lib.get(ch, []):
            if e["line"] in exclude or (e["line"] == ln.idx and not allow_own):
                continue
            if e["line"] != ln.idx and not (self.same_style(ln, self.by_idx[e["line"]])
                                            and self._same_size(ln, self.by_idx[e["line"]], e, hexp)):
                continue
            cands.append(e)
        if not cands:           # nothing in this style: a letter of another weight, made as heavy as this line
            return self._borrow(ln, ch, exclude, solo, hexp)
        dist = lambda e: abs(self.by_idx[e["line"]].bbox[1] - ln.bbox[1])
        cands = sorted(cands, key=dist)[:24]
        scored = []
        for e in cands:      # the most typical shape wins: a mislabelled or damaged letter is an outlier
            typ = float(np.mean([self.glyph_sim(e, o) for o in cands if o is not e])) if len(cands) >= 3 else 0.7
            scored.append((typ + (0.05 if e["clean"] else -0.1) + (0.15 if e["line"] == ln.idx else 0.0)
                           - (0.3 if e["solo"] != solo else 0.0) - 0.00003 * dist(e), e["line"], e["k"], e))
        scored.sort(reverse=True)
        top = scored[:4]
        e = top[nth % len(top)][-1]
        lb = self.by_idx[e["line"]]
        if lb.font.name != ln.font.name:        # matched to another font: its pen and baseline are counted differently
            k = self._kin(ln, lb)
            e = dict(e, dy=k["dy"] if k else 0.0)
        return e

    def _same_size(self, ln, lb, e, hexp):
        """Is letter `e` of line lb as tall as line ln prints that letter?"""
        k = self._kin(ln, lb)
        if k:                                   # the letters both lines have are as tall in one as in the other
            return abs(k["hy"] - 1) <= max(0.04, 1.0 / e["h"])
        return ln.font.name == lb.font.name and abs(e["h"] - hexp) <= max(1.0, 0.04 * hexp)

    def _ink(self, rec, pad=0):
        """A letter record's ink with the soft rim around it: (darkness per colour, the same as grey levels)."""
        m = rec["halo"] | rec["own"] if "halo" in rec else (dilate(rec["own"], 2) & ~dilate(rec["others"], 1)) | rec["own"]
        D = np.where(m[..., None], rec["bg"] - rec["patch"], 0).astype(np.float32)
        if pad:
            D = np.pad(D, ((pad, pad), (pad, pad), (0, 0)))
        return D, np.clip((D / np.maximum(rec["bg"] - rec["ink"], 0.05)).mean(axis=2), 0, 1)

    def _span(self, rec):
        """A letter of the page measured to a fraction of a pixel: (how tall its ink is, how wide, how far
        below the last row that counts as ink it really ends)."""
        key = ("span", rec["line"], rec["k"])
        if key not in self._made:
            x = extent(self._ink(rec, 1)[1])
            self._made[key] = (float(rec["h"]), float(rec["w"]), 0.0) if x is None else \
                (x[1] - x[0], x[3] - x[2], x[1] - 1 - rec["oy"])
        return self._made[key]

    def _reweigh(self, e, wt, dw=None, hy=1.0, shift=(0.0, 0.0)):
        """Letter record `e` of the page printed wt times as heavy (stroke width), hy times as tall and dw
        pixels wider (None: as wide as the heavier strokes make it), and moved right and down by `shift`,
        a fraction of a pixel. The ink stays the scan's own: its grey levels are pushed outwards, or
        inwards, by a fraction of a pixel. -> a new record, or None."""
        key = (e["line"], e["k"], round(wt, 3), None if dw is None else round(dw, 2), round(hy, 3), shift)
        if key in self._made:
            return self._made[key]
        P = 4
        D, c0 = self._ink(e, P)
        gain = 1.0 / np.maximum(e["bg"] - e["ink"], 0.05)
        cover = lambda d_: np.clip((d_ * gain).mean(axis=2), 0, 1)
        goal = stroke_width(c0) * wt
        b, cx, h, w = e["oy"] + P, e["ox"] + P + 0.5 * e["w"], float(e["h"]), float(e["w"])

        fit = [1.0, 1.0, 0.0]                   # corrections found below: taller, wider, lower

        def make(a, d, g=1.0):
            fy = max(0.5, fit[0] * (h * hy - 2 * d) / h)
            fx = fit[1] if dw is None else max(0.5, fit[1] * (w + dw - 2 * d) / w)
            out = thicken(stretch(a, fy, fx, b, cx), d)
            if abs(fit[2] + shift[1]) > 0.01 or abs(shift[0]) > 0.01:
                out = nudge(out, -shift[0], -fit[2] - shift[1])
            if g > 1.01:                        # moving grey levels softens them a little: back to the edges it had
                k = gain if a.ndim == 3 else 1.0
                out = np.clip(0.5 + g * (out * k - 0.5), 0, 1) / k
            return out

        def find(g):                            # how far the strokes must move for the wanted weight
            lo, hi = -2.0, 3.0
            for _ in range(12):
                d = 0.5 * (lo + hi)
                if stroke_width(make(c0, d, g)) < goal:
                    lo = d
                else:
                    hi = d
            return 0.5 * (lo + hi)
        d = find(1.0)
        g = min(3.0, edge_width(make(c0, d)) / max(edge_width(c0), 0.05))
        if g > 1.05:
            d = find(g)
        was = extent(c0)
        for _ in range(2 if was else 0):        # moving grey levels is not exact: measure what came out and
            now = extent(make(c0, d, g))        # correct it, so the letter is as tall and wide as asked and
            if now is None:                     # stands on the same line as before
                break
            fit[0] *= (was[1] - was[0]) * hy / max(now[1] - now[0], 1.0)
            if dw is not None:
                fit[1] *= max(was[3] - was[2] + dw, 1.0) / max(now[3] - now[2], 1.0)
            d = find(g)
            now = extent(make(c0, d, g))
            if now is not None:
                fit[2] += was[1] + shift[1] - now[1]
        Dn = make(D, d, g)
        c = cover(Dn)
        own = c > 0.5
        rec = None
        got = stroke_width(c) if own.any() else 0.0
        if got > 0 and abs(math.log(got / max(goal, 1e-6))) <= WEIGHT_TOL:    # else the wanted weight was out of reach
            ys, xs = np.nonzero(own)
            t, l = int(ys.min()), int(xs.min())
            rec = dict(e, patch=(e["bg"] - Dn).astype(np.float32), own=own, others=np.zeros(own.shape, bool),
                       ox=l, oy=int(ys.max()) + 1, w=int(xs.max()) + 1 - l, h=int(ys.max()) + 1 - t,
                       sw=stroke_width(c), weighed=True)
            rec.pop("halo", None)
            rec["obs"] = (c * dilate(own, 1))[t:rec["oy"], l:l + rec["w"]]
            rec["dy"] = 0.0
            rec["by"] = e["oy"] + P                     # it stands where the letter it was made from stood
            rec["how"] = (e, wt, dw, hy)
        self._made[key] = rec
        return rec

    def _borrow(self, ln, ch, exclude, solo, hexp):
        """The page has no `ch` in the style of line ln. Take one that it prints in another weight of the
        same typeface and make it as heavy as the letters of this line. The letters both lines have say how:
        how much heavier, wider and taller this line prints them. The same change is first tried on those
        letters, where the right answer is on the page; it is used only if that comes out at least as close
        as the matched font draws them. -> a record, or None (then the matched font draws the letter)."""
        if not getattr(ln, "sw", None):
            return None
        best = None
        for e in self.lib.get(ch, []):
            lb = self.by_idx[e["line"]]
            if (e["line"] in exclude or lb.idx == ln.idx or not e["clean"] or not getattr(lb, "sw", None)
                    or float(np.abs(ln.ink - lb.ink).max()) > 0.1 or float(np.abs(ln.bg - lb.bg).max()) > 0.1):
                continue
            k = self._kin_of_style(ln, lb)
            if k:
                if abs(k["hy"] - 1) > max(0.04, 1.0 / e["h"]):
                    continue
                if abs(e["h"] * k["hy"] - hexp) > max(1.5, 0.07 * hexp):    # the lines compared may not be the line this
                    continue                                                # letter stands in: it must come out the right height
                wt, dw, hy = k["wt"], k["dw"], k["hy"]
            elif family(ln.font.name) == family(lb.font.name) and abs(e["h"] - hexp) <= max(1.0, 0.04 * hexp):
                wt, dw, hy = ln.sw / lb.sw, None, 1.0
            else:
                continue
            if not WEIGHT_TOL < abs(math.log(wt)) <= 0.75:
                continue
            rank = (k["n"] if k else 0, e["fit"] - (0.3 if e["solo"] != solo else 0.0)
                    - 0.00003 * abs(lb.bbox[1] - ln.bbox[1]))
            if best is None or rank > best[0]:
                best = (rank, e, lb, k, wt, dw, hy)
        if best is None:
            return None
        _, e, lb, k, wt, dw, hy = best
        if k:                                   # the proof, on letters whose right answer is on the page
            mine, fonts = [], []
            for a, b in sorted(k["pairs"], key=lambda p: -p[0]["w"] * p[0]["h"])[:4]:
                made = self._reweigh(b, wt, dw, hy)
                mine.append(self.glyph_sim(a, made) if made else 0.0)
                drawn = self.synth(ln, a["ch"], 8.0, 8.0)
                if drawn is not None:
                    c = self._cover(drawn)
                    ys, xs = np.nonzero(drawn["own"])
                    sl = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
                    fonts.append(self.glyph_sim(a, {"w": sl[1].stop - sl[1].start, "h": sl[0].stop - sl[0].start, "obs": c[sl]}))
            if self.verbose:
                print(f"borrow {ch!r} for line {ln.idx} from line {lb.idx}: weight x{wt:.2f}, width {dw:+.1f} px; on the letters "
                      f"both lines have this gives {np.round(mine, 2).tolist()}, the font {ln.font.name} gives {np.round(fonts, 2).tolist()}")
            if (not mine or float(np.mean(mine)) < max(0.55, self._usual_sim() - 0.2)
                    or (fonts and float(np.mean(mine)) < float(np.mean(fonts)) - 0.03)):
                return None
        rec = self._reweigh(e, wt, dw, hy)
        if rec is not None:
            rec = dict(rec, dy=k["dy"] if k else 0.0)
        return rec

    def _kin_of_style(self, ln, lb):
        """What line ln has in common with the lines printed like lb: of those lines, the one that shares the
        most letters with ln speaks for all of them (a total in bold next to the same total in regular)."""
        best, via = self._kin(ln, lb), None
        for lr in self.lines:
            if lr.ok and lr.idx not in (ln.idx, lb.idx):
                k = self._kin(ln, lr)
                if k and (best is None or k["n"] > best["n"]) and self.same_style(lr, lb):
                    best, via = k, lr
        if via is not None:     # every line has its own baseline, found to a pixel or so: go on from that line to lb
            k = self._kin(via, lb)
            if k:
                best = dict(best, dy=best["dy"] + k["dy"])
        return best

    def _crisp(self):
        """Is this a picture of a digital page (flat paper, no scanner in between)? Then a new letter is
        drawn the way such a picture draws letters, not the way a scanner sees ink."""
        return self._look()["noise"] < 0.004

    def _edge(self, ln):
        """How soft the edges of this line's letters are (see edge_width)."""
        v = [edge_width(self._cover(r)) for r in self.line_glyphs.get(ln.idx, {}).values() if r["clean"] and r["w"] * r["h"] >= 30]
        return float(np.median(v)) if v else None

    def _font_sw(self, fm, ch):
        """Stroke width of a font's letter, in em (None if the font lacks it)."""
        key = (fm.name, ch)
        if key not in self._fsw:
            g = fm.shape(ch)
            self._fsw[key] = None if g is None else stroke_width(np.pad(g, 2)) / fm.BASE
        return self._fsw[key]

    def _goal(self, ln, ch):
        """How wide the strokes of `ch` must be, in pixels, to sit among the letters of this line. Every letter
        of the line is compared with the same letter of the matched font; the usual ratio says how heavy
        this line prints, and holds even where the font is only a look-alike of the real typeface."""
        f = self._font_sw(ln.font, ch)
        rs = []
        for r in self.line_glyphs.get(ln.idx, {}).values():
            if r["clean"] and r["w"] * r["h"] >= 30:
                g = self._font_sw(ln.font, r["ch"])
                if g:
                    rs.append(r["sw"] / g)
        return float(np.median(rs)) * f if rs and f else None

    # ---- 5. fallback for letters the page does not have: a scan simulator measured on this page
    @staticmethod
    def _depth(mask):
        """Signed pixel depth: 1,2,3 = ink (1 = edge), -1,-2 = paper next to ink, 0 = far paper."""
        dep = np.zeros(mask.shape, np.int8)
        cur = mask
        for k in (1, 2, 3):
            p = np.pad(cur, 1)
            er = p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
            dep[cur & ~er if k < 3 else cur] = k
            cur = er
        d1 = dilate(mask, 1)
        dep[d1 & ~mask] = -1
        dep[dilate(d1, 1) & ~d1] = -2
        return dep

    @staticmethod
    def _rough(mask):
        p = np.pad(mask, 1)
        er = p[1:-1, 1:-1] & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
        return float((mask & ~er).sum()) / max(float(mask.sum()), 1.0)

    def _shape(self, a, rho, eta, rng):
        """Ink mask from a clean render: blur, add edge irregularity, threshold to the page's stroke weight."""
        b = gauss(a, 0.6)
        if eta > 0:
            n = gauss(rng.standard_normal(a.shape).astype(np.float32), 0.7)
            b = b + eta * n / (float(n.std()) + 1e-6)
        target = rho * float(a.sum())
        lo, hi = 0.02, 0.98
        for _ in range(14):
            t = 0.5 * (lo + hi)
            if float((b > t).sum()) > target:
                lo = t
            else:
                hi = t
        m = (b > 0.5 * (lo + hi)) & dilate(a > 0.08, 1)
        p = np.pad(m, 1).astype(np.int8)
        nb = sum(p[1 + dy:p.shape[0] - 1 + dy, 1 + dx:p.shape[1] - 1 + dx]
                 for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dx or dy)
        return m & (nb >= 2)

    def calibrate(self, ln):
        """Measure on lines of the same style: stroke weight, edge irregularity, ink levels by depth."""
        key = (ln.font.name, round(ln.stroke, 2), tuple(np.round(ln.ink, 1)))
        if key in self._cal:
            return self._cal[key]
        fm = ln.font
        recs = [r for v in self.lib.values() for r in v if r["clean"] and r["fit"] > 0.8 and r["w"] >= 5 and r["h"] >= 8
                and self.same_style(ln, self.by_idx[r["line"]]) and abs(math.log(r["Sh"] / ln.Sh)) < 0.1]
        recs = recs[::max(1, len(recs) // 100)]
        cal = {"rho": 1.0, "eta": 0.0, "levels": {}, "n": len(recs)}
        if len(recs) >= 5:
            rho, levels, rough = [], {k: [] for k in (-2, -1, 1, 2, 3)}, []
            for r in recs:
                tpl, _ = self._template(fm, r["ch"], r["h"], r["w"])
                rho.append(float(r["own"].sum()) / max(float(tpl.sum()), 1.0))
                dep = self._depth(r["own"])
                dep[dilate(r["others"], 2)] = 0
                dk = ((r["bg"] - r["patch"]) / np.maximum(r["bg"] - r["ink"], 0.05)).mean(axis=2)
                for k in levels:
                    levels[k].append(dk[dep == k])
                rough.append(self._rough(r["own"]))
            cal["rho"] = float(np.median(rho))
            cal["levels"] = {k: np.sort(np.concatenate(v)) for k, v in levels.items() if sum(len(x) for x in v)}
            byc = {}
            for r in recs:
                byc.setdefault(r["ch"], []).append(r)
            real = [self.glyph_sim(x, y) for v in byc.values() for i, x in enumerate(v[:4]) for y in v[i + 1:4]]
            real = [v for v in real if v > 0]
            target = float(np.median(real)) if real else 0.7
            rng = np.random.default_rng(7)
            cal["eta"], cal["real_sim"], cal["synth_sim"] = 0.0, target, None
            for eta in (0.0, 0.04, 0.08, 0.12, 0.16, 0.2):
                sims = []
                for r in recs[:50]:
                    a_, _, _ = fm.render(r["ch"], r["Sh"], pad=4)
                    m = self._shape(a_, cal["rho"], eta, rng)
                    ys, xs = np.nonzero(m)
                    if not len(xs):
                        continue
                    o = m[ys.min():ys.max() + 1, xs.min():xs.max() + 1].astype(np.float32)
                    v = self.glyph_sim(r, {"w": o.shape[1], "h": o.shape[0], "obs": o})
                    if v > 0:
                        sims.append(v)
                med = float(np.median(sims)) if sims else 0.0
                if eta == 0.0:
                    cal["synth_sim"] = med
                if eta > 0 and med < target - 0.02:
                    break
                cal["eta"] = eta
        self._cal[key] = cal
        return cal

    def synth(self, ln, ch, pen_x, base_y, degrade=True, seed=0):
        """Font-rendered letter as a patch record placed for pen_x / base_y (crop coords)."""
        fm = ln.font
        fx, fy = pen_x - math.floor(pen_x), base_y - math.floor(base_y)
        a, ox, oy = fm.render(ch, ln.Sh, pad=5, fx=fx, fy=fy)
        rec = {"bg": ln.bg, "ink": ln.ink, "others": np.zeros(a.shape, bool),
               "x0": int(math.floor(pen_x)) - int(math.floor(ox)), "y0": int(math.floor(base_y)) - int(math.floor(oy))}
        if not degrade:
            rec["own"] = a > 0.5
            rec["patch"] = (ln.bg[None, None, :] - a[..., None] * (ln.bg - ln.ink)[None, None, :]).astype(np.float32)
            return rec if rec["own"].any() else None
        if self._crisp():
            # a picture of a digital page: the font's own smooth outline, its edges as soft as this line's
            # letters, its strokes as wide as theirs
            soft, goal = self._edge(ln), self._goal(ln, ch)
            sig = 0.0
            if soft and edge_width(a) < soft:
                lo, hi = 0.0, 2.0
                for _ in range(10):
                    sig = 0.5 * (lo + hi)
                    if edge_width(gauss(a, sig)) < soft:
                        lo = sig
                    else:
                        hi = sig
            c = gauss(a, sig)
            if goal:
                lo, hi = -1.5, 2.5
                for _ in range(12):
                    d = 0.5 * (lo + hi)
                    if stroke_width(gauss(thicken(a, d), sig)) < goal:
                        lo = d
                    else:
                        hi = d
                c = gauss(thicken(a, 0.5 * (lo + hi)), sig)
            c = np.clip(c, 0, 1).astype(np.float32)
            rec["own"] = c > 0.5
            rec["patch"] = (ln.bg[None, None, :] - c[..., None] * (ln.bg - ln.ink)[None, None, :]).astype(np.float32)
            return rec if rec["own"].any() else None
        cal = self.calibrate(ln)

        def draw(rho):
            rng = np.random.default_rng(1000 + seed)
            own = self._shape(a, rho, cal["eta"], rng)
            dep = self._depth(own)
            # blotchy ink like the scan: a smooth random field picks, per depth, a level seen on the page at that depth
            f = gauss(rng.standard_normal(a.shape).astype(np.float32), 1.3)
            u = np.empty(f.size)
            u[np.argsort(f.ravel())] = (np.arange(f.size) + 0.5) / f.size
            u = u.reshape(f.shape)
            dk = np.zeros(a.shape, np.float32)
            for k, vals in cal["levels"].items():
                sel = dep == k
                if sel.any() and len(vals):
                    dk[sel] = vals[np.minimum((u[sel] * len(vals)).astype(int), len(vals) - 1)]
            if not cal["levels"]:
                dk = own.astype(np.float32)
            return own, dk
        own, dk = draw(cal["rho"])
        goal = self._goal(ln, ch)               # as heavy as the letters beside it, whatever the font's own weight
        if goal and own.any() and abs(math.log(max(stroke_width(np.clip(dk, 0, 1)), 1e-3) / goal)) > 0.04:
            lo, hi = 0.35 * cal["rho"], 3.0 * cal["rho"]
            for _ in range(10):
                mid = math.sqrt(lo * hi)
                o2, d2 = draw(mid)
                if not o2.any() or stroke_width(np.clip(d2, 0, 1)) < goal:
                    lo = mid
                else:
                    hi = mid
            o2, d2 = draw(math.sqrt(lo * hi))
            if o2.any():
                own, dk = o2, d2
        if not own.any():
            return None
        rec["own"] = own
        rec["patch"] = (ln.bg[None, None, :] - dk[..., None] * (ln.bg - ln.ink)[None, None, :]).astype(np.float32)
        return rec

    # ---- 6. editing
    def _erase(self, ln, ks):
        """Remove the given letters from the output: paper is rebuilt from the paper around them."""
        H, W = ln.mask.shape
        er = np.zeros((H, W), bool)
        keep = ln.foreign.copy()
        for k, g in ln.map.items():
            (er if k in ks else keep)[g["ys"], g["xs"]] = True
        mapped = np.zeros((H, W), bool)
        for g in ln.map.values():
            mapped[g["ys"], g["xs"]] = True
        keep |= ln.mask & ~mapped & ~er
        if not er.any():
            return
        # a letter's ink fades into the paper over a few pixels: take the whole fade, never a neighbour's
        de, dk = steps(er, ln.R), steps(keep, ln.R)
        er = ((de <= 2) | ((de <= ln.R) & (ln.d > ln.tau))) & (de < dk) & (dk > 1)
        if not er.any():
            return
        roi = self.out[ln.Y0:ln.Y0 + H, ln.X0:ln.X0 + W]
        self.ink_clear[ln.Y0:ln.Y0 + H, ln.X0:ln.X0 + W] |= er
        self.ink_set[ln.Y0:ln.Y0 + H, ln.X0:ln.X0 + W] &= ~er
        if self.paper is not None:                 # layered scan: the paper under the letters is known
            roi[er] = self.paper[ln.Y0:ln.Y0 + H, ln.X0:ln.X0 + W][er]
            return
        clean = ~dilate(ln.mask | ln.foreign, 3) & (ln.d <= ln.tau)       # paper with no trace of ink
        low, cnt = box_mean(ln.crop.astype(np.float64), clean, max(6, ln.lh))
        low = np.where(cnt[..., None] > 0, low, ln.bg[None, None, :])
        resid = (ln.crop - low) * clean[..., None]                         # the paper's own grain
        fill = low.copy()
        for x in np.nonzero(er.any(axis=0))[0]:
            vr = np.nonzero(clean[:, x])[0]
            if len(vr) >= 3:                       # carry the grain of this column's clean rows through the gap
                rows = np.nonzero(er[:, x])[0]
                j = rows % (2 * len(vr))
                fill[rows, x] += resid[vr[np.where(j >= len(vr), 2 * len(vr) - 1 - j, j)], x]
        roi[er] = np.clip(fill[er], 0, 1).astype(np.float32)

    def _paste(self, rec, x0, y0, ln):
        """Blend a letter patch into the output at integer position (x0, y0) of its top-left."""
        patch, own, others = rec["patch"], rec["own"], rec["others"]
        m = rec["halo"] | own if "halo" in rec else (dilate(own, 2) & ~dilate(others, 1)) | own
        h, w = own.shape
        ya, xa = max(0, -y0), max(0, -x0)
        yb, xb = min(h, self.H - y0), min(w, self.W - x0)
        if yb <= ya or xb <= xa:
            return
        gain = np.clip((ln.bg - ln.ink) / np.maximum(rec["bg"] - rec["ink"], 0.05), 0.7, 1.4)
        adj = ln.bg[None, None, :] - (rec["bg"][None, None, :] - patch[ya:yb, xa:xb]) * gain[None, None, :]
        reg = self.out[y0 + ya:y0 + yb, x0 + xa:x0 + xb]
        mm = m[ya:yb, xa:xb][..., None]
        reg[:] = np.where(mm, np.minimum(reg, np.clip(adj, 0, 1)), reg)
        self.ink_set[y0 + ya:y0 + yb, x0 + xa:x0 + xb] |= own[ya:yb, xa:xb]

    def _plan(self, ln, new, mode="real"):
        """Where every letter of the new text goes and what happens to the old ones. Changes nothing.
        -> (items, erase): items = [(char, pen x, source, stands alone)], erase = old letters to remove."""
        old, fm, S = ln.text, ln.font, ln.S
        adv = lambda c: fm.metrics(c)[0] * S
        items = []
        solo = lambda t, j: (j == 0 or t[j - 1].isspace()) and (j + 1 >= len(t) or t[j + 1].isspace())
        if mode != "real":
            if new != old:
                raise ValueError("test modes redraw the existing text")
            items = [(c, ln.penx[k], ("new",), solo(old, k)) for k, c in enumerate(old)]
            return items, set(ln.map)
        erase, x, delta = set(), ln.penx[0], 0
        ops = difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
        for n_op, (tag, i1, i2, j1, j2) in enumerate(ops):
            if tag == "equal":
                if n_op == 0:
                    delta = 0
                else:       # keep the original gap in front of this run (tabs, wide spaces)
                    gap = ln.penx[i1] - (ln.penx[i1 - 1] + adv(old[i1 - 1])) if i1 > 0 else 0.0
                    delta = int(round(x + gap - ln.penx[i1]))
                for i in range(i1, i2):
                    if delta == 0:
                        items.append((old[i], ln.penx[i], ("keep", i), False))
                    else:
                        items.append((old[i], ln.penx[i] + delta, ("move", i, delta), False))
                        erase.add(i)
                x = ln.penx[i2 - 1] + delta + adv(old[i2 - 1])
            else:
                erase.update(range(i1, i2))
                if tag == "replace" and i1 < len(old):
                    x = ln.penx[i1] + delta
                for j in range(j1, j2):     # ("new", the old letter whose place it takes, if it takes one)
                    items.append((new[j], x, ("new", i1 + j - j1 if tag == "replace" and i2 - i1 == j2 - j1 else None), solo(new, j)))
                    x += adv(new[j])
        return items, erase & set(ln.map)

    def _font_cx(self, fm, ch):
        """Where the middle of a font's letter lies (its ink's centre of gravity), from the pen, in em."""
        key = (fm.name, ch, "cx")
        if key not in self._fsw:
            g, ink = fm.shape(ch), fm.metrics(ch)[1]
            self._fsw[key] = None if g is None or ink is None else \
                ink[0] + float((g * (np.arange(g.shape[1]) + 0.5)[None, :]).sum() / max(float(g.sum()), 1e-6)) / fm.BASE
        return self._fsw[key]

    def _middle(self, rec):
        """Where the middle of a letter record lies (its ink's centre of gravity), from the left of its patch."""
        c = self._cover(rec)
        return float((c * (np.arange(c.shape[1]) + 0.5)[None, :]).sum() / max(float(c.sum()), 1e-6))

    def _drift(self, ln, src):
        """A new letter that takes the place of one old letter (src = ("new", which)): how far that old letter
        really stands from where the matched font's spacing puts it, in pixels. The spacing is fitted to whole
        words, a look-alike font spaces a little differently, and print wanders; the new letter goes where
        the old one stood. Middles are centres of gravity of the ink, so this is exact to a fraction of a pixel."""
        k = src[1] if len(src) > 1 else None
        rec = self.line_glyphs.get(ln.idx, {}).get(k) if k is not None else None
        fc = self._font_cx(ln.font, ln.text[k]) if rec is not None else None
        if rec is None or not rec["clean"] or fc is None:
            return 0.0
        return ln.map[k]["l"] - rec["ox"] + self._middle(rec) - (ln.penx[k] + fc * ln.S)

    def _drift_known(self, ln, src):
        """Whether the letter this one replaces was found cleanly, so that its place can be measured."""
        k = src[1] if len(src) > 1 else None
        rec = self.line_glyphs.get(ln.idx, {}).get(k) if k is not None else None
        return rec is not None and bool(rec["clean"]) and self._font_cx(ln.font, ln.text[k]) is not None

    def _resolve(self, ln, items, mode="real", exclude=()):
        """Decide where each letter comes from. -> [(char, pen, source, alone, kind, record)], kind is
        keep | move | page (a real letter of this page) | sim (simulated) | none (cannot be drawn)."""
        out, seen = [], {}
        for ch, pen, src, alone in items:
            if ch.isspace():
                continue
            if src[0] == "keep":
                out.append((ch, pen, src, alone, "keep", None))
                continue
            if src[0] == "move":
                rec = self.line_glyphs[ln.idx].get(src[1])
                if rec is not None:
                    out.append((ch, pen, src, alone, "move", rec))
                    continue
            n = seen.get(ch, 0)
            seen[ch] = n + 1
            e = None
            if mode in ("real", "rebuild"):
                e = self.pick(ln, ch, nth=n, allow_own=(mode == "real"), exclude=exclude, solo=alone)
            if e is not None:
                out.append((ch, pen, src, alone, "page", e))
            elif ln.font.metrics(ch)[1] is None:
                out.append((ch, pen, src, alone, "none", None))
            else:
                out.append((ch, pen, src, alone, "sim", None))
        return out

    def _fit(self, ln, items):
        """None when the new text has room, else what it runs into."""
        right = None
        for ch, pen, _, _ in items:
            ink = ln.font.metrics(ch)[1]
            if ink is not None:
                right = max(pen + ink[1] * ln.S, -1e9 if right is None else right)
        if right is None or not ln.map:
            return None
        old_r = max(g["r"] for g in ln.map.values())
        if right <= old_r + 1:
            return None
        x0, x1 = ln.X0 + old_r + 2, ln.X0 + int(math.ceil(right)) + 1 + int(0.15 * ln.Sh)
        if x1 > self.W:
            return "runs past the edge of the page"
        yb = ln.Y0 + ln.base0 + ln.slope * old_r
        band = self.rgb[max(0, int(yb - 0.75 * ln.Sh)):min(self.H, int(yb + 0.25 * ln.Sh) + 1), x0:x1]
        if band.size and int((((ln.bg - band).max(axis=2) / ln.ref) > 0.5).sum()) >= 3:
            return "runs into what is printed next to it"
        return None

    def preview(self, idx, new, deep=False):
        """What an edit would do, without doing it: which letters are real, simulated or impossible.
        deep: for handwriting, really put together the words that are not on the page (slower)."""
        if self.hand and idx in self.hand.lines:
            return self.hand.preview(idx, new, deep) if self.hand.editable(idx) else {"ok": False}
        ln = self.by_idx.get(idx)
        if ln is None or not ln.ok:
            return {"ok": False}
        items, _ = self._plan(ln, new)
        res = self._resolve(ln, items)
        kinds = [r[4] for r in res]
        weighed = sorted({r[0] for r in res if r[4] == "page" and r[5].get("weighed")})
        return {"ok": True, "kept": kinds.count("keep"), "moved": kinds.count("move"),
                "page": sum(1 for r in res if r[4] == "page" and not r[5].get("weighed")), "weighed": weighed,
                "simulated": sorted({r[0] for r in res if r[4] == "sim"}),
                "unavailable": sorted({r[0] for r in res if r[4] == "none"}),
                "unsure": sorted({ln.text[k] for k in ln.unsure}),
                "fit": self._fit(ln, items)}

    def edit(self, idx, new, mode="real", exclude=()):
        """Replace the text of line `idx`.
        mode 'real'    : normal edit. Untouched letters are not modified at all.
        mode 'rebuild' : redraw every letter from OTHER lines only (honest test against the original).
        mode 'font'    : redraw every letter from the matched font, degraded to match the scan.
        mode 'plain'   : redraw every letter from the matched font with no matching (the naive way).
        Returns a report: one (letter, source) entry per letter."""
        if self.hand and self.hand.editable(idx):
            return self.hand.edit(idx, new, "real" if mode == "real" else "rebuild")
        ln = self.by_idx.get(idx)
        if ln is None or not ln.ok:
            raise ValueError("this line could not be analysed reliably, so it cannot be edited")
        items, erase = self._plan(ln, new, mode)
        fit = self._fit(ln, items) if mode == "real" else None
        if fit:                 # it would be printed over its neighbours: nothing outside this line may change
            raise ValueError("the new text is longer than the free space: it " + fit)
        res = self._resolve(ln, items, mode, exclude)
        pad = 2 * int(math.ceil(ln.lh))
        y0, y1 = max(0, ln.Y0 - pad), min(self.H, ln.Y0 + ln.mask.shape[0] + pad)
        before = self.out[y0:y1].copy(), self.ink_set[y0:y1].copy(), self.ink_clear[y0:y1].copy()
        try:
            return self._draw(ln, res, erase, mode)
        except Exception:       # never leave a line half erased
            self.out[y0:y1], self.ink_set[y0:y1], self.ink_clear[y0:y1] = before
            raise

    def _draw(self, ln, res, erase, mode):
        self._erase(ln, erase)
        report = []
        for n, (ch, pen, src, alone, kind, e) in enumerate(res):
            if kind == "keep":
                report.append((ch, "untouched"))
            elif kind == "move":
                g = ln.map[src[1]]
                dy = int(round(ln.slope * src[2]))
                self._paste(e, ln.X0 + g["l"] - e["ox"] + src[2], ln.Y0 + g["b"] - e["oy"] + dy, ln)
                report.append((ch, "moved"))
            elif kind == "page":
                ex, ey = self.offs.get((ch, e["font"], alone)) or self.offs.get((ch, e["font"], not alone)) or (e["ex"], e["ey"])
                slip = self._drift(ln, src) if mode == "real" else 0.0
                if "dy" in e:   # from a line matched to another font, or made heavier: its own measure of where a
                    # letter starts does not apply here, so its middle goes where this line's font puts that letter's
                    left = pen + slip + self._font_cx(ln.font, ch) * ln.S - self._middle(e) + e["ox"]
                    bottom = ln.base0 + ln.slope * (left + e["w"] / 2) + e["ey"] * e["Sh"] + e["dy"]
                    if "how" in e:      # a letter that is made anyway is made for the exact place, not the nearest pixel
                        fx = left - e["ox"] - round(left - e["ox"])
                        fy = bottom - e["by"] - round(bottom - e["by"])
                        if max(abs(fx), abs(fy)) > 0.12:
                            e2 = self._reweigh(*e["how"], shift=(round(4 * fx) / 4, round(4 * fy) / 4))
                            if e2 is not None:
                                e = dict(e2, ox=e["ox"], by=e["by"], line=e["line"])
                else:
                    left, fc = pen + ex * ln.S, self._font_cx(ln.font, ch)
                    if mode == "real" and src[1] is not None and fc is not None and self._drift_known(ln, src):
                        # it takes the place of one letter: its middle goes where that letter's middle stood (moved
                        # by what the font says the two differ). The spacing is fitted to whole words and is a
                        # fraction of a pixel off at any one letter, more with a look-alike font
                        left = pen + slip + fc * ln.S - self._middle(e) + e["ox"]
                    bottom = ln.base0 + ln.slope * (left + e["w"] / 2) + ey * ln.Sh
                self._paste(e, ln.X0 + int(round(left - e["ox"])), ln.Y0 + int(round(bottom - e.get("by", e["oy"]))), ln)
                report.append((ch, "own letter" if e["line"] == ln.idx else f"page letter from line {e['line']}"
                               + (", weight matched to this line" if e.get("weighed") else "")))
            elif kind == "none":
                report.append((ch, "MISSING: no such letter on the page or in the font"))
            else:
                base = ln.base0 + ln.slope * (pen + 0.3 * ln.S)
                rec = self.synth(ln, ch, pen + (self._drift(ln, src) if mode == "real" else 0.0), base,
                                 degrade=(mode != "plain"), seed=n + 31 * ln.idx)
                if rec is not None:
                    self._paste(rec, ln.X0 + rec["x0"], ln.Y0 + rec["y0"], ln)
                report.append((ch, "font render" + ("" if mode == "plain" else " matched to scan")))
        return report

    # ---- 7. a picture of ink put on the page (a signature the user adds)
    def _look(self):
        """What ink looks like on this scan: paper colour, the colour black comes out as, how soft edges are,
        how much the sensor noise is. Measured on the printed lines; plain defaults when there are none."""
        if getattr(self, "_look_", None) is None:
            good = [l for l in self.lines if l.ok] or self.lines
            if good:
                paper = np.median([l.bg for l in good], axis=0)
                black = np.median([l.ink for l in good], axis=0)
            else:
                flat = self.rgb.reshape(-1, 3)[::max(1, self.H * self.W // 200000)]
                paper, black = np.percentile(flat, 90, axis=0), np.percentile(flat, 1, axis=0)
            edge = []
            for l in sorted(good, key=lambda l: -len(l.text))[:6]:
                lv = self.calibrate(l)["levels"] if l.ok else {}
                core = lv.get(3, lv.get(2))
                if core is not None and len(core) and 1 in lv and len(lv[1]):
                    edge.append(float(np.median(lv[1])) / max(float(np.median(core)), 0.05))
            soft = 0.7
            if edge:            # a step edge blurred by sigma reads Phi(0.5 / sigma) half a pixel inside the ink
                q = min(0.98, max(0.55, float(np.median(edge))))
                lo, hi = 0.2, 3.0
                for _ in range(30):
                    mid = 0.5 * (lo + hi)
                    if 0.5 * (1 + math.erf(0.5 / mid / math.sqrt(2))) > q:
                        lo = mid
                    else:
                        hi = mid
                soft = 0.5 * (lo + hi)
            g = self.rgb.mean(axis=2)[::3, ::3]
            near_paper = g[g > float(paper.mean()) - 0.08]
            noise = float(np.median(np.abs(near_paper - np.median(near_paper)))) * 1.4826 if near_paper.size > 50 else 0.0
            thin = self.rgb[::5, ::5]
            grey = float(np.abs(thin - thin.mean(axis=2, keepdims=True)).max()) < 0.03       # no colour anywhere
            self._look_ = {"paper": paper.astype(np.float32), "black": black.astype(np.float32), "soft": soft,
                           "noise": min(noise, 0.05), "grey": grey}
        return self._look_

    def stamp(self, rgba, cx, cy, w, h, angle=0.0, seed=0, draw=True):
        """Put a picture of ink (rgba: HxWx4 float 0..1, transparent where there is no ink) on the page, centred
        at (cx, cy), w x h pixels of the scan grid, turned clockwise by `angle` degrees, so that it looks as
        if it had been scanned with the page: resampled by area like a sensor does, softened like this
        scan's edges, toned to this scan's black and paper, with this scan's noise.
        -> (ink amount 0..1 as 2-D array, ink colour, box on the page); with draw=False nothing is changed."""
        look = self._look()
        A = np.ascontiguousarray(rgba[..., 3], np.float32)
        if float(A.sum()) < 1.0:
            raise ValueError("the picture is empty")
        col = (rgba[..., :3] * A[..., None]).reshape(-1, 3).sum(axis=0) / float(A.sum())
        if look["grey"]:
            col = np.full(3, float(col.mean()))
        ink = look["black"] + col * (look["paper"] - look["black"])       # black -> this scan's black, white -> its paper
        tw, th = max(2, int(round(w))), max(2, int(round(h)))
        a = shrink(A, th, tw) if th <= A.shape[0] and tw <= A.shape[1] else resize(A, th, tw).astype(np.float32)
        a = np.pad(turn(a, angle), 3)
        rng = np.random.default_rng(4000 + seed)
        dk = np.clip(gauss(a, look["soft"]), 0, 1)
        blot = gauss(rng.standard_normal(a.shape).astype(np.float32), 1.3)
        dk = np.clip(dk * (1 + 0.1 * blot / (float(blot.std()) + 1e-6)), 0, 1).astype(np.float32)
        dk[dk < 0.03] = 0
        Hs, Ws = dk.shape
        x0, y0 = int(round(cx - Ws / 2)), int(round(cy - Hs / 2))
        xa, ya, xb, yb = max(0, -x0), max(0, -y0), min(Ws, self.W - x0), min(Hs, self.H - y0)
        if xb <= xa or yb <= ya:
            raise ValueError("the picture is outside the page")
        ys, xs = np.nonzero(dk[ya:yb, xa:xb])
        if not len(xs):
            raise ValueError("the picture is too small to show at this size")
        box = (x0 + xa + int(xs.min()), y0 + ya + int(ys.min()), x0 + xa + int(xs.max()) + 1, y0 + ya + int(ys.max()) + 1)
        if draw:
            d = dk[ya:yb, xa:xb, None]
            reg = self.out[y0 + ya:y0 + yb, x0 + xa:x0 + xb]
            grain = look["noise"] * rng.standard_normal(d.shape[:2]).astype(np.float32)[..., None]
            reg[:] = np.clip(reg * (1 - d) + (ink[None, None, :] + grain) * d, 0, 1)
            self.ink_set[y0 + ya:y0 + yb, x0 + xa:x0 + xb] |= dk[ya:yb, xa:xb] > 0.5
        return dk, ink, box

    def describe(self):
        """One entry per OCR line, editable or not, for the host's user interface (pixels of the scan grid)."""
        out = []
        for i, o in enumerate(self.ocr_lines):
            ln = self.by_idx.get(i)
            d = {"idx": i, "text": o["text"], "bbox": [float(v) for v in o["bbox"]], "ok": False,
                 "reason": self.skipped.get(i, "")}
            if ln is not None:
                d.update(font=ln.font.name, bold=bool(ln.font.bold), size=float(getattr(ln, "Sh", ln.lh)),
                         color=[float(v) for v in np.clip(ln.ink, 0, 1)], slope=float(ln.slope), ok=bool(ln.ok))
                if ln.ok:
                    d["origin"] = [float(ln.X0 + ln.penx[0]), float(ln.Y0 + ln.base0 + ln.slope * ln.penx[0])]
                elif i in self.doubt:
                    d["reason"] = self.doubt[i]
                elif any(not c.isspace() and ln.font.metrics(c)[1] is None for c in ln.text):
                    d["reason"] = "it contains a character that none of the matched fonts has"
                else:
                    d["reason"] = "its letters touch a ruled line, a stamp or each other, so they cannot be separated cleanly"
            if self.hand and i in self.hand.lines:
                d.update(hand=True, ok=self.hand.editable(i), font="", bold=False,
                         reason="" if self.hand.editable(i) else self.hand.why.get(i, "this handwriting could not be analysed reliably"))
            out.append(d)
        return out

    def line_box(self, idx):
        ln = self.by_idx[idx]
        H, W = ln.mask.shape
        return (ln.X0, ln.Y0, ln.X0 + W, ln.Y0 + H)

    def changed_box(self, idx, pad=2):
        """Pixel box around everything an edit of this line changed (None if nothing changed)."""
        if self.hand and idx in self.hand.lines:
            return self.hand.changed_box(idx, pad)
        ln = self.by_idx[idx]
        y0, y1 = ln.Y0, ln.Y0 + ln.mask.shape[0]
        diff = np.abs(self.out[y0:y1] - self.rgb[y0:y1]).max(axis=2) > 0
        ys, xs = np.nonzero(diff)
        if not len(xs):
            return None
        return (max(0, int(xs.min()) - pad), max(0, y0 + int(ys.min()) - pad),
                min(self.W, int(xs.max()) + 1 + pad), min(self.H, y0 + int(ys.max()) + 1 + pad))


def summarize(report):
    """Counts per source for an edit report, plus the letters that were simulated or could not be drawn."""
    c = {"untouched": 0, "moved": 0, "page": 0, "joined": 0, "simulated": [], "missing": [], "weighed": []}
    for ch, src in report:
        if src in ("untouched", "moved"):
            c[src] += 1
        elif src.startswith("pieces"):
            c["joined"] += 1
        elif src.startswith("MISSING"):
            c["missing"].append(ch)
        elif src.startswith("font"):
            c["simulated"].append(ch)
        elif "weight matched" in src:
            c["weighed"].append(ch)
        else:
            c["page"] += 1
    c["simulated"], c["missing"], c["weighed"] = sorted(set(c["simulated"])), sorted(set(c["missing"])), sorted(set(c["weighed"]))
    return c
