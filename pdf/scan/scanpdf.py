"""Scanned pages: the PyMuPDF side of scancore.

scancore.py works on plain pixels. This module finds the scan picture on a page, renders the page on
that picture's own pixel grid, has the text read (the on-device OCR helper on the desktop, or text
recognition supplied by the host), supplies the fonts, and writes an edit back into the PDF in the same
form the scan itself uses.

The same file runs in the desktop editor and, under Pyodide, in the web version.
"""
import json
import os
import shutil
import subprocess
import tempfile

import numpy as np
import pymupdf as fitz

import fontindex
import scancore

HERE = os.path.dirname(os.path.abspath(__file__))
OCR_SRC = os.path.join(HERE, "ocr.swift")
OCR_BIN = os.path.join(HERE, "bin", "ocr")
FONT_DIRS = ["/System/Library/Fonts", "/Library/Fonts", os.path.expanduser("~/Library/Fonts"),
             "C:/Windows/Fonts", "/usr/share/fonts", os.path.expanduser("~/.fonts")]
EXTRA_FONT_DIRS = []            # a host may add folders of font files here, then call reset_fonts()
# (PostScript name, tried first when pairing shapes with letters)
CANDIDATES = [
    ("ArialMT", True), ("Arial-BoldMT", False), ("Helvetica", False), ("Helvetica-Bold", False),
    ("HelveticaNeue", False), ("HelveticaNeue-Bold", False), ("ArialNarrow", False), ("ArialNarrow-Bold", False),
    ("TimesNewRomanPSMT", True), ("TimesNewRomanPS-BoldMT", False), ("Georgia", False), ("Georgia-Bold", False),
    ("Verdana", False), ("Verdana-Bold", False), ("Tahoma", False), ("Tahoma-Bold", False),
    ("TrebuchetMS", False), ("TrebuchetMS-Bold", False), ("CourierNewPSMT", True), ("CourierNewPS-BoldMT", False),
]
BUILTIN = [("Helvetica", "helv", True), ("Helvetica-Bold", "hebo", False), ("Times-Roman", "tiro", True),
           ("Times-Bold", "tibo", False), ("Courier", "cour", True), ("Courier-Bold", "cobo", False)]


class ScanUnavailable(Exception):
    """Scanned pages cannot be read on this computer (the message says why)."""


# ------------------------------------------------------------------ fonts

class Face:
    """A PyMuPDF font in the shape scancore.FontModel expects."""

    def __init__(self, font):
        self.font = font

    def advance(self, ch):
        return self.font.glyph_advance(ord(ch))

    def has_glyph(self, ch):
        return bool(self.font.has_glyph(ord(ch)))

    def _cell(self, size, pad):
        return int(np.ceil(1.15 * size)), int(np.ceil(0.45 * size))

    def render(self, text, size, pad, fx, fy):
        return self.render_many([text], size, pad, fx, fy)[0]

    def render_many(self, chars, size, pad, fx=0.0, fy=0.0):
        """Coverage picture of each text, all drawn on one page (one render instead of one per letter)."""
        asc, desc = self._cell(size, pad)
        h = asc + desc + 2 * pad
        out = []
        for start in range(0, len(chars), 48):
            part = chars[start:start + 48]
            ws = [int(np.ceil(self.font.text_length(t, fontsize=size))) + 2 * pad + 2 for t in part]
            doc = fitz.open()
            page = doc.new_page(width=sum(ws), height=h)
            tw = fitz.TextWriter(page.rect)
            x, cells = 0, []
            for t, w in zip(part, ws):
                tw.append((x + pad + fx, pad + asc + fy), t, font=self.font, fontsize=size)
                cells.append((x, w))
                x += w
            tw.write_text(page)
            pm = page.get_pixmap(colorspace=fitz.csGRAY, alpha=False)
            a = 1.0 - np.frombuffer(pm.samples, np.uint8).reshape(pm.h, pm.w).astype(np.float32) / 255.0
            doc.close()
            out += [(a[:, x0:x0 + w].copy(), pad + fx, pad + asc + fy) for x0, w in cells]
        return out


_models = None


def fonts():
    """Candidate typefaces: the installed look-alikes of common document fonts, else MuPDF's built-ins."""
    global _models
    if _models is None:
        idx = fontindex.build_index(EXTRA_FONT_DIRS + FONT_DIRS)
        _models = {}
        for name, first in CANDIDATES:
            if name in idx:
                try:
                    _models[name] = scancore.FontModel(name, Face(fitz.Font(fontbuffer=fontindex.load_face(*idx[name]))), first=first)
                except Exception:
                    pass
        if not any(m.first for m in _models.values()):
            for name, code, first in BUILTIN:
                _models.setdefault(name, scancore.FontModel(name, Face(fitz.Font(code)), first=first))
    return _models


def reset_fonts():
    """Look for fonts again on next use (after the host added font files)."""
    global _models
    _models = None


# ------------------------------------------------------------------ OCR

def ensure_ocr():
    """Path of the on-device OCR helper, compiling it once if needed."""
    if os.path.exists(OCR_BIN) and (not os.path.exists(OCR_SRC) or os.path.getmtime(OCR_BIN) >= os.path.getmtime(OCR_SRC)):
        return OCR_BIN
    swiftc = shutil.which("swiftc")
    if not swiftc or not os.path.exists(OCR_SRC):
        if os.path.exists(OCR_BIN):
            return OCR_BIN
        raise ScanUnavailable("Reading scanned pages uses the text recognition built into macOS and needs Apple's "
                              "command line tools once. Run: xcode-select --install, then restart the editor.")
    os.makedirs(os.path.dirname(OCR_BIN), exist_ok=True)
    r = subprocess.run([swiftc, "-O", OCR_SRC, "-o", OCR_BIN], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(OCR_BIN):
        raise ScanUnavailable("The text recognition helper could not be built: " + (r.stderr.strip().splitlines() or ["unknown error"])[-1])
    return OCR_BIN


def ocr_png(pm, up=2):
    """PNG of a pixmap enlarged `up` times: recognition is steadier on an enlarged copy."""
    big = fitz.Pixmap(pm, pm.width * up, pm.height * up) if up != 1 else pm
    return big.tobytes("png")


def run_ocr(pm, up=2):
    """OCR a pixmap with the on-device helper; boxes are scaled back to the pixmap."""
    binp = ensure_ocr()
    fd, tmp = tempfile.mkstemp(suffix=".png", prefix="pdfedit_ocr_")
    os.close(fd)
    try:
        with open(tmp, "wb") as fh:
            fh.write(ocr_png(pm, up))
        r = subprocess.run([binp, tmp], capture_output=True)
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    if r.returncode != 0:
        raise ScanUnavailable("Text recognition failed: " + (r.stderr.decode(errors="ignore").strip() or "unknown error"))
    res = json.loads(r.stdout)
    for ln in res["lines"]:
        ln["bbox"] = [v / up for v in ln["bbox"]]
        if ln.get("quad"):
            ln["quad"] = [v / up for v in ln["quad"]]
        for w in ln.get("words") or []:
            w["quad"] = [v / up for v in w["quad"]]
    return res


def read_picture(rgb, up=2):
    """Read a small picture (HxWx3, 0..1) with the on-device helper -> its text. Used to check handwriting
    that was put together: it is kept only if it reads as the word that was meant."""
    a = np.ascontiguousarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    pm = fitz.Pixmap(fitz.csRGB, a.shape[1], a.shape[0], a.tobytes(), False)
    return " ".join(l["text"] for l in run_ocr(pm, up)["lines"])


# ------------------------------------------------------------------ the scan picture on a page

def _orient(m, iw, ih):
    """How the picture sits in the page view: (transpose, flip x, flip y), or None when it is skewed."""
    eps = 1e-3 * max(abs(m.a), abs(m.b), abs(m.c), abs(m.d), 1e-9)
    if abs(m.b) <= eps and abs(m.c) <= eps and abs(m.a) > eps and abs(m.d) > eps:
        return (False, m.a < 0, m.d < 0)
    if abs(m.a) <= eps and abs(m.d) <= eps and abs(m.b) > eps and abs(m.c) > eps:
        return (True, m.c < 0, m.b < 0)
    return None


def to_view(a, orient):
    """Picture pixels -> as seen on the page (a numpy VIEW: writing to the result changes `a`)."""
    t, fx, fy = orient
    if t:
        a = a.swapaxes(0, 1)
    if fx:
        a = a[:, ::-1]
    if fy:
        a = a[::-1]
    return a


def find_scan(page):
    """The picture that makes this page a scan, with its pixel grid in the page view, or None.
    geo: xref, smask, iw, ih, orient, sx, sy (pixels per point), rect (view), kind."""
    best = None
    area = abs(page.rect) or 1.0
    for im in page.get_images(full=True):
        xref, smask, iw, ih = im[0], im[1], im[2], im[3]
        if iw < 200 or ih < 200:
            continue
        try:
            places = page.get_image_rects(xref, transform=True)
        except Exception:
            continue
        if len(places) != 1:
            continue
        m = places[0][1] * page.rotation_matrix                # unit square -> page view
        r = fitz.Rect(0, 0, 1, 1) * m
        r.normalize()
        vis = r & page.rect
        if vis.is_empty or abs(vis) < 0.2 * area:
            continue
        if best is None or iw * ih > best["iw"] * best["ih"]:
            best = {"xref": xref, "smask": smask, "iw": iw, "ih": ih, "m": m, "rect": r, "filter": im[8]}
    if best is None:
        return None
    o = _orient(best["m"], best["iw"], best["ih"])
    vw, vh = (best["ih"], best["iw"]) if (o and o[0]) else (best["iw"], best["ih"])
    best.update(orient=o, vw=vw, vh=vh, sx=vw / best["rect"].width, sy=vh / best["rect"].height)
    if best["sx"] < 0.9 or best["sy"] < 0.9:                    # under ~65 dpi: too coarse to be a text scan
        return None
    return best


def render_grid(page, geo):
    """The page as shown, on the scan's own pixel grid. -> (pixmap, float rgb); sets geo ox/oy/W/H/gx/gy."""
    r = geo["rect"]
    m = fitz.Matrix(geo["sx"], geo["sy"]).pretranslate(-r.x0, -r.y0)
    pm = page.get_pixmap(matrix=m, clip=r, colorspace=fitz.csRGB, alpha=False)
    geo.update(ox=pm.x, oy=pm.y, W=pm.w, H=pm.h, gx=pm.x / geo["sx"] + r.x0, gy=pm.y / geo["sy"] + r.y0)
    return pm, np.frombuffer(pm.samples, np.uint8).reshape(pm.h, pm.w, 3).astype(np.float32) / 255.0


def _stencil(doc, geo):
    """1-bit letter stencil of a layered scan as (bits HxW in picture orientation, paint value), or None."""
    if not geo["smask"]:
        return None
    obj = doc.xref_object(geo["smask"], compressed=True)
    if "/ImageMasktrue" not in obj.replace(" ", ""):
        return None
    W, H = geo["iw"], geo["ih"]
    if doc.xref_get_key(geo["smask"], "Width")[1] != str(W) or doc.xref_get_key(geo["smask"], "Height")[1] != str(H):
        return None
    raw = doc.xref_stream(geo["smask"])
    rb = (W + 7) // 8
    if raw is None or len(raw) != rb * H:
        return None
    bits = np.unpackbits(np.frombuffer(raw, np.uint8).reshape(H, rb), axis=1)[:, :W].copy()
    al = fitz.Pixmap(doc, geo["smask"])
    if (al.width, al.height) != (W, H) or al.n != 1:
        return None
    alpha = np.frombuffer(al.samples, np.uint8).reshape(H, W) > 127
    if not alpha.any() or alpha.all():
        return None
    paint = 1 if float(bits[alpha].mean()) > 0.5 else 0
    if float((bits == paint)[alpha].mean()) < 0.999 or float((bits == paint)[~alpha].mean()) > 0.001:
        return None
    return bits, paint


def _put_stencil(doc, geo, bits):
    W = geo["iw"]
    rb = (W + 7) // 8
    doc.update_stream(geo["smask"], np.packbits(np.pad(bits, ((0, 0), (0, rb * 8 - W))), axis=1).tobytes(), compress=True)
    doc.xref_set_key(geo["smask"], "DecodeParms", "null")


def _pixels(doc, geo):
    """Decoded picture as an HxW (gray) or HxWx3 (RGB) uint8 array, or None for other colour models.
    Sets geo['bilevel'] for 1-bit black-and-white pictures (decoded to 0 / 255)."""
    pm = fitz.Pixmap(doc, geo["xref"])
    if pm.alpha or pm.n not in (1, 3) or (pm.width, pm.height) != (geo["iw"], geo["ih"]):
        return None
    bpc = doc.xref_get_key(geo["xref"], "BitsPerComponent")[1]
    kind, cs = doc.xref_get_key(geo["xref"], "ColorSpace")
    if kind == "xref":
        cs = doc.xref_object(int(cs.split()[0]), compressed=True)
    cs = cs.replace(" ", "")
    # stored samples must be the colour values themselves (no palette, no CMYK)
    direct = cs in ("/DeviceRGB", "/DeviceGray") or cs.startswith(("[/ICCBased", "[/CalRGB", "[/CalGray"))
    if not direct or bpc not in ("8", "1") or (bpc == "1" and pm.n != 1):
        return None
    if doc.xref_get_key(geo["xref"], "ImageMask")[1] == "true":
        return None
    geo["bilevel"] = bpc == "1"
    a = np.frombuffer(pm.samples, np.uint8)
    return a.reshape(pm.height, pm.width, 3).copy() if pm.n == 3 else a.reshape(pm.height, pm.width).copy()


def _put_pixels(doc, geo, arr):
    """Store a picture's pixels losslessly, in the form it had (RGB, gray or 1-bit): no generation loss."""
    xref = geo["xref"]
    if geo.get("bilevel") and arr.ndim == 2:
        W = arr.shape[1]
        data = np.packbits(np.pad(arr > 127, ((0, 0), (0, (-W) % 8))), axis=1).tobytes()
        bpc = "1"
    else:
        data, bpc = np.ascontiguousarray(arr).tobytes(), "8"
    doc.update_stream(xref, data, compress=True)
    for k in ("DecodeParms", "Decode"):
        doc.xref_set_key(xref, k, "null")
    doc.xref_set_key(xref, "BitsPerComponent", bpc)             # the colour space is left as it was


def classify(pdf_bytes, pno, geo, rgb):
    """Decide how edits can be written back, checking it against what the page really shows.
    Sets geo['kind']:
      'layered' : 1-bit letter stencil + ink colours over a paper picture (scanner-app PDFs)
      'plain'   : one lossless picture whose pixels ARE the page: edited in place
      'patch'   : anything else (JPEG, unusual colour models, things drawn over the picture): edits become
                  lossless patches on the scan grid
    -> (paper, exact): the paper under the text for layered scans (else None); the picture's own decoded
       pixels when they are what the page shows (else None), so letters are copied without resampling."""
    geo["kind"] = "patch"
    if geo["orient"] is None:
        return None, None
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        ox, oy, W, H = geo["ox"], geo["oy"], geo["W"], geo["H"]
        img = _pixels(doc, geo)
        st = _stencil(doc, geo)
        if st is not None and img is not None and img.ndim == 3:
            bits, paint = st
            _put_stencil(doc, geo, np.full_like(bits, 1 - paint))
            bare = fitz.open(stream=doc.tobytes(), filetype="pdf")      # a fresh copy: no cached picture
            _, paper = render_grid(bare[pno], dict(geo))
            bare.close()
            on = to_view(bits == paint, geo["orient"])[oy:oy + H, ox:ox + W]
            ink = to_view(img, geo["orient"])[oy:oy + H, ox:ox + W].astype(np.float32) / 255.0
            diff = np.abs(rgb - paper).max(axis=2) > 0.02
            if (on.shape == diff.shape and on.any() and float(diff[~on].mean()) < 0.001 and float(diff[on].mean()) > 0.5
                    and float(np.abs(rgb - ink).max(axis=2)[on].mean()) < 0.01):
                geo["kind"] = "layered"
                return paper, None
            return None, None
        if img is not None and not geo["smask"]:
            view = to_view(img, geo["orient"])[oy:oy + H, ox:ox + W].astype(np.float32) / 255.0
            if view.ndim == 2:
                view = np.repeat(view[..., None], 3, axis=2)
            # the render may differ from the stored pixels by a sub-pixel blur, never by content
            if view.shape == rgb.shape and float((np.abs(rgb - view).max(axis=2) > 0.2).mean()) < 0.003:
                lossy = any(f in str(geo["filter"]) for f in ("DCT", "JPX"))
                geo["kind"] = "patch" if lossy else "plain"
                return None, np.ascontiguousarray(view)
        return None, None
    finally:
        doc.close()


# ------------------------------------------------------------------ writing an edit back

def _calm(P, box, reach=12):
    """Grow a patch box until its border runs over plain paper, so its edge cannot show at any zoom."""
    x0, y0, x1, y1 = box
    g = P.out.mean(axis=2)
    flat = lambda a: a.size == 0 or float(a.max() - a.min()) < 0.06
    for _ in range(reach):
        moved = False
        if y0 > 0 and not flat(g[y0, x0:x1]):
            y0 -= 1; moved = True
        if y1 < P.H and not flat(g[y1 - 1, x0:x1]):
            y1 += 1; moved = True
        if x0 > 0 and not flat(g[y0:y1, x0]):
            x0 -= 1; moved = True
        if x1 < P.W and not flat(g[y0:y1, x1 - 1]):
            x1 += 1; moved = True
        if not moved:
            break
    return x0, y0, x1, y1


def write_back(doc, page, geo, P, boxes):
    """Put the edited pixels into the PDF in the same form the scan itself uses, so old and new text are
    drawn by exactly the same mechanism in every viewer and at every zoom.

    layered : new letter shapes go into the 1-bit stencil and their ink into the colour layer; removed
              letters are cleared from the stencil (the paper layer is never touched)
    plain   : only the changed pixels are changed inside the picture, which stays lossless
    patch   : lossless patches on the scan's pixel grid, on top of the page"""
    boxes = [b for b in boxes if b]
    if not boxes:
        return "nothing to write"
    out8 = (np.clip(P.out, 0, 1) * 255 + 0.5).astype(np.uint8)
    ox, oy, W, H = geo["ox"], geo["oy"], geo["W"], geo["H"]
    if geo["kind"] == "layered":
        bits, paint = _stencil(doc, geo)
        img = _pixels(doc, geo)
        vb = to_view(bits, geo["orient"])[oy:oy + H, ox:ox + W]
        vi = to_view(img, geo["orient"])[oy:oy + H, ox:ox + W]
        setm, clr = P.ink_set, P.ink_clear & ~P.ink_set
        vb[clr] = 1 - paint
        vb[setm] = paint
        vi[setm] = out8[setm]
        _put_stencil(doc, geo, bits)
        _put_pixels(doc, geo, img)
        return "layered scan: letter stencil and ink layer edited in place"
    if geo["kind"] == "plain":
        img = _pixels(doc, geo)
        vi = to_view(img, geo["orient"])[oy:oy + H, ox:ox + W]
        for x0, y0, x1, y1 in boxes:                           # only pixels the edit really changed
            ch = (P.out[y0:y1, x0:x1] != P.rgb[y0:y1, x0:x1]).any(axis=2)
            new = out8[y0:y1, x0:x1] if img.ndim == 3 else np.round(out8[y0:y1, x0:x1].mean(axis=2)).astype(np.uint8)
            if geo.get("bilevel"):
                new = np.where(new > 127, 255, 0).astype(np.uint8)
            vi[y0:y1, x0:x1][ch] = new[ch]
        _put_pixels(doc, geo, img)
        return "plain scan: picture edited in place"
    k = (page.rotation // 90) % 4
    for box in boxes:
        x0, y0, x1, y1 = _calm(P, box)
        reg = np.ascontiguousarray(np.rot90(out8[y0:y1, x0:x1], k=k))      # page content is stored unrotated
        pmx = fitz.Pixmap(fitz.csRGB, reg.shape[1], reg.shape[0], reg.tobytes(), False)
        # a hair inside the pixel boundaries: renderers grow a picture outward to whole pixels, so this lands
        # exactly on the scan grid, where a hair outside would spill one pixel over
        e = 0.01
        rv = fitz.Rect(geo["gx"] + (x0 + e) / geo["sx"], geo["gy"] + (y0 + e) / geo["sy"],
                       geo["gx"] + (x1 - e) / geo["sx"], geo["gy"] + (y1 - e) / geo["sy"])
        page.insert_image(rv * page.derotation_matrix, pixmap=pmx, keep_proportion=False)
    return f"{len(boxes)} lossless patch(es) on the scan grid"


def ink_picture(png):
    """PNG (or JPEG) bytes -> HxWx4 float 0..1. A picture without transparency is taken as dark ink on a
    light ground."""
    pm = fitz.Pixmap(png)
    if pm.colorspace is None or pm.colorspace.n != 3:
        pm = fitz.Pixmap(fitz.csRGB, pm)
    a = np.frombuffer(pm.samples, np.uint8).reshape(pm.h, pm.w, pm.n).astype(np.float32) / 255.0
    if pm.alpha:
        al = a[..., 3:4]
        rgb = np.where(al > 0, a[..., :3] / np.maximum(al, 1e-3), 0) if getattr(pm, "is_premultiplied", False) else a[..., :3]
        return np.concatenate([np.clip(rgb, 0, 1), al], axis=2)
    lum = a[..., :3].mean(axis=2, keepdims=True)
    return np.concatenate([a[..., :3], np.clip((float(np.percentile(lum, 95)) - lum) / 0.5, 0, 1)], axis=2)


# ------------------------------------------------------------------ one scanned page, analysed

class Scan:
    """A scanned page ready for editing: geometry, analysed letters, and the list of its text lines."""

    def __init__(self, pdf_bytes, pno, verbose=False, ocr=None, reader=None, writer=None):
        """ocr: text lines already recognised by the host ({"lines": [...]} on the scan's pixel grid);
        when omitted the on-device helper reads the page.
        reader, writer: optional helpers for handwriting that is not on the page (see handcore.Hand)."""
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        try:
            page = doc[pno]
            self.geo = find_scan(page)
            if self.geo is None:
                raise ValueError("no scan picture on this page")
            pm, rgb = render_grid(page, self.geo)
            self.rotation = page.rotation
            if ocr is None:
                ocr = run_ocr(pm)
        finally:
            doc.close()
        paper, exact = classify(pdf_bytes, pno, self.geo, rgb)
        self.P = scancore.ScanPage(rgb if exact is None else exact, ocr, fonts(), paper=paper, verbose=verbose,
                                   reader=reader, writer=writer)
        self.lines = self.P.describe()

    def view_rect(self, box):
        """Scan-grid pixel box -> rectangle in page view points."""
        g = self.geo
        return [g["gx"] + box[0] / g["sx"], g["gy"] + box[1] / g["sy"], g["gx"] + box[2] / g["sx"], g["gy"] + box[3] / g["sy"]]

    def apply(self, doc, page, edits, stamps=()):
        """Apply {line idx: new text} to a fresh copy of the document. -> {idx: (report, error)}
        stamps: pictures of ink to put on the page as if scanned with it (see `stamp`); a stamp that cannot
        be drawn gets its error stored under "error"."""
        P = self.P
        P.reset()
        res, boxes = {}, []
        for idx, text in edits.items():
            try:
                res[idx] = (P.edit(idx, text), None)
                boxes.append(P.changed_box(idx))
            except Exception as e:
                res[idx] = (None, str(e))
        for st in stamps:
            try:
                boxes.append(self.stamp(st)[2])
            except Exception as e:
                st["error"] = str(e)
        self.how = write_back(doc, page, self.geo, P, boxes)
        return res

    def stamp(self, st, draw=True):
        """st: {"png": bytes with transparency, "cx", "cy", "w", "h" in page view points, "angle" clockwise
        degrees, "seed"}. -> (ink amount, ink colour, box) on the scan grid."""
        g = self.geo
        return self.P.stamp(ink_picture(st["png"]), (st["cx"] - g["gx"]) * g["sx"], (st["cy"] - g["gy"]) * g["sy"],
                            st["w"] * g["sx"], st["h"] * g["sy"], st.get("angle", 0.0), int(st.get("seed", 0)), draw)


# ------------------------------------------------------------------ shared by the desktop and web editors

def hidden_rects(page):
    """Boxes of invisible text (the hidden layer of a 'searchable' scan), in text coordinates: the page
    before its rotation is applied. `hidden_view` gives the same boxes as the reader sees the page."""
    out = []
    try:
        for sp in page.get_texttrace():
            if sp.get("type") == 3 or sp.get("opacity", 1) == 0:
                out.append(fitz.Rect(sp["bbox"]))
    except Exception:
        pass
    return out


def hidden_view(page, rects=None):
    rot = page.rotation_matrix
    return [(fitz.Rect(r) * rot).normalize() for r in (hidden_rects(page) if rects is None else rects)]


def inside(bbox, rects):
    cx, cy = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
    return any(r[0] <= cx <= r[2] and r[1] <= cy <= r[3] for r in rects)


def ui_lines(sc, taken=(), hidden=()):
    """The text lines of an analysed scan in reading order, as an editor shows them.
    taken:  page-view boxes of real (digital) text; a scan line under one is left to the digital editor.
    hidden: page-view boxes of hidden text; a line over one is marked so that text can be kept in step.
    -> dicts: idx, text, font, size (points), bold, color (0xRRGGBB), vbbox (page view), ok, reason, hidden"""
    taken = [fitz.Rect(t) for t in taken]
    hidden = [fitz.Rect(h) for h in hidden]
    hs = sorted(l["bbox"][3] - l["bbox"][1] for l in sc.lines) or [10]
    row = max(4.0, 0.6 * hs[len(hs) // 2])
    out = []
    for l in sorted(sc.lines, key=lambda l: (round((l["bbox"][1] + l["bbox"][3]) / 2 / row), l["bbox"][0])):
        vr = fitz.Rect(sc.view_rect(l["bbox"]))
        if any(abs(vr & t) > 0.3 * abs(vr) for t in taken if not (vr & t).is_empty):
            continue
        r, g, b = (int(round(255 * v)) for v in l.get("color", (0, 0, 0)))
        out.append({"idx": l["idx"], "text": l["text"], "font": l.get("font", ""), "hand": bool(l.get("hand")),
                    "size": l.get("size", vr.height * sc.geo["sy"]) / sc.geo["sy"], "bold": bool(l.get("bold")),
                    "color": (r << 16) | (g << 8) | b, "vbbox": list(vr), "ok": bool(l["ok"]), "reason": l["reason"],
                    "hidden": any(not (vr & h).is_empty for h in hidden)})
    return out


def edit_notes(sc, idx, text, report):
    """What to tell the user about one applied edit. -> (where its letters came from, warning or None)"""
    sm = scancore.summarize(report)
    notes = []
    if sc.P.hand and idx in sc.P.hand.lines:
        if sm["simulated"]:
            n = len(sm["simulated"])
            notes.append(f"{' '.join(sm['simulated'])} {'is' if n == 1 else 'are'} not written anywhere on this page, so "
                         f"{'it was' if n == 1 else 'they were'} written by the handwriting model in this hand. Look at "
                         "it closely: it can differ from the writer's own letters.")
        if sm["joined"]:
            notes.append("Part of this edit is not written on this page as a whole word, so it was put together from "
                         "parts of other words on it. Look at the joins closely.")
        return sm, (" ".join(notes) or None)
    if sm["simulated"]:
        n = len(sm["simulated"])
        notes.append(f"{' '.join(sm['simulated'])} {'is' if n == 1 else 'are'} not printed anywhere on this page in "
                     f"this style, so {'it was' if n == 1 else 'they were'} simulated to match the scan and can look "
                     "slightly cleaner than the real letters.")
    if sm["missing"]:
        notes.append(f"{' '.join(sm['missing'])} could not be drawn: not on this page and not in the matched font.")
    fit = sc.P.preview(idx, text).get("fit")
    if fit:
        notes.append(f"The new text is longer than the free space and {fit}.")
    return sm, (" ".join(notes) or None)


def hand_refusal(pv, model_why=None):
    """Why a handwriting edit cannot be made (pv: a deep preview with words under "unavailable").
    model_why: why the host's handwriting model could not be used, if it has one and it failed."""
    ws = pv["unavailable"]
    model = " The handwriting model was not used: %s." % model_why if model_why else ""
    if pv.get("lack"):                      # a change inside a word: only the changed characters are written anew
        cs = pv["lack"]
        return ("Only the changed part of the word is written anew, and %s %s not written anywhere on this page in "
                "this handwriting%s. The rest of the word is not rewritten to get it done, so the line is left as it is.%s"
                % (", ".join(repr(c) for c in cs), "is" if len(cs) == 1 else "are",
                   ", and the handwriting model did not write %s so that the word reads right" % ("it" if len(cs) == 1 else "them")
                   if pv.get("model") and not model_why else "", model))
    if pv.get("stuck"):
        return ("The change inside %s could not be made so that the word still reads right. The rest of the word is "
                "not rewritten to get it done, so the line is left as it is.%s" % (", ".join(repr(w) for w in pv["stuck"]), model))
    return ("%s %s not written anywhere on this page in this handwriting, and could not be put together from other "
            "words on it%s, so it cannot be written here.%s"
            % (", ".join(repr(w) for w in ws), "is" if len(ws) == 1 else "are",
               " or written legibly by the handwriting model" if pv.get("model") and not model_why else "",
               " The handwriting model was not used: %s." % model_why if model_why else ""))


def sync_hidden(page, items):
    """A searchable scan has hidden text under the picture: make it say what is now printed.
    items: [(box of the line as the reader sees the page, font size, new text)]"""
    if not items:
        return
    rot, derot = page.rotation, fitz.Matrix(page.derotation_matrix)
    page.set_rotation(0)            # work on the page as stored; the reader's view is restored below
    try:
        for box, _, _ in items:
            r = fitz.Rect(box)
            mid = (fitz.Rect(r.x0, r.y0 + 0.3 * r.height, r.x1, r.y1 - 0.3 * r.height) * derot).normalize()
            page.add_redact_annot(mid, fill=False, cross_out=False)
        page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE, graphics=fitz.PDF_REDACT_LINE_ART_NONE,
                              text=fitz.PDF_REDACT_TEXT_REMOVE)
        for box, size, text in items:
            if text.strip():
                r = fitz.Rect(box)
                page.insert_text(fitz.Point(r.x0, r.y1 - 0.2 * r.height) * derot, text, fontsize=max(size, 1.0),
                                 render_mode=3, rotate=rot)
    finally:
        page.set_rotation(rot)
