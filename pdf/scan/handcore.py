"""Handwriting on scanned pages. Shared by the desktop and the web editor (keep the two copies identical).

Printed text is edited letter by letter against a matched font (scancore.py). Handwriting has no font: every
word is a one-off drawing. So a handwritten line is edited from the writer's own strokes:

  1. lines are told apart: printed, handwritten, or part of a mark that is not text (a signature, initials,
     a stamp). Marks are never edited, nor is handwriting that touches one or sits next to a signature label,
     nor a handwritten line that is itself a signature the text reader happened to read as words
  2. a handwritten line is cut into its words. A new word is the same word taken from elsewhere on the page;
     numbers and block capitals, which are written letter by letter, are put together from the page's letters
  3. a word that is not on the page is put together from pieces of other words, joined where the pen runs
     along the baseline, and accepted only when the text reader reads the result as the intended word
  4. what is still missing can be written by a handwriting model when the host supplies one (desktop)

A word that is changed inside (one digit of a date, a letter added or taken out) is not replaced as a whole:
it is cut between its characters, only the changed ones are taken off and written anew by the same four
steps, and the rest of the word stays exactly as it was scanned.

Untouched words are not modified at all. Nothing here draws a font into handwriting."""
import difflib
import itertools
import math
import re

import numpy as np

import scancore as sc

SIGN_LABEL = re.compile(r"(?<!\w)(sign(ature|atures|ed|atory|atories)?|sig\.|initials?|sd/-?|seal(ed)?|stamp(ed)?|"
                        r"witness(ed|es)?|thumb\s+impression|"
                        r"(authori[sz]ed|approved|verified|checked|prepared|received|attested|certified|issued)\s+by|"
                        r"(yours\s+)?(sincerely|faithfully|truly)|(kind|best|warm)?\s*regards|"
                        r"for\s+and\s+on\s+behalf)(?!\w)", re.I)
FOR_LABEL = re.compile(r"^\s*For\s+(M/s\.?\s+)?[A-Z]")      # "For Acme Traders" over a signature
MARK_WHY = "it touches or belongs to a mark that is not text (a signature, initials or a stamp), and those are left alone"
LABEL_WHY = "it is written next to a signature label, and signatures are left alone"
SIGN_WHY = ("it stands where a signature goes (a short name set apart from the rest of the writing), "
            "and signatures are left alone")
NAME_WHY = ("it says nothing but a name or initials and stands where a signature goes (at the end of the writing, "
            "set apart from it, or to the right of it), and signatures are left alone")
LOCKED = "this line cannot be edited: "


TAILS = set("gjpqyf,;")
WIDTH = {**{c: 1.6 for c in "mwMW"}, **{c: 0.55 for c in "iljtfrI1.,;:'|!()/-"}}      # how wide letters are written


def _wide(c):
    return WIDTH.get(c, 1.2 if c.isupper() else 1.0)


def _norm(t):
    return "".join(t.split()).lower()


def only_name(text):
    """Does this line say nothing but a name or initials (a date may stand beside it)? 'Ramesh Kulkarni',
    'R. Kulkarni', 'RK 12/03/25', 'Dr Ramesh Kulkarni MD': every word begins with a capital letter."""
    toks = [t for t in text.split() if not re.fullmatch(r"[\d/.\-:,]*\d[\d/.\-:,]*", t)]
    if not 0 < len(toks) <= 5:
        return False
    for t in toks:
        core = t.strip(".,;:()-")
        if not core or not core[0].isupper() or not all(c.isalpha() or c in ".'-" for c in core):
            return False
    return True


def is_label(text):
    """Does this line of text say that a signature, initials or a stamp is next to it?"""
    return bool(SIGN_LABEL.search(text) or (len(text.split()) <= 5 and FOR_LABEL.search(text)))


class HandLine:
    pass


class _Parts(list):
    """The parts of a word that is changed inside, in writing order: [(record, offset along the line)]."""
    roles = ()          # per part: "stay" (the word's own ink) | "letters" | "pieces" | "model" (written anew)
    erase = ()          # the pieces of the old word that are taken off the page
    grow = 0.0          # how much longer the word becomes


def _tall(text):
    """Digits and capitals are all written to one height."""
    return bool(text) and all(c.isdigit() or c.isupper() for c in text)


def _inside(old, new, cuts):
    """How `old` becomes `new` when it can only be cut at the character positions `cuts` (0 and len(old)
    included). -> [("keep", a, b) | ("new", a, b, text)] in writing order: old[a:b] stays, or is replaced by
    text (a == b: text is put in between; text == "": old[a:b] is taken out). Two "new" never follow each other."""
    n, m = len(old), len(new)
    h = 0                                               # what both begin and end with stays where it is; only the
    while h < min(n, m) and old[h] == new[h]:           # middle is compared ("1111" -> "2111": the first 1, not
        h += 1                                          # a 2 put in front and the last 1 taken out)
    t = 0
    while t < min(n, m) - h and old[n - 1 - t] == new[m - 1 - t]:
        t += 1
    mid = difflib.SequenceMatcher(None, old[h:n - t], new[h:m - t], autojunk=False).get_opcodes()
    ops = ([("equal", 0, h, 0, h)] if h else []) + [(tag, i1 + h, i2 + h, j1 + h, j2 + h) for tag, i1, i2, j1, j2 in mid] \
        + ([("equal", n - t, n, m - t, m)] if t else [])

    def left(p):                                        # where in `new` the text before old position p ends
        if p == 0:
            return 0
        for tag, i1, i2, j1, j2 in ops:
            if i1 < p <= i2:
                return j1 + (p - i1) if tag == "equal" else j2
        return len(new)

    def right(p):                                       # where in `new` the text from old position p on begins
        if p == n:
            return len(new)
        for tag, i1, i2, j1, j2 in ops:
            if i1 <= p < i2:
                return j1 + (p - i1) if tag == "equal" else j1
        return 0
    cells = list(zip(cuts[:-1], cuts[1:]))
    dirty = [any((i1 < c1 and i2 > c0) if i1 < i2 else (c0 < i1 < c1) for tag, i1, i2, _, _ in ops if tag != "equal")
             for c0, c1 in cells]
    out, k = [], 0
    while k < len(cells):
        a, e = cells[k][0], k
        if dirty[k]:
            while e + 1 < len(cells) and dirty[e + 1]:
                e += 1
            out.append(("new", a, cells[e][1], new[left(a):right(cells[e][1])]))
        else:
            if (k == 0 or not dirty[k - 1]) and left(a) < right(a):
                out.append(("new", a, a, new[left(a):right(a)]))
            while e + 1 < len(cells) and not dirty[e + 1] and left(cells[e][1]) == right(cells[e][1]):
                e += 1
            out.append(("keep", a, cells[e][1]))
        k = e + 1
    if cells and not dirty[-1] and left(n) < right(n):
        out.append(("new", n, n, new[left(n):right(n)]))
    return out


def _runs(ivs, tol=0.0):
    """Sorted (a0, a1, payload) intervals -> groups of those that overlap along the line."""
    out = []
    for a0, a1, q in sorted(ivs, key=lambda t: t[0]):
        if out and a0 <= out[-1][1] + tol:
            out[-1][1] = max(out[-1][1], a1)
            out[-1][2].append(q)
        else:
            out.append([a0, a1, [q]])
    return out


class Hand:
    """The handwriting of one scanned page. P: the ScanPage (fonts chosen, letters paired).
    reader: optional callable(rgb HxWx3 float) -> text, the host's text recognition, used to check new words.
    writer: optional callable(word, samples, attempt) -> ink picture, a handwriting model (see handmodel.py)."""

    def __init__(self, P, reader=None, writer=None):
        self.P, self.reader, self.writer = P, reader, writer
        self.lines, self.why, self.marks, self.kinds = {}, {}, [], {}
        self.words, self.letters, self._pap, self._made, self._boxes, self._pidx = {}, {}, {}, {}, {}, None
        self._read, self._px, self._win, self._tried, self._lack = {}, {}, {}, set(), {}
        cand = self._classify()
        if not cand:
            return
        self._region(cand)
        self._assign(cand)
        self._find_marks()
        for L in self.lines.values():
            self._split(L)
        self._library()

    # ---- 1. which lines are handwriting
    def _stroke(self, ln):
        """Typical stroke width of a line's ink, pixels."""
        m = np.zeros(ln.mask.shape, bool)
        for q in ln.blobs:
            m[q["ys"], q["xs"]] = True
        p = np.pad(m, 1)
        edge = m & ~(p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:])
        run = 0
        for row in m:                                   # a ruled line shows as one long straight run of ink
            idx = np.flatnonzero(np.diff(np.concatenate(([0], row.view(np.int8), [0]))))
            if len(idx):
                run = max(run, int((idx[1::2] - idx[::2]).max()))
        return 2.0 * float(m.sum()) / max(float(edge.sum()), 1.0), run

    def _blobfit(self, ln, cap):
        """How much the line's big shapes look like ANY of its characters in the page's fonts (no pairing
        needed, so it also works where letters are joined or could not be paired)."""
        P = self.P
        chars = sorted({c for c in ln.text if not c.isspace()})[:24]
        big = sorted((q for q in ln.blobs if (q["b"] - q["t"]) * (q["r"] - q["l"]) >= 30 and q["b"] - q["t"] >= 0.45 * cap),
                     key=lambda q: -(q["b"] - q["t"]) * (q["r"] - q["l"]))[:6]
        out = []
        for q in big:
            best = -1.0
            for fn in P.fonts:
                for c in chars:
                    try:
                        best = max(best, P.shape_score(ln, q, P.fms[fn], c))
                    except Exception:
                        pass
            out.append(best)
        return float(np.median(out)) if out else None

    def _classify(self):
        P = self.P
        printed = [l for l in P.lines if l.ok and getattr(l, "font_score", 0.0) >= 0.72]
        usual = float(np.median([l.font_score for l in printed])) if len(printed) >= 3 else 0.83
        pcap = float(np.median([l.lh for l in printed])) / 1.35 if len(printed) >= 3 else None
        feats = {}
        for ln in P.lines:
            if not ln.blobs:
                continue
            fs = getattr(ln, "font_score", 0.0)
            hs = [q["b"] - q["t"] for q in ln.blobs]
            cap = float(np.percentile(hs, 90))
            n = sum(1 for c in ln.text if not c.isspace())
            widest = max(q["r"] - q["l"] for q in ln.blobs) / max(cap, 1.0)
            joined = widest >= 2.2 or (len(ln.blobs) < 0.6 * n and n >= 4)
            if ln.ok and fs >= usual - 0.12 and not joined:
                continue                                # reads and looks like print
            bf = self._blobfit(ln, cap)
            if bf is None:
                continue
            sw, run = self._stroke(ln)
            big = pcap is None or cap >= 1.5 * pcap
            low = bf < usual - 0.19 or (bf < usual - 0.11 and (joined or big))
            feats[ln.idx] = (low, sw, cap, run)
        first = [i for i, (low, sw, cap, run) in feats.items() if low and sw <= 0.17 * cap and run < 3 * cap]
        hand = set(first)
        if len(first) >= 2:                             # one pen: small writing has the same stroke as the rest
            pen = float(np.median([feats[i][1] for i in first]))
            hand |= {i for i, (low, sw, cap, run) in feats.items() if low and sw <= 1.4 * pen and run < 3 * cap}
        self.pen = float(np.median([feats[i][1] for i in hand])) if hand else 0.0
        return sorted(hand)

    # ---- 2. the ink of the handwritten part of the page
    def _axis(self, o):
        """A line's own direction: start point, unit vector along it, length, half height."""
        q = o.get("quad")
        if q and len(q) == 8:
            tl, tr, br, bl = [np.array(q[i:i + 2], float) for i in (0, 2, 4, 6)]
        else:
            x0, y0, x1, y1 = o["bbox"]
            tl, tr, br, bl = np.array([x0, y0]), np.array([x1, y0]), np.array([x1, y1]), np.array([x0, y1])
        p0, p1 = (tl + bl) / 2, (tr + br) / 2
        ln = float(np.hypot(*(p1 - p0)))
        u = (p1 - p0) / max(ln, 1e-6)
        if abs(u[1]) > 0.35 or u[0] <= 0:               # not a line of text lying across the page
            x0, y0, x1, y1 = o["bbox"]
            p0, u, ln = np.array([x0, (y0 + y1) / 2.0]), np.array([1.0, 0.0]), float(x1 - x0)
            return p0, u, ln, (y1 - y0) / 2.0
        hh = 0.25 * (np.hypot(*(tl - bl)) + np.hypot(*(tr - br)))
        return p0, u, ln, float(hh)

    def _region(self, cand):
        P = self.P
        lines = []
        for i in cand:
            L = HandLine()
            L.idx, L.o = i, P.ocr_lines[i]
            L.text, L.tokens = L.o["text"], L.o["text"].split()
            L.p0, L.u, L.len, L.hh = self._axis(L.o)
            L.n = np.array([-L.u[1], L.u[0]])
            L.ok, L.words, L.comps = True, [], []
            lines.append(L)
            self.lines[i] = L
        self.lh = float(np.median([2 * L.hh for L in lines]))
        m = int(math.ceil(2.5 * self.lh))
        bx = [P.ocr_lines[i]["bbox"] for i in cand]
        x0 = max(0, int(min(b[0] for b in bx)) - m); y0 = max(0, int(min(b[1] for b in bx)) - m)
        x1 = min(P.W, int(max(b[2] for b in bx)) + m); y1 = min(P.H, int(max(b[3] for b in bx)) + m)
        self.box = (x0, y0, x1, y1)
        crop = P.rgb[y0:y1, x0:x1]
        H, W = crop.shape[:2]
        # the paper's brightness around every pixel (a photo of a page is unevenly lit): a bright level per
        # tile, blended between tiles
        T = int(max(16, round(1.5 * self.lh)))
        gy, gx = max(1, H // T), max(1, W // T)
        grid = np.empty((gy, gx, 3), np.float32)
        ys = np.linspace(0, H, gy + 1).astype(int); xs = np.linspace(0, W, gx + 1).astype(int)
        for a in range(gy):
            for b in range(gx):
                grid[a, b] = np.percentile(crop[ys[a]:ys[a + 1], xs[b]:xs[b + 1]].reshape(-1, 3), 70, axis=0)
        paper = np.maximum(sc.resize(grid, H, W), 1e-3)
        dark = (1.0 - crop / paper).max(axis=2)
        inside = np.zeros((H, W), bool)
        for b in bx:
            inside[max(0, int(b[1]) - y0):int(b[3]) - y0, max(0, int(b[0]) - x0):int(b[2]) - x0] = True
        self.ref = float(np.percentile(dark[inside], 99)) if inside.any() else 0.3
        self.ref = max(self.ref, 0.08)
        self.d = np.clip(dark / self.ref, 0, 1).astype(np.float32)
        self.mask = self.d > 0.5
        far = ~sc.dilate(self.mask, 3)
        dv = self.d[far]
        noise = float(np.median(np.abs(dv - np.median(dv)))) * 1.4826 if dv.size > 20 else 0.0
        self.tau = max(0.06, 4.0 * noise)
        self.R = int(min(6, max(3, round(0.1 * self.lh))))
        self.comps = []
        for cy, cx in sc.components(self.mask):
            if len(cx) < 3:
                continue
            self.comps.append({"ys": cy, "xs": cx, "l": int(cx.min()), "r": int(cx.max()) + 1, "t": int(cy.min()),
                               "b": int(cy.max()) + 1, "cx": float(cx.mean()), "cy": float(cy.mean()), "line": None})

    def _ap(self, L, xs, ys):
        """Region pixels -> (distance along the line, distance below its middle)."""
        dx, dy = xs + self.box[0] - L.p0[0], ys + self.box[1] - L.p0[1]
        return dx * L.u[0] + dy * L.u[1], dx * L.n[0] + dy * L.n[1]

    def _assign(self, cand):
        """Give every piece of ink to the handwritten line it belongs to."""
        P = self.P
        X0, Y0 = self.box[:2]
        other = [P.ocr_lines[l.idx]["bbox"] for l in P.lines if l.idx not in self.lines]
        for q in self.comps:
            best = None
            for L in self.lines.values():
                a, p = self._ap(L, q["cx"], q["cy"])
                if -0.6 * L.hh <= a <= L.len + 0.6 * L.hh and abs(p) <= 1.15 * L.hh:
                    s = abs(p) / L.hh
                    if best is None or s < best[0]:
                        best = (s, L)
            if best is not None:
                q["line"] = best[1].idx
                best[1].comps.append(q)
            else:
                gx, gy = q["cx"] + X0, q["cy"] + Y0
                q["text"] = any(b[0] - 1 <= gx <= b[2] + 1 and b[1] - 1 <= gy <= b[3] + 1 for b in other)
        # strokes that run from one line into another cannot be given to either
        for L in self.lines.values():
            for q in L.comps:
                for M in self.lines.values():
                    if M is L:
                        continue
                    a, p = self._ap(M, q["xs"], q["ys"])
                    hit = (np.abs(p) <= 0.5 * M.hh) & (a >= 0) & (a <= M.len)
                    if hit.sum() >= max(6, 0.25 * len(a)):
                        why = "its strokes run into the line next to it, so the two cannot be told apart"
                        self.why.setdefault(L.idx, why)
                        self.why.setdefault(M.idx, why)

    def _find_marks(self):
        """Ink that is not text: a signature, initials, a stamp. Handwriting that touches one is left alone,
        and so is handwriting next to a signature label, and a line that is itself a signature."""
        P = self.P
        X0, Y0 = self.box[:2]
        need, pen, g = 0.8 * self.lh, max(self.pen, 1.5), 0.2 * self.lh
        for q in self.comps:
            w, h, n = q["r"] - q["l"], q["b"] - q["t"], len(q["xs"])
            m = np.zeros((h + 2, w + 2), bool)
            m[q["ys"] - q["t"] + 1, q["xs"] - q["l"] + 1] = True
            pm = np.pad(m, 1)
            edge = m & ~(pm[:-2, 1:-1] & pm[2:, 1:-1] & pm[1:-1, :-2] & pm[1:-1, 2:])
            q["sw"] = 2.0 * n / max(float(edge.sum()), 1.0)
            q["pen"] = q["sw"] <= 2.2 * pen            # drawn with a pen or a stamp's thin lines, not a printed block
        loose = [q for q in self.comps if q["line"] is None and not q.get("text")]
        seeds = [q for q in loose if q["pen"] and min(q["r"] - q["l"], q["b"] - q["t"]) >= need
                 and len(q["xs"]) >= 1.6 * pen * max(q["r"] - q["l"], q["b"] - q["t"])]      # more than one plain stroke
        ink = np.zeros(self.mask.shape, bool)             # the ink of all marks
        for q in seeds:
            if q.get("in"):                             # already part of a mark found before
                continue
            q["in"] = True
            box = [q["l"] - g, q["t"] - g, q["r"] + g, q["b"] + g]
            ink[q["ys"], q["xs"]] = True
            grown = True
            while grown:                                # the other strokes of the same mark
                grown = False
                for o in loose:
                    if o is q or o.get("in") or not o["pen"] or max(o["r"] - o["l"], o["b"] - o["t"]) < 0.35 * self.lh:
                        continue
                    if min(box[2], o["r"]) > max(box[0], o["l"]) and min(box[3], o["b"]) > max(box[1], o["t"]):
                        o["in"] = True
                        ink[o["ys"], o["xs"]] = True
                        nb = [min(box[0], o["l"] - g), min(box[1], o["t"] - g), max(box[2], o["r"] + g), max(box[3], o["b"] + g)]
                        grown = grown or nb != box
                        box = nb
            self.marks.append((box[0] + X0, box[1] + Y0, box[2] + X0, box[3] + Y0))
        # a signature that the text reader read as words is a mark as well, and so is what is written under it
        signed = self._signed()
        for i, why in signed.items():
            self.why[i] = why
            for q in self.lines[i].comps:
                ink[q["ys"], q["xs"]] = True
            b = P.ocr_lines[i]["bbox"]
            self.marks.append((b[0] - g, b[1] - g, b[2] + g, b[3] + g))
        labels = [l for l in P.lines if is_label(l.text) and (l.idx not in self.lines or signed.get(l.idx) == LABEL_WHY)]
        near = sc.dilate(ink, int(round(0.3 * self.lh))) if self.marks else ink
        below = [P.ocr_lines[i]["bbox"] for i, why in signed.items() if why != LABEL_WHY]
        for L in sorted(self.lines.values(), key=lambda L: P.ocr_lines[L.idx]["bbox"][1]):
            if L.idx in signed:
                continue
            b = P.ocr_lines[L.idx]["bbox"]
            # touching a mark's ink, or written under / over / inside it (a date below a signature)
            touch = any(near[q["ys"], q["xs"]].any() for q in L.comps)
            inside = any(min(b[3], m[3]) > max(b[1], m[1]) and min(b[2], m[2]) - max(b[0], m[0]) >= 0.4 * (b[2] - b[0])
                         for m in self.marks)
            under = any(0 <= b[1] - s[3] <= 1.5 * self.lh and min(b[2], s[2]) - max(b[0], s[0]) >= 0.4 * min(b[2] - b[0], s[2] - s[0])
                        for s in below)
            if touch or inside or (under and len(L.tokens) <= 4):       # a date, a designation; not the next line of a letter
                self.why[L.idx] = MARK_WHY
                continue
            for l in labels:
                lb, h = l.bbox, max(l.lh, 2 * L.hh)
                near_x = min(b[2], lb[2] + 12 * h) - max(b[0], lb[0] - 2 * h) > 0
                near_y = min(b[3], lb[3] + 2.5 * h) - max(b[1], lb[1] - 2.5 * h) > 0
                if near_x and near_y:
                    self.why[L.idx] = LABEL_WHY
                    break

    def _signed(self):
        """Handwritten lines that are themselves a signature, or a signature label, read as words by the text
        reader. -> {line: why it is left alone}. A signature shows by how it is written (much larger than the
        rest, sweeping strokes), by what it says (a closing such as 'Yours sincerely') or by where it stands:
        a short name set apart below the writing, or the only handwriting on a printed page. This errs on the
        side of leaving a line alone."""
        P = self.P
        out = {}
        rows = sorted(self.lines.values(), key=lambda L: P.ocr_lines[L.idx]["bbox"][1])
        box = lambda L: P.ocr_lines[L.idx]["bbox"]
        name = lambda L: 0 < len(L.tokens) <= 4 and any(c.isalpha() for c in L.text) and not any(c.isdigit() for c in L.text)
        for L in rows:
            tall = max((q["b"] - q["t"] for q in L.comps if q["pen"]), default=0)
            if len(rows) >= 3 and (2 * L.hh >= 1.6 * self.lh or tall >= 1.45 * self.lh):
                out[L.idx] = MARK_WHY
            elif len(L.tokens) <= 4 and is_label(L.text):
                out[L.idx] = LABEL_WHY
        # a line that says nothing but a name or initials, where a name is signed:
        names = [L for L in rows if only_name(L.text) and L.idx not in out]
        for k, L in enumerate(rows):                    # at the end, with at most a designation, a date, a place under it
            if L not in names or len(rows) - k > 4 or any(len(M.tokens) > 4 for M in rows[k + 1:]):
                continue
            low, block = box(L)[3], True                # one block: no clear paper inside it (filled-in fields
            for M in rows[k + 1:]:                      # further up a form are not part of a signature)
                block &= box(M)[1] - low < 2.0 * self.lh
                low = max(low, box(M)[3])
            if block:
                mid = 0.5 * (box(L)[1] + box(L)[3])
                for M in rows[k:]:
                    if M is L or box(M)[1] >= mid or only_name(M.text):       # under it, or a second name beside it
                        out.setdefault(M.idx, NAME_WHY)
                break
        for L in names:                                 # with clear paper above and below it, or to the right
            b = box(L)
            mid = 0.5 * (b[1] + b[3])
            rest = [box(M) for M in rows if M is not L]
            if not rest:
                break
            up = max((o[3] for o in rest if o[3] <= mid), default=None)
            down = min((o[1] for o in rest if o[1] >= mid), default=None)
            apart = (up is None or b[1] - up >= 2.0 * self.lh) and (down is None or down - b[3] >= 2.0 * self.lh)
            left, right = min(o[0] for o in rest), max(o[2] for o in rest)
            beside = any(o[1] <= mid <= o[3] for o in rest)         # it shares its row: a column of the writing
            column = sum(o[0] >= left + 0.45 * (right - left) for o in rest) >= 2
            if apart or (b[0] >= left + 0.45 * (right - left) and not beside and not column):
                out.setdefault(L.idx, NAME_WHY)
        if len(rows) <= 2:                              # the only handwriting on the page
            for L in rows:
                if name(L):
                    out.setdefault(L.idx, SIGN_WHY)
            return out
        # the last lines of the writing, with clear paper between them and the rest
        low, k0 = box(rows[0])[3], None
        for k in range(1, len(rows)):
            if box(rows[k])[1] - low >= 2.0 * self.lh:
                k0 = k
            low = max(low, box(rows[k])[3])
        last = rows[k0:] if k0 is not None else []
        if 0 < len(last) <= 4 and all(len(L.tokens) <= 4 for L in last) and any(name(L) or only_name(L.text) for L in last):
            for L in last:
                out.setdefault(L.idx, SIGN_WHY)
        # the last line, written to the right of where the writing begins (as a name is put under a letter)
        L = max(rows, key=lambda L: box(L)[3])
        rest = [box(M) for M in rows if M is not L]
        left, right = min(b[0] for b in rest), max(b[2] for b in rest)
        if name(L) and box(L)[0] >= left + 0.45 * (right - left):
            out.setdefault(L.idx, SIGN_WHY)
        return out

    # ---- 3. words
    def _known(self, L):
        """Where the text reader placed each word of the line (not every host reports this)."""
        known, pos, spans = {}, 0, []
        for t in L.tokens:
            s = L.text.index(t, pos)
            spans.append((s, s + len(t)))
            pos = s + len(t)
        for w in L.o.get("words") or []:
            q, s = w.get("quad"), w.get("start")
            if q and len(q) == 8:
                xs, ys = np.array(q[0::2], float), np.array(q[1::2], float)
            elif w.get("bbox"):
                b = w["bbox"]
                xs, ys = np.array([b[0], b[2], b[2], b[0]], float), np.array([b[1], b[1], b[3], b[3]], float)
            else:
                continue
            if s is None:
                continue
            a, _ = self._ap(L, xs - self.box[0], ys - self.box[1])
            for i, (c0, c1) in enumerate(spans):
                if c0 <= s < c1:
                    k = known.get(i)
                    known[i] = (min(a.min(), k[0]), max(a.max(), k[1])) if k else (float(a.min()), float(a.max()))
        return known

    def _cuts(self, runs, n_tok, known, hh):
        k, m = n_tok - 1, len(runs) - 1
        if k == 0:
            return []
        if m < k:
            return None
        gaps = [runs[i + 1][0] - runs[i][1] for i in range(m)]

        def agrees(cuts):
            edges = [0] + [c + 1 for c in cuts] + [len(runs)]
            for i, (k0, k1) in known.items():
                s0, s1 = runs[edges[i]][0], runs[edges[i + 1] - 1][1]
                if min(k1, s1) - max(k0, s0) < 0.5 * min(k1 - k0, s1 - s0):
                    return False
            return True
        order = sorted(range(m), key=lambda i: -gaps[i])
        first = sorted(order[:k])
        clear = gaps[order[k - 1]] >= max(0.25 * hh, 1.25 * (gaps[order[k]] if m > k else 0.0))
        if clear and agrees(first):
            return first
        if not known or len(known) < 0.5 * n_tok:
            return None
        best, tried = None, 0
        for cuts in itertools.combinations(range(m), k):
            tried += 1
            if tried > 20000:
                break
            if min(gaps[c] for c in cuts) < 0.12 * hh or not agrees(cuts):
                continue
            s = sum(gaps[c] for c in cuts)
            if best is None or s > best[0]:
                best = (s, list(cuts))
        return best[1] if best else None

    @staticmethod
    def _foot(a, p, tails=False):
        """Where a word stands: the lowest level that most of its strokes still reach. Tails, commas and the
        like go below it but are few; the bars of T or F are wide but are not where the letters end.
        tails: the word has letters or signs that reach below the writing, so be stricter about 'most'."""
        r, c = np.round(p).astype(int), np.round(a).astype(int)
        r0, c0 = r.min(), c.min()
        m = np.zeros((r.max() - r0 + 1, c.max() - c0 + 3), bool)
        m[r - r0, c - c0 + 1] = True
        m[:, 1:] |= m[:, :-1].copy()                    # turning into the line's axis leaves one-pixel holes
        n = (m[:, 1:] & ~m[:, :-1]).sum(axis=1)         # strokes crossing each level
        need = max(1.0, (0.6 if tails else 0.34) * float(np.percentile(n[n > 0], 90)))
        good = n >= need
        good[1:] &= good[:-1].copy()
        rows = np.flatnonzero(good)
        return float(r0 + (rows.max() if len(rows) else len(n) - 1)) + 1.0

    def _split(self, L):
        P = self.P
        o = L.o
        if L.idx in self.why:
            L.ok = False
        if not L.comps or not L.tokens:
            L.ok = False
            self.why.setdefault(L.idx, "its strokes could not be told apart from the background")
            return
        ivs = []
        for q in L.comps:
            a, p = self._ap(L, q["xs"], q["ys"])
            q["a0"], q["a1"] = float(a.min()), float(a.max()) + 1.0
            ivs.append((q["a0"], q["a1"], q))
        runs = _runs(ivs)
        cuts = self._cuts(runs, len(L.tokens), self._known(L), L.hh)
        if cuts is None:
            L.ok = False
            self.why.setdefault(L.idx, "its words could not be told apart reliably")
            return
        edges = [0] + [c + 1 for c in cuts] + [len(runs)]
        for i, tok in enumerate(L.tokens):
            rs = runs[edges[i]:edges[i + 1]]
            comps = [q for r in rs for q in r[2]]
            xs = np.concatenate([q["xs"] for q in comps]); ys = np.concatenate([q["ys"] for q in comps])
            a, p = self._ap(L, xs, ys)
            L.words.append({"tok": tok, "line": L.idx, "k": i, "comps": comps, "runs": [(r[0], r[1], r[2]) for r in rs],
                            "a0": float(a.min()), "a1": float(a.max()) + 1.0, "xs": xs, "ys": ys,
                            "base": self._foot(a, p, any(c in TAILS for c in tok)), "stand": any(c.isalnum() for c in tok)})
        # the line the words stand on (a dash or an arrow hangs above it and says nothing about it)
        st = [w for w in L.words if w["stand"]] or L.words
        A = np.array([[(w["a0"] + w["a1"]) / 2, 1.0] for w in st])
        b = np.array([w["base"] for w in st])
        wt = np.array([min(w["a1"] - w["a0"], 6 * L.hh) for w in st])
        if len(st) >= 3 and A[:, 0].max() - A[:, 0].min() > 6 * L.hh:
            (L.b1, L.b0), *_ = np.linalg.lstsq(A * wt[:, None], b * wt, rcond=None)
            L.b1 = float(np.clip(L.b1, -0.08, 0.08))
        else:
            L.b1 = 0.0
        res = b - L.b1 * A[:, 0]
        L.b0 = float(np.median(res))
        # handwriting wanders: each word stands at its own level, near that line
        for w, x, r in zip(st, A[:, 0], res):
            w["base"] = float(L.b0 + L.b1 * x + np.clip(r - L.b0, -0.3 * L.hh, 0.3 * L.hh))
        L.feet = sorted((float(x), w["base"]) for w, x in zip(st, A[:, 0]))
        g = [L.words[i + 1]["a0"] - L.words[i]["a1"] for i in range(len(L.words) - 1)]
        L.gap = float(np.median(g)) if g else None
        if o.get("conf", 1.0) < 0.5:
            L.ok = False
            self.why.setdefault(L.idx, "the text reader was not sure what this handwriting says")
        ln = P.by_idx.get(L.idx)
        L.ink = ln.ink if ln is not None else np.zeros(3, np.float32)

    def _library(self):
        gaps = [L.gap for L in self.lines.values() if L.ok and L.gap is not None]
        self.gap = float(np.median(gaps)) if gaps else 0.6 * self.lh
        lgaps, joined, apart = [], 0, 0
        for L in self.lines.values():
            if not L.ok:
                continue
            for w in L.words:
                self.words.setdefault(w["tok"], []).append(w)
                tok = w["tok"]
                if len(w["runs"]) == len(tok):          # written letter by letter
                    ws = [r[1] - r[0] for r in w["runs"]]
                    if len(tok) > 1 and max(ws) > 2.2 * float(np.median(ws)) + 2:
                        continue
                    for j, (r, c) in enumerate(zip(w["runs"], tok)):
                        xs = np.concatenate([q["xs"] for q in r[2]]); ys = np.concatenate([q["ys"] for q in r[2]])
                        self.letters.setdefault(c, []).append({"tok": c, "line": L.idx, "k": w["k"], "j": j, "comps": r[2],
                                                               "a0": r[0], "a1": r[1], "xs": xs, "ys": ys, "of": tok,
                                                               "base": w["base"], "stand": w["stand"]})
                    lgaps += [w["runs"][j + 1][0] - w["runs"][j][1] for j in range(len(tok) - 1)]
                    if len(tok) > 1 and tok.isalpha() and tok.islower():
                        apart += 1
                elif len(tok) > 1 and tok.isalpha() and tok.islower():
                    joined += 1
        self.lgap = float(np.median(lgaps)) if lgaps else 0.12 * self.lh
        self.unjoined = apart > joined                  # this writer lifts the pen between small letters too
        self._pen_look()

    @staticmethod
    def _body(mask):
        """Height of the band that holds most of a word's ink: the height of its small letters."""
        r = mask.sum(axis=1).astype(float)
        if not r.any():
            return 0
        good = r >= 0.4 * float(np.percentile(r[r > 0], 90))
        best = run = 0
        for g in good:
            run = run + 1 if g else 0
            best = max(best, run)
        return best

    def _pen_look(self):
        """How dark the pen makes the paper in the middle of a stroke."""
        deep, body = [], []
        for w in self._samples(6):
            w = self._patch(w)
            if w["own"].sum() >= 20:
                deep.append(1.0 - np.percentile(w["tr"][w["own"]], 15, axis=0))      # the dark middle of the strokes
                if sum(c.islower() for c in w["tok"]) >= 3:
                    body.append(self._body(w["own"]))
        self.body = float(np.median(body)) if body else 0.0     # how tall this writer's small letters are
        self.depth = np.clip(np.median(deep, axis=0), 0.05, 1.0).astype(np.float32) if deep else np.full(3, 0.6, np.float32)

    # ---- 4. taking a word off the page and putting one on
    def _paper(self, L):
        """The line's surroundings: box, paper under the ink, pixels that are plain paper."""
        v = self._pap.get(L.idx)
        if v is None:
            P = self.P
            X0, Y0 = self.box[:2]
            xs = np.concatenate([w["xs"] for w in L.words]); ys = np.concatenate([w["ys"] for w in L.words])
            m = int(math.ceil(1.2 * self.lh)) + self.R + 2
            x0, y0 = max(0, int(xs.min()) - m), max(0, int(ys.min()) - m)
            x1, y1 = min(self.mask.shape[1], int(xs.max()) + m + 1), min(self.mask.shape[0], int(ys.max()) + m + 1)
            crop = P.rgb[Y0 + y0:Y0 + y1, X0 + x0:X0 + x1].astype(np.float64)
            mk, d = self.mask[y0:y1, x0:x1], self.d[y0:y1, x0:x1]
            clean = ~sc.dilate(mk, 3) & (d <= self.tau)
            low, cnt = sc.box_mean(crop, clean, int(max(6, round(0.6 * self.lh))))
            bg = np.median(crop[clean], axis=0) if clean.any() else np.median(crop.reshape(-1, 3), axis=0)
            low = np.where(cnt[..., None] > 0, low, bg[None, None, :])
            v = self._pap[L.idx] = (x0, y0, x1, y1, crop, low, clean)
        return v

    def _own(self, L, recs):
        x0, y0, x1, y1 = self._paper(L)[:4]
        own = np.zeros((y1 - y0, x1 - x0), bool)
        for w in recs:
            own[w["ys"] - y0, w["xs"] - x0] = True
        return own

    def _patch(self, w):
        """A word as a see-through picture: how much each pixel darkens the paper, and where its ink is."""
        if "tr" not in w:
            L = self.lines[w["line"]]
            x0, y0, x1, y1, crop, low, clean = self._paper(L)
            own = self._own(L, [w])
            others = self.mask[y0:y1, x0:x1] & ~own
            R = self.R
            a, b = max(0, int(w["ys"].min()) - y0 - R - 1), min(y1 - y0, int(w["ys"].max()) - y0 + R + 2)
            c, e = max(0, int(w["xs"].min()) - x0 - R - 1), min(x1 - x0, int(w["xs"].max()) - x0 + R + 2)
            sl = (slice(a, b), slice(c, e))
            do, dn = sc.steps(own[sl], R), sc.steps(others[sl], R)
            halo = ((do <= 2) | ((do <= R) & (self.d[y0:y1, x0:x1][sl] > self.tau))) & (do < dn) & (dn > 1)
            tr = np.clip(crop[sl] / np.maximum(low[sl], 1e-3), 0, 1).astype(np.float32)
            tr[~halo] = 1.0
            w["tr"], w["halo"], w["own"] = tr, halo, own[sl]
            w["px"], w["py"] = self.box[0] + x0 + c, self.box[1] + y0 + a          # top-left on the page
        return w

    def _wipe(self, L, recs):
        """Take words off the output: paper is rebuilt from the paper around them."""
        if not recs:
            return
        P = self.P
        X0, Y0 = self.box[:2]
        x0, y0, x1, y1, crop, low, clean = self._paper(L)
        er = self._own(L, recs)
        keep = self.mask[y0:y1, x0:x1] & ~er
        d = self.d[y0:y1, x0:x1]
        de, dk = sc.steps(er, self.R), sc.steps(keep, self.R)
        er = ((de <= 2) | ((de <= self.R) & (d > self.tau))) & (de < dk) & (dk > 1)
        if not er.any():
            return
        gy, gx = slice(Y0 + y0, Y0 + y1), slice(X0 + x0, X0 + x1)
        roi = P.out[gy, gx]
        P.ink_clear[gy, gx] |= er
        P.ink_set[gy, gx] &= ~er
        if P.paper is not None:                         # layered scan: the paper under the ink is known
            roi[er] = P.paper[gy, gx][er]
            return
        resid = (crop - low) * clean[..., None]         # the paper's own grain
        fill = low.copy()
        for x in np.nonzero(er.any(axis=0))[0]:
            vr = np.nonzero(clean[:, x])[0]
            if len(vr) >= 3:
                rows = np.nonzero(er[:, x])[0]
                j = rows % (2 * len(vr))
                fill[rows, x] += resid[vr[np.where(j >= len(vr), 2 * len(vr) - 1 - j, j)], x]
        roi[er] = np.clip(fill[er], 0, 1).astype(np.float32)

    def _put(self, w, dx, dy):
        """Draw a word's ink into the output, moved by whole pixels: the paper there is darkened by it."""
        P = self.P
        w = self._patch(w)
        tr, halo, own = w["tr"], w["halo"], w["own"]
        h, wd = halo.shape
        x0, y0 = w["px"] + dx, w["py"] + dy
        ya, xa = max(0, -y0), max(0, -x0)
        yb, xb = min(h, P.H - y0), min(wd, P.W - x0)
        if yb <= ya or xb <= xa:
            return
        reg = P.out[y0 + ya:y0 + yb, x0 + xa:x0 + xb]
        m = halo[ya:yb, xa:xb]
        # ink that is already there and is not being replaced stays exactly as it is
        X0, Y0 = self.box[:2]
        H, W = self.mask.shape
        ra, rb = max(0, y0 + ya - Y0), min(H, y0 + yb - Y0)
        ca, cb = max(0, x0 + xa - X0), min(W, x0 + xb - X0)
        if rb > ra and cb > ca:
            theirs = self.mask[ra:rb, ca:cb] & ~P.ink_clear[Y0 + ra:Y0 + rb, X0 + ca:X0 + cb]
            if theirs.any():
                m = m.copy()
                m[ra + Y0 - y0 - ya:rb + Y0 - y0 - ya, ca + X0 - x0 - xa:cb + X0 - x0 - xa] &= ~theirs
        reg[m] = (reg * tr[ya:yb, xa:xb])[m]
        P.ink_set[y0 + ya:y0 + yb, x0 + xa:x0 + xb] |= own[ya:yb, xa:xb]

    def _base(self, L, a):
        """How far below the middle of line L the writing stands, at distance `a` along it."""
        fx, fy = [f[0] for f in L.feet], [f[1] for f in L.feet]
        a = np.asarray(a, float)
        v = np.interp(a, fx, fy)
        v = np.where(a < fx[0], fy[0] + L.b1 * (a - fx[0]), np.where(a > fx[-1], fy[-1] + L.b1 * (a - fx[-1]), v))
        return float(v) if v.ndim == 0 else v

    def _shift(self, L, w, a_left, base=None):
        """Whole-pixel move that puts word `w` on line L with its left edge at `a_left`: what it stands on
        goes to what the writing stands on there. (A dash or a plus keeps its height above the writing.)
        base: the level to stand on, when it is not the line's (a letter put into a word stands where the word does)."""
        half = (w["a1"] - w["a0"]) / 2
        src = self._stands(w)
        dst = L.p0 + (a_left + half) * L.u + (self._base(L, a_left + half) if base is None else base) * L.n
        return int(round(dst[0] - src[0])), int(round(dst[1] - src[1]))

    def _stands(self, w):
        """The point of the page a word stands on, under its middle."""
        if "anchor" in w:                               # a word that was made, not found
            return np.array(w["anchor"], float)
        S = self.lines[w["line"]]
        ac = (w["a0"] + w["a1"]) / 2
        return S.p0 + ac * S.u + (w["base"] if w["stand"] else self._base(S, ac)) * S.n

    def _picture(self, parts):
        """A word put together from parts, alone on clean paper (for the text reader to check)."""
        P = self.P
        m, h = int(2 * self.lh), int(4 * self.lh)
        wd = int(self._width(parts)) + 2 * m
        paper = np.median(P.rgb[self.box[1]:self.box[3]:4, self.box[0]:self.box[2]:4].reshape(-1, 3), axis=0)
        out = np.empty((h, wd, 3), np.float32)
        out[:] = paper
        for g, off in parts:
            g = self._patch(g)
            src = self._stands(g)
            x0 = g["px"] + int(round(m + off + (g["a1"] - g["a0"]) / 2 - src[0]))
            y0 = g["py"] + int(round(0.62 * h - src[1]))
            tr = g["tr"]
            ya, xa = max(0, -y0), max(0, -x0)
            yb, xb = min(tr.shape[0], h - y0), min(tr.shape[1], wd - x0)
            if yb > ya and xb > xa:
                out[y0 + ya:y0 + yb, x0 + xa:x0 + xb] *= tr[ya:yb, xa:xb]
        return out

    # ---- 5. where a new word comes from
    def _near(self, L, recs, used, gone=()):
        """The best instance: not used yet in this edit, then one that will not stand on this same line next
        to its copy (gone: the words of L that this edit takes away), then the nearest line."""
        def key(w):
            beside = w["line"] == L.idx and w["k"] not in gone
            return (used.count(id(w)), beside, abs(self.lines[w["line"]].p0[1] - L.p0[1]))
        return min(recs, key=key)

    def _source(self, L, tok, used, skip=(), deep=True, gone=()):
        """-> (kind, parts): kind is page | letters | pieces | model | try | none; parts = [(record, offset along)].
        deep False: do not put words together or ask the model yet, only say whether that will be tried."""
        recs = [w for w in self.words.get(tok, []) if id(w) not in skip]
        if recs:
            w = self._near(L, recs, used, gone)
            used.append(id(w))
            return "page", [(w, 0.0)]
        block = not any(c.isalpha() and not c.isupper() for c in tok)      # numbers, capitals, signs
        if (block or self.unjoined) and all(self.letters.get(c) for c in tok):
            parts, x, mine = [], 0.0, list(used)
            for c in tok:
                g = self._near(L, self.letters[c], mine, gone)
                mine.append(id(g))
                parts.append((g, x))
                x += g["a1"] - g["a0"] + self.lgap
            # the page's letters were told apart by counting strokes, which can go wrong: with a text reader
            # the word is kept only if it reads right, like every other word that is put together
            key = (tok, tuple(id(g) for g, _ in parts))
            if self.reader and len(tok) > 1 and key not in self._read:
                if not deep:
                    return "try", []
                self._read[key] = self._reads(parts, tok)
            if not self.reader or len(tok) == 1 or self._read[key]:
                used[:] = mine
                return "letters", parts
        if tok in self._made:
            return self._made[tok]
        plans = self._plans(tok) if self.reader else []
        if not deep:
            return ("try", []) if plans or self.writer else ("none", [])
        made = ("none", [])
        for parts in plans[:4]:                         # parts of other words, kept only if it reads right
            if self._reads(parts, tok):
                made = ("pieces", parts)
                break
        if made[0] == "none" and self.writer:
            parts = self._model(L, tok)
            if parts:
                made = ("model", parts)
            elif parts is False:                        # the model failed this time: that says nothing about the word
                return made
        self._made[tok] = made
        if made[0] == "none" and (plans or self.writer):
            self._tried.add(tok)
        return made

    # ---- 5c. a word changed inside: only the changed characters are written anew
    def _cuts_at(self, w):
        """Between which characters word `w` can be cut: character positions, 0 and len(word) included."""
        if "cuts" not in w:
            n = len(w["tok"])
            if len(w["runs"]) == n and n > 1:           # written letter by letter
                ws = [r[1] - r[0] for r in w["runs"]]
                w["cuts"] = list(range(n + 1)) if max(ws) <= 2.2 * float(np.median(ws)) + 2 else [0, n]
            else:
                at = sorted({q[0] for q in self._letters_in(w)})
                w["cuts"] = at if len(at) > 2 and w.get("segq", 9.0) <= 0.6 else [0, n]
        return w["cuts"]

    def _sub(self, w, a, b):
        """Characters a..b of word `w` as a record of its own (a and b from `_cuts_at`)."""
        n = len(w["tok"])
        if len(w["runs"]) != n:
            return self._part(w, a, b)
        key = ("sub", a, b)
        if key not in w:
            rs = w["runs"][a:b]
            comps = [q for r in rs for q in r[2]]
            tok = w["tok"][a:b]
            w[key] = {"tok": tok, "line": w["line"], "k": w["k"], "comps": comps,
                      "xs": np.concatenate([q["xs"] for q in comps]), "ys": np.concatenate([q["ys"] for q in comps]),
                      "a0": rs[0][0], "a1": rs[-1][1], "base": w["base"], "stand": w["stand"] and any(c.isalnum() for c in tok),
                      "lk": "edge" if a == 0 else "gap", "rk": "edge" if b == n else "gap", "lh": 0.0, "rh": 0.0,
                      "first": a == 0, "last": b == n, "q": 0.0, "wide": int(round(rs[-1][1] - rs[0][0]))}
        return w[key]

    def _fills(self, L, w, text, olds, changed, used):
        """Ink of the page that can stand for `text` inside word `w`, best first: [(kind, [records])], kind
        letters (written on their own) | pieces (cut out of a word where the pen runs on).
        olds: the piece of `w` that is replaced, if any; changed: the characters of `w` that go."""
        high = lambda g: float(g["ys"].max() - g["ys"].min() + 1)
        same = olds is not None and _tall(text) and _tall(olds["tok"])
        lk, rk = (olds["lk"], olds["rk"]) if olds is not None else ("gap", "gap")
        kind = lambda g: "pieces" if "join" in (g.get("lk", "gap"), g.get("rk", "gap")) else "letters"

        def cost(g):
            c = 2.0 * used.count(id(g)) + (1.0 if (g["line"], g["k"]) == (w["line"], w["k"]) else 0.0)
            if same:                                    # as tall as what it replaces
                c += 3.0 * abs(math.log(high(g) / high(olds)))
            c += (g.get("lk", "gap") == "join") != (lk == "join")
            c += (g.get("rk", "gap") == "join") != (rk == "join")
            return c + 0.3 * abs(self.lines[g["line"]].p0[1] - L.p0[1]) / (20 * self.lh)

        def options(t):
            out = []
            if len(t) == 1:
                out += [g for g in self.letters.get(t, [])
                        if not ((g["line"], g["k"]) == (w["line"], w["k"]) and g["j"] in changed)]
            if self.reader:                             # cut out of other words: only where the result can be checked
                for w2, a, b in self._index().get(t, []):
                    g = self._part(w2, a, b) if w2 is not w else None
                    if g is not None and not any(o["line"] == g["line"] and o["k"] == g["k"] and o["a0"] == g["a0"] for o in out):
                        out.append(g)
            return sorted(out, key=cost)
        found = [(kind(g), [g]) for g in options(text)[:4]]
        if len(text) > 1:                               # letter by letter
            each = [options(c)[:1] for c in text]
            if all(each):
                gs = [e[0] for e in each]
                found.append(("pieces" if any(kind(g) == "pieces" for g in gs) else "letters", gs))
        return found

    def _lay(self, w, segs, chosen):
        """Set the kept and the new pieces of word `w` next to each other. -> _Parts"""
        parts, roles, erase = _Parts(), [], []
        tol, shift, last = max(2.0, 0.15 * self.lh), 0.0, len(segs) - 1
        for n, sg in enumerate(segs):
            if sg[0] == "keep":
                parts.append((sg[1], sg[1]["a0"] - w["a0"] + shift))
                roles.append("stay")
                continue
            olds = sg[1]
            kind, recs = chosen.get(n, (None, []))
            sp = [0.0 if "join" in (recs[i].get("rk", "gap"), recs[i + 1].get("lk", "gap")) else self.lgap for i in range(len(recs) - 1)]
            nw = sum(g["a1"] - g["a0"] for g in recs) + sum(sp)
            if olds is not None:
                erase.append(olds)
                ow = olds["a1"] - olds["a0"]
                if not recs:                            # taken out: what follows moves up, or the word ends sooner
                    shift -= float(round((segs[n + 1][1]["a0"] if n < last else w["a1"]) - (olds["a0"] if n < last else segs[n - 1][1]["a1"])))
                    continue
                left = olds["a0"] + shift
                if abs(nw - ow) <= tol:                 # about as wide: nothing else has to move
                    left += 0.0 if n == last else float(round((ow - nw) / 2))
                else:
                    shift += float(round(nw - ow))
            else:                                       # put in between
                joined = "join" in ((segs[n - 1][1].get("rk") if n else None), (segs[n + 1][1].get("lk") if n < last else None))
                g = 0.0 if joined else float(round(self.lgap))
                left = (w["a0"] if n == 0 else segs[n - 1][1]["a1"] + g) + shift
                shift += float(round(nw)) + g
            for i, g in enumerate(recs):
                parts.append((g, left - w["a0"]))
                roles.append(kind)
                left += g["a1"] - g["a0"] + (sp[i] if i < len(sp) else 0.0)
        parts.roles, parts.erase, parts.grow = roles, erase, shift
        return parts

    def _reads_as(self, parts, w, tok, slack=1):
        """Does the changed word read as `tok`? The rest of the word is the ink that was there, so what has
        to read right is the part that was written anew. (The text reader sees the word alone here and may
        read the rest differently than it did on the page: a slash as a bar, a 9 as a 2.)"""
        try:
            got, want = _norm(self.reader(self._picture(parts))), _norm(tok)
            if got == want:
                return True
            if "reads" not in w:
                w["reads"] = _norm(self.reader(self._picture([(w, 0.0)])))
            was, old = w["reads"], w["tok"]
            ops = difflib.SequenceMatcher(None, old, tok, autojunk=False).get_opcodes()
            if len(was) == len(old) and got == "".join(was[i1:i2] if tag == "equal" else _norm(tok[j1:j2]) for tag, i1, i2, j1, j2 in ops):
                return True                             # the word as it read before, with exactly the change
            new = {j for tag, _, _, j1, j2 in ops if tag != "equal" for j in range(j1, j2)}
            like = lambda a, b: difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()
            if not new:                                 # only taken out: it reads like the new text, and less like the old
                return like(want, got) >= 0.8 and like(want, got) > like(_norm(old), got) and like(want, got) > like(want, was)
            if len(want) != len(tok) or abs(len(got) - len(want)) > abs(len(was) - len(old)) + slack:
                return False
            # the new characters are read, where they were put...
            hit = {j for a, b, n in difflib.SequenceMatcher(None, want, got, autojunk=False).get_matching_blocks() for j in range(a, a + n)}
            if not new <= hit:
                return False
            # ...and that is news: the word did not read like this before the change
            before = {j for a, b, n in difflib.SequenceMatcher(None, want, was, autojunk=False).get_matching_blocks() for j in range(a, a + n)}
            return not new <= before
        except Exception:
            return False

    def _within(self, L, w, tok, used, deep):
        """Word `w` of line L is to say `tok`. If that is a change inside the word, keep its ink and write
        only the changed characters. -> ("within", _Parts) | ("try", _Parts()) when not deep | ("none", _Parts())
        when the new characters could not be written | None (not a change inside the word, or the word cannot
        be cut between its characters: it is then replaced as a whole)."""
        old = w["tok"]
        if len(old) < 2 or not tok or old == tok or difflib.SequenceMatcher(None, old, tok, autojunk=False).ratio() < 0.5:
            return None
        key = (id(w), tok)
        if key in self._win:
            return self._win[key]
        plan = _inside(old, tok, self._cuts_at(w))
        if not any(p[0] == "keep" for p in plan):
            return None
        changed = {i for p in plan if p[0] == "new" for i in range(p[1], p[2])}
        segs = []
        for p in plan:
            g = self._sub(w, p[1], p[2]) if p[2] > p[1] else None
            if p[2] > p[1] and g is None:
                return None
            segs.append(("keep", g) if p[0] == "keep" else ("new", g, p[3]))
        fills = {n: self._fills(L, w, sg[2], sg[1], changed, used) for n, sg in enumerate(segs) if sg[0] == "new" and sg[2]}
        bare = [n for n, f in fills.items() if not f]   # nothing on the page can stand for these
        if not self.reader:                             # no way to check: only letters written on their own are used
            if bare or any(f[0][0] != "letters" for f in fills.values()):
                self._lack[tok] = sorted({segs[n][2] for n, f in fills.items() if not f or f[0][0] != "letters"})
                return "none", _Parts()
            parts = self._lay(w, segs, {n: f[0] for n, f in fills.items()})
            used += [id(g) for (g, _), r in zip(parts, parts.roles) if r != "stay"]
            return "within", parts
        if bare and not self.writer:
            self._lack[tok] = sorted({segs[n][2] for n in bare})
            return "none", _Parts()
        if not deep:
            return "try", _Parts()
        done = None
        if not bare:
            seen = set()
            for t in range(4):
                chosen = {n: f[min(t, len(f) - 1)] for n, f in fills.items()}
                sig = tuple(id(g) for n in sorted(chosen) for g in chosen[n][1])
                if sig in seen:
                    continue
                seen.add(sig)
                parts = self._lay(w, segs, chosen)
                if self._reads_as(parts, w, tok):
                    done = parts
                    break
        if done is None and self.writer:                # the model writes what the page does not have
            ask = bare or sorted(fills)
            try:
                for attempt in range(5):
                    chosen = {n: f[0] for n, f in fills.items() if f}
                    for n in ask:
                        olds, text = segs[n][1], segs[n][2]
                        tall = float(olds["ys"].max() - olds["ys"].min() + 1) if olds is not None and _tall(text) and _tall(olds["tok"]) else None
                        g = self._drawn(text, attempt, tall)
                        if g is None:
                            break
                        chosen[n] = ("model", [g])
                    else:
                        parts = self._lay(w, segs, chosen)
                        if self._reads_as(parts, w, tok, 0):
                            done = parts
                            break
            except Exception as e:
                if self.P.verbose:
                    print("handwriting model failed", repr(e))
                return None                             # it failed this time: nothing is remembered
        if done is None:                                # the rest of the word is not rewritten to get it done
            self._win[key] = ("none", _Parts())
            self._tried.add(tok)
            self._lack[tok] = sorted({segs[n][2] for n in (bare or fills)})
            return self._win[key]
        self._win[key] = ("within", done)
        used += [id(g) for (g, _), r in zip(done, done.roles) if r != "stay"]
        return self._win[key]

    def _drawn(self, text, attempt, tall=None):
        """One attempt of the host's handwriting model at `text`, as a record that can be drawn, or None."""
        samples = [(q["tok"], self._picture([(q, 0.0)])) for q in self._samples(like=text)]
        ink = self.writer(text, samples, attempt)
        g = None if ink is None else self._inked(np.clip(np.asarray(ink, np.float32), 0, 1), text, tall)
        if g is not None:                               # a few characters: it must not have written more than that
            cols = g["own"].any(axis=0)
            groups = int((cols[1:] & ~cols[:-1]).sum()) + int(cols[0])
            if groups > len(text) or (tall and g["a1"] - g["a0"] > 1.15 * tall * len(text)):
                return None
        return g

    def _reads(self, parts, tok):
        try:
            return _norm(self.reader(self._picture(parts))) == _norm(tok)
        except Exception:
            return False

    # ---- 5a. parts of words
    def _letters_in(self, w):
        """Where the letters of a word begin and end, as far as its strokes show it: at pen lifts and at thin
        joining strokes. -> [(letter index, column where ink ends before it, column where ink starts, kind,
        height of the joining stroke above what the word stands on)], the word's edges included."""
        if "seg" in w:
            return w["seg"]
        w["seg"] = seg = []
        tok, L = w["tok"], self.lines[w["line"]]
        x0, x1 = int(w["xs"].min()), int(w["xs"].max()) + 1
        y0, y1 = int(w["ys"].min()), int(w["ys"].max()) + 1
        n = x1 - x0
        if len(tok) < 2 or n < 4:
            return seg
        m = np.zeros((y1 - y0, n), bool)
        m[w["ys"] - y0, w["xs"] - x0] = True
        cnt = m.sum(axis=0)
        pm = np.pad(m, ((1, 0), (0, 0)))
        strokes = (pm[1:] & ~pm[:-1]).sum(axis=0)       # strokes crossing each column
        mid = (m * np.arange(y1 - y0)[:, None]).sum(axis=0) / np.maximum(cnt, 1) + y0
        _, p = self._ap(L, np.arange(x0, x1), mid)
        thin = (strokes == 1) & (cnt <= max(2.0, 1.6 * self.pen)) & (p <= w["base"] + 0.1 * self.lh)
        cand, x = [(0, 0, "edge", 0.0)], 0             # (ink ends, ink starts, kind, height)
        while x < n:
            e = x
            if cnt[x] == 0:
                while e < n and cnt[e] == 0:
                    e += 1
                cand.append((x, e, "gap", 0.0))
            elif thin[x]:
                while e < n and thin[e]:
                    e += 1
                if e - x >= 2 and x > 0 and e < n and cnt[x - 1] > 0 and cnt[e] > 0:
                    c = (x + e) // 2
                    cand.append((c, c, "join", float(p[c] - w["base"])))
            x = max(e, x + 1)
        cand.append((n, n, "edge", 0.0))
        k, nl = len(cand), len(tok)
        pr = np.cumsum([0.0] + [_wide(c) for c in tok])
        ink = sum(cand[j + 1][0] - cand[j][1] for j in range(k - 1))
        unit = ink / pr[-1]
        skip = np.cumsum([0.0] + [1.0 if c[2] == "gap" else 0.15 if c[2] == "join" else 0.0 for c in cand])
        INF = 1e18
        best = np.full((k, nl + 1), INF)
        back = {}
        best[0, 0] = 0.0
        for j in range(1, k):
            for i in range(1, nl + 1):
                for j0 in range(j):
                    wd = cand[j][0] - cand[j0][1] - sum(cand[q][1] - cand[q][0] for q in range(j0 + 1, j))
                    for i0 in range(i):
                        if best[j0, i0] >= INF:
                            continue
                        ex = (pr[i] - pr[i0]) * unit
                        c = best[j0, i0] + (wd - ex) ** 2 / (unit * unit * (pr[i] - pr[i0])) + skip[j] - skip[j0 + 1]
                        if c < best[j, i]:
                            best[j, i] = c
                            back[(j, i)] = (j0, i0)
        if best[k - 1, nl] >= INF:
            return seg
        j, i, path = k - 1, nl, []
        while (j, i) != (0, 0):
            path.append((i, cand[j]))
            j, i = back[(j, i)]
        path.append((0, cand[0]))
        w["segq"] = float(best[k - 1, nl]) / nl
        seg += [(i, c[0] + x0, c[1] + x0, c[2], c[3]) for i, c in reversed(path)]
        return seg

    def _part(self, w, a, b):
        """Letters a..b of word w as a record of its own (cut where `_letters_in` found the letters to part)."""
        seg = {s[0]: s for s in self._letters_in(w)}
        key = ("part", a, b)
        if key not in w:
            L = self.lines[w["line"]]
            xa, xb = seg[a][2], seg[b][1]
            sel = (w["xs"] >= xa) & (w["xs"] < xb)
            xs, ys = w["xs"][sel], w["ys"][sel]
            if len(xs) < 3:
                w[key] = None
            else:
                al, _ = self._ap(L, xs, ys)
                tok = w["tok"][a:b]
                w[key] = {"tok": tok, "line": w["line"], "k": w["k"], "xs": xs, "ys": ys, "a0": float(al.min()),
                          "a1": float(al.max()) + 1.0, "base": w["base"], "stand": w["stand"] and any(c.isalnum() for c in tok),
                          "lk": seg[a][3], "rk": seg[b][3], "lh": seg[a][4], "rh": seg[b][4],
                          "first": a == 0, "last": b == len(w["tok"]), "q": w.get("segq", 9.0), "wide": int(xb - xa)}
        return w[key]

    def _index(self):
        """Every run of letters that can be cut out of a word of the page."""
        if self._pidx is None:
            self._pidx = {}
            for recs in self.words.values():
                for w in recs:
                    at = [s[0] for s in self._letters_in(w)]
                    if w.get("segq", 9.0) > 0.6:        # the letters of this word could not be placed well
                        continue
                    for a, b in itertools.combinations(at, 2):
                        if (a, b) != (0, len(w["tok"])):
                            self._pidx.setdefault(w["tok"][a:b], []).append((w, a, b))
        return self._pidx

    def _plans(self, tok):
        """Ways to write `tok` from parts of the page's words, best first: [[(part, offset along)], ...]"""
        idx = self._index()
        n, top = len(tok), 3 if len(tok) < 9 else 4
        splits = []

        def walk(i, cuts):
            if i == n:
                splits.append(cuts)
                return
            if len(cuts) >= top or len(splits) > 300:
                return
            for j in range(n, i, -1):
                if tok[i:j] in idx:
                    walk(j, cuts + [(i, j)])
        walk(0, [])
        plans = []
        for cuts in splits:
            if len(cuts) < 2:
                continue
            parts, cost, prev, x = [], 3.0 * (len(cuts) - 1), None, 0
            for n_c, (i, j) in enumerate(cuts):
                best = None
                for w, a, b in idx[tok[i:j]]:
                    g = self._part(w, a, b)
                    if g is None:
                        continue
                    c = g["q"]
                    c += 0.0 if (i == 0) == g["first"] else 0.7 if g["lk"] == "join" or i == 0 else 0.2
                    c += 0.0 if (j == n) == g["last"] else 0.7 if g["rk"] == "join" or j == n else 0.2
                    if prev is not None:
                        both = prev["rk"] == "join" and g["lk"] == "join"
                        c += min(3.0, abs(prev["rh"] - g["lh"]) / max(self.pen, 1.0)) if both else \
                            0.3 if prev["rk"] != "join" and g["lk"] != "join" else 1.0
                    if best is None or c < best[0]:
                        best = (c, g)
                if best is None:
                    break
                c, g = best
                if prev is not None:
                    both = prev["rk"] == "join" and g["lk"] == "join"
                    x += 0 if both else int(round(self.lgap * (1.0 if prev["rk"] != "join" and g["lk"] != "join" else 0.5)))
                parts.append((g, float(x)))
                x += g["wide"]
                cost += c
                prev = g
            else:
                plans.append((cost, parts))
        plans.sort(key=lambda t: t[0])
        return [p for _, p in plans]

    # ---- 5b. a handwriting model
    def _model(self, L, tok):
        """Ask the host's handwriting model for the word, in this hand. -> parts, None (it could not write the
        word legibly) or False (it failed)"""
        try:
            samples = [(w["tok"], self._picture([(w, 0.0)])) for w in self._samples()]
            for attempt in range(5 if self.reader else 1):
                ink = self.writer(tok, samples, attempt)       # how much ink at each pixel, 0..1, at the page's scale
                if ink is None:
                    return None
                rec = self._inked(np.clip(np.asarray(ink, np.float32), 0, 1), tok)
                if rec is not None and (not self.reader or self._reads([(rec, 0.0)], tok)):
                    return [(rec, 0.0)]                 # kept only if it reads as the word that was meant
        except Exception as e:
            if self.P.verbose:
                print("handwriting model failed", repr(e))
            return False
        return None

    def _samples(self, most=12, like=""):
        """Words that show the hand best: long, read with confidence, on lines that can be edited.
        like: what is to be written; for numbers, the page's numbers come first."""
        ws = [w for recs in self.words.values() for w in recs]
        if any(c.isdigit() for c in like):
            ws = [w for w in ws if len(w["tok"]) >= 2]
            ws.sort(key=lambda w: (not any(c.isdigit() for c in w["tok"]), -len(w["tok"])))
        else:
            ws = [w for w in ws if any(c.isalpha() for c in w["tok"])]
            ws.sort(key=lambda w: -len(w["tok"]))
        return ws[:most]

    def _inked(self, ink, tok, tall=None):
        """A drawn word (amount of ink per pixel) as a record that `_put` can draw: the page's own ink
        darkness and softness, so it sits on the paper like the writing around it.
        tall: how high its ink is to be, in pixels (a digit put into a number is as tall as the one it replaces)."""
        ys, xs = np.nonzero(ink > 0.5)
        if len(xs) < 6:
            return None
        if tall:                                        # a digit or a capital: one shape, without specks around it,
            full = ink / max(float(np.percentile(ink[ink > 0.5 * ink.max()], 85)), 0.3)       # its thin strokes included
            comps = sorted(sc.components(full > 0.3), key=lambda c: -len(c[0]))
            keep = np.zeros(ink.shape, bool)
            for cy, cx in comps:
                if len(cy) >= 0.2 * len(comps[0][0]):
                    keep[cy, cx] = True
            ink = ink * sc.dilate(keep, 2)
            ys, xs = np.nonzero((full > 0.5) & sc.dilate(keep, 2))
        R = self.R
        ink = ink[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        mine = self._body(ink > 0.5)
        if tall:
            f = float(np.clip(tall / ink.shape[0], 0.4, 2.5))
            ink = sc.resize(ink, max(2, int(round(ink.shape[0] * f))), max(2, int(round(ink.shape[1] * f))))
        elif self.body and mine and sum(c.islower() for c in tok) >= 2:       # as large as the writer writes
            # the model writes at the scale it was shown; the measure is rough, so it only nudges the size
            f = float(np.clip(math.sqrt(self.body / mine), 0.9, 1.2))
            if abs(f - 1.0) > 0.06:
                ink = sc.resize(ink, max(2, int(round(ink.shape[0] * f))), max(2, int(round(ink.shape[1] * f))))
        ink = np.pad(ink, R + 1)
        soft = ink / max(float(np.percentile(ink[ink > 0.5 * ink.max()], 85)), 0.3)       # as dark as the writer's strokes
        depth = self.depth[None, None, :]              # how much the writer's pen darkens the paper, per colour
        tr = (1.0 - np.clip(soft, 0, 1)[..., None] * depth).astype(np.float32)
        own = soft > 0.5
        halo = soft > 0.02
        tr[~halo] = 1.0
        h, wd = own.shape
        foot = self._foot(*np.nonzero(own)[::-1], any(c in TAILS for c in tok))
        return {"tok": tok, "tr": tr, "halo": halo, "own": own, "px": 0, "py": 0, "a0": 0.0, "a1": float(wd - 2 * (R + 1)),
                "anchor": (wd / 2.0, foot), "stand": True, "line": None}

    @staticmethod
    def _width(parts):
        return max(off + g["a1"] - g["a0"] for g, off in parts) if parts else 0.0

    def _plan(self, L, new, mode="real", deep=True):
        """-> (items, erase): items = [(token, left edge along the line, kind, parts, old index or None)]"""
        if not L.ok:                                    # a signature, a mark, or writing that could not be analysed
            raise ValueError(LOCKED + self.why.get(L.idx, "this handwriting could not be analysed reliably"))
        if not isinstance(new, str):
            raise ValueError("the new text is not text")
        old, toks = L.tokens, new.split()
        W = L.words
        gap = L.gap if L.gap is not None else self.gap
        items, erase, used = [], set(), []
        if mode != "real":
            if toks != old:
                raise ValueError("test modes redraw the existing text")
            for i, t in enumerate(old):
                kind, parts = self._source(L, t, used, skip={id(W[i])})
                items.append((t, W[i]["a0"], kind, parts, None))
            return items, set(range(len(old)))
        if len(toks) == len(old):                       # word for word
            ops = [("equal" if a == b else "replace", i, i + 1, i, i + 1) for i, (a, b) in enumerate(zip(old, toks))]
        else:
            ops = difflib.SequenceMatcher(None, old, toks, autojunk=False).get_opcodes()
        before = lambda i: W[i]["a0"] - W[i - 1]["a1"] if 0 < i < len(old) else gap
        gone = {i for tag, i1, i2, _, _ in ops if tag != "equal" for i in range(i1, i2)}
        x = None
        for tag, i1, i2, j1, j2 in ops:
            if tag == "equal":
                for i in range(i1, i2):
                    x = W[0]["a0"] if x is None else x + before(i)
                    delta = float(round(x - W[i]["a0"]))
                    items.append((old[i], W[i]["a0"] + delta, "keep" if delta == 0 else "move", [(W[i], 0.0)], i))
                    if delta:
                        erase.add(i)
                    x = W[i]["a1"] + delta
            else:
                erase.update(range(i1, i2))
                for n, j in enumerate(range(j1, j2)):
                    i = i1 + n
                    x = W[0]["a0"] if x is None else x + (before(i) if i < i2 or n == 0 else gap)
                    # a change inside a word: its ink stays, only the changed characters are written anew
                    got = self._within(L, W[i], toks[j], used, deep) if i2 - i1 == j2 - j1 else None
                    if got is not None and got[0] == "within":
                        delta = float(round(x - W[i]["a0"]))
                        items.append((toks[j], W[i]["a0"] + delta, "within", got[1], i))
                        erase.discard(i)
                        grow = got[1].grow              # a little wider or narrower: the words after it stay where they are
                        if i + 1 < len(old) and -0.35 * self.lh <= grow <= min(0.35 * self.lh, 0.4 * before(i + 1)):
                            grow = 0.0
                        x = W[i]["a1"] + delta + grow
                        continue
                    x = float(round(x))
                    if got is not None and got[0] == "none" and any(id(q) != id(W[i]) for q in self.words.get(toks[j], [])):
                        got = None                      # the same word is written elsewhere on the page: that is real ink
                    kind, parts = got if got is not None else self._source(L, toks[j], used, deep=deep, gone=gone)
                    items.append((toks[j], x, kind, parts, None))
                    x += self._width(parts)
        return items, erase

    def _fit(self, L, items):
        if not items:
            return None
        right = max(x + self._width(parts) for _, x, _, parts, _ in items)
        old_r = max(w["a1"] for w in L.words)
        if right <= old_r + 1:
            return None
        P = self.P
        end = L.p0 + right * L.u
        if not (0 <= end[0] < P.W - 1):
            return "runs past the edge of the page"
        mine = self._own_global(L)
        ys, xs = np.nonzero(self.mask & ~mine)
        a, p = self._ap(L, xs, ys)
        b = self._base(L, a)
        hit = (a > old_r + 2) & (a < right + 0.3 * L.hh) & (p < b + 0.3 * L.hh) & (p > b - 1.5 * L.hh)
        return "runs into what is written next to it" if int(hit.sum()) >= 3 else None

    def _own_global(self, L):
        m = np.zeros(self.mask.shape, bool)
        for w in L.words:
            m[w["ys"], w["xs"]] = True
        return m

    def editable(self, idx):
        L = self.lines.get(idx)
        return L is not None and L.ok

    def preview(self, idx, new, deep=False):
        """What an edit would do. deep False is quick (for every keystroke): words that are not on the page
        are only listed under `pending`; deep True really puts them together, as `edit` will."""
        L = self.lines[idx]
        if not L.ok:
            return {"ok": False, "hand": True}
        items, _ = self._plan(L, new, deep=deep)
        n = lambda kinds: sum(len(t) for t, _, k, _, _ in items if k in kinds)
        of = lambda kind: {t for t, _, k, _, _ in items if k == kind}
        kept, moved, page, joined, model = n(("keep",)), n(("move",)), n(("page", "letters")), of("pieces"), of("model")
        for t, x, k, parts, _ in items:                 # words changed inside
            if k == "within":
                for (g, off), role in zip(parts, parts.roles):
                    if role == "stay":
                        still = round(x + off - g["a0"]) == 0
                        kept, moved = kept + len(g["tok"]) * still, moved + len(g["tok"]) * (not still)
                    elif role == "letters":
                        page += len(g["tok"])
                    else:
                        (joined if role == "pieces" else model).add(t if role == "pieces" else g["tok"])
        return {"ok": True, "hand": True, "kept": kept, "moved": moved, "page": page,
                "joined": sorted(joined), "simulated": sorted(model), "pending": sorted(of("try")),
                "inside": sorted({t for t, _, k, p, _ in items if k == "try" and isinstance(p, _Parts)}),
                "unavailable": sorted(of("none")), "failed": sorted(of("none") & self._tried),
                "stuck": sorted({t for t, _, k, p, _ in items if k == "none" and isinstance(p, _Parts)}),
                "lack": sorted({c for t, _, k, p, _ in items if k == "none" and isinstance(p, _Parts) for c in self._lack.get(t, [])}),
                "model": bool(self.writer), "fit": None if of("try") else self._fit(L, items)}

    def edit(self, idx, new, mode="real"):
        P = self.P
        L = self.lines[idx]
        items, erase = self._plan(L, new, mode)
        missing = sorted({t for t, _, k, _, _ in items if k == "none"})
        tried = sorted({t for t, _, k, _, _ in items if k == "try"})
        if tried:                                       # cannot happen: `_plan` is asked to put every word together
            raise ValueError("%s could not be put together" % ", ".join(repr(t) for t in tried))
        stuck = sorted({t for t, _, k, p, _ in items if k == "none" and isinstance(p, _Parts)})
        lack = sorted({c for t in stuck for c in self._lack.get(t, [])})
        if lack:
            raise ValueError("only the changed part of a word is written anew, and %s could not be written legibly in "
                             "this handwriting: it is not on this page" % ", ".join(repr(c) for c in lack))
        if stuck:
            raise ValueError("%s: the change inside the word could not be made so that it still reads right, and the "
                             "rest of the word is not rewritten to get it done" % ", ".join(repr(t) for t in stuck))
        if missing:
            raise ValueError(("%s is" if len(missing) == 1 else "%s are") % ", ".join(repr(t) for t in missing)
                             + " not written anywhere on this page in this handwriting and could not be put together "
                             "from other words, so it cannot be written here")
        fit = self._fit(L, items) if mode == "real" else None
        if fit:
            raise ValueError("the new text is longer than the free space: it " + fit)
        before = P.out.copy(), P.ink_set.copy(), P.ink_clear.copy()
        prev = self._px.get(idx)
        try:
            if prev is not None:                        # edited before: the plan is for the line as it was scanned
                P.out[prev], P.ink_set[prev], P.ink_clear[prev] = P.rgb[prev], False, False
            wipes = [L.words[i] for i in sorted(erase)]
            for tok, x, kind, parts, old_i in items:    # of a word changed inside, only what goes or moves
                if kind == "within":
                    wipes += list(parts.erase) + [g for (g, off), r in zip(parts, parts.roles)
                                                  if r == "stay" and round(x + off - g["a0"]) != 0]
            self._wipe(L, wipes)
            report = []
            for tok, x, kind, parts, old_i in items:
                if kind == "keep":
                    report += [(c, "untouched") for c in tok]
                    continue
                if kind == "within":
                    for (g, off), role in zip(parts, parts.roles):
                        if role == "stay":
                            d = int(round(x + off - g["a0"]))
                            if d:                       # moved along the line, as it is
                                self._put(g, int(round(d * L.u[0])), int(round(d * L.u[1])))
                            report += [(c, "moved" if d else "untouched") for c in g["tok"]]
                            continue
                        dx, dy = self._shift(L, g, x + off, L.words[old_i]["base"])
                        self._put(g, dx, dy)
                        if role == "model":
                            report.append((g["tok"], "font: written by the handwriting model in this hand"))
                        else:
                            src = ("letters written on line %d" if role == "letters" else "pieces: cut out of a word on line %d") % g["line"]
                            report += [(c, src) for c in g["tok"]]
                    continue
                for g, off in parts:
                    dx, dy = self._shift(L, g, x + off)
                    self._put(g, dx, dy)
                if kind == "move":
                    report += [(c, "moved") for c in tok]
                elif kind == "model":
                    report.append((tok, "font: written by the handwriting model in this hand"))
                else:
                    src = {"page": "the same word from line %d", "letters": "letters written on line %d",
                           "pieces": "pieces: parts of words such as on line %d"}[kind] % parts[0][0]["line"]
                    report += [(c, src) for c in tok]
            ys, xs = np.nonzero((P.out != P.rgb).any(axis=2) & ((P.out != before[0]).any(axis=2) | self._was(prev)))
            self._px[idx] = (ys, xs)
            ys, xs = np.nonzero((P.out != before[0]).any(axis=2))
            if len(xs):
                b, n = self._boxes.get(idx), (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
                self._boxes[idx] = n if b is None else (min(b[0], n[0]), min(b[1], n[1]), max(b[2], n[2]), max(b[3], n[3]))
            return report
        except Exception:
            P.out[:], P.ink_set[:], P.ink_clear[:] = before
            raise

    def _was(self, px):
        m = np.zeros((self.P.H, self.P.W), bool)
        if px is not None:
            m[px] = True
        return m

    def changed_box(self, idx, pad=2):
        """Pixel box around what the edits of this line changed (None if nothing is changed now)."""
        P = self.P
        b = self._boxes.get(idx)
        if b is None:
            return None
        ys, xs = np.nonzero(np.abs(P.out[b[1]:b[3], b[0]:b[2]] - P.rgb[b[1]:b[3], b[0]:b[2]]).max(axis=2) > 0)
        if not len(xs):
            return None
        return (max(0, b[0] + int(xs.min()) - pad), max(0, b[1] + int(ys.min()) - pad),
                min(P.W, b[0] + int(xs.max()) + 1 + pad), min(P.H, b[1] + int(ys.max()) + 1 + pad))
