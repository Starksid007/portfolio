"""Scanned pages for the web editor. Runs under Pyodide in a worker, next to scancore.py, scanpdf.py and
fontindex.py, which are the very files the desktop editor uses (keep them identical).

The page writes the PDF to /doc.pdf once. Text recognition happens in the page (tesseract.js); its words
are handed in here. Results travel as JSON; pictures and PDFs travel as files in the worker's memory."""
import json
import os

import pymupdf as fitz

import scanpdf

UP = 2                      # the picture handed to text recognition is enlarged this much
RULES = "|_-—–=~[]"         # table rules and box edges that recognition reports as letters
FONT_DIR = "/fonts"         # installed fonts supplied by the page (optional)
DOC, OCR_PNG, OUT = "/doc.pdf", "/ocr.png", "/out.pdf"

_data = b""
_scans = {}                 # page number -> {"scan": scanpdf.Scan, "lines": {idx: line}}


def lines_from_words(words, up=UP):
    """Recognised words -> text lines the way the letter analysis wants them: one run of words per line,
    split where a wide gap separates table columns. words: [{"text", "bbox", "conf" 0..100, "line"}]"""
    rows = {}
    for w in words:
        t = (w.get("text") or "").strip()
        b = w.get("bbox")
        if not t or not b or b[2] - b[0] < 2 or b[3] - b[1] < 2:
            continue
        rows.setdefault(w.get("line", 0), []).append((" ".join(t.split()), [v / up for v in b], float(w.get("conf", 0)) / 100.0))
    out = []
    for key in sorted(rows):
        ws = sorted(rows[key], key=lambda w: w[1][0])
        while ws and not ws[0][0].strip(RULES):
            ws.pop(0)
        while ws and not ws[-1][0].strip(RULES):
            ws.pop()
        if not ws:
            continue
        hs = sorted(w[1][3] - w[1][1] for w in ws)
        h = hs[len(hs) // 2]
        run = [ws[0]]
        for w in ws[1:] + [None]:
            if w is not None and w[1][0] - run[-1][1][2] <= 1.2 * h:
                run.append(w)
                continue
            starts, at = [], 0
            for r in run:                           # where each word begins in the line's text
                starts.append(at)
                at += len(r[0]) + 1
            out.append({"text": " ".join(r[0] for r in run),
                        "bbox": [min(r[1][0] for r in run), min(r[1][1] for r in run),
                                 max(r[1][2] for r in run), max(r[1][3] for r in run)],
                        "conf": min(r[2] for r in run),
                        "words": [{"start": s, "bbox": r[1]} for s, r in zip(starts, run)]})
            run = [w]
    return {"lines": out}


def open_doc():
    """A new PDF was written to /doc.pdf."""
    global _data
    with open(DOC, "rb") as fh:
        _data = fh.read()
    _scans.clear()
    return len(_data)


def use_fonts():
    """Font files were written to /fonts: match scanned text against them from now on."""
    scanpdf.EXTRA_FONT_DIRS[:] = [FONT_DIR] if os.path.isdir(FONT_DIR) else []
    scanpdf.reset_fonts()
    return json.dumps(sorted(scanpdf.fonts()))


def prepare(pno):
    """Is this page a scan? If so write the picture for text recognition to /ocr.png. -> JSON"""
    doc = fitz.open(stream=_data, filetype="pdf")
    try:
        page = doc[pno]
        geo = scanpdf.find_scan(page) if page.get_images() else None
        if geo is None:
            return json.dumps({"scan": False})
        pm, _ = scanpdf.render_grid(page, geo)
        with open(OCR_PNG, "wb") as fh:
            fh.write(scanpdf.ocr_png(pm, UP))
        return json.dumps({"scan": True, "width": pm.w * UP, "height": pm.h * UP})
    finally:
        doc.close()


def analyse(pno, words_json, taken_json):
    """Measure the page's letters. taken: page-view boxes of the page's digital text. -> JSON for the editor"""
    ocr = lines_from_words(json.loads(words_json))
    sc = scanpdf.Scan(_data, pno, ocr=ocr)
    doc = fitz.open(stream=_data, filetype="pdf")
    try:
        page = doc[pno]
        hidden = scanpdf.hidden_view(page)          # as the reader sees the page, like `taken`
    finally:
        doc.close()
    taken = [t for t in json.loads(taken_json) if not scanpdf.inside(t, hidden)]
    lines = scanpdf.ui_lines(sc, taken, hidden)
    # recognition also reports specks, stamps and barcodes as short "words": do not clutter the page with them
    lines = [l for l in lines if l["ok"] or len(l["text"].replace(" ", "")) >= 5]
    _scans[pno] = {"scan": sc, "lines": {l["idx"]: l for l in lines}}
    return json.dumps({"scan": True, "kind": sc.geo["kind"], "lines": lines, "hidden": [list(h) for h in hidden],
                       "fonts": sorted({l["font"] for l in lines if l["font"]}),
                       "installed": bool(scanpdf.EXTRA_FONT_DIRS)})


def preview(pno, idx, text):
    return json.dumps(_scans[pno]["scan"].P.preview(idx, text))


def apply(edits_json, stamps_json="{}"):
    """edits: {page: {line idx: new text}}. stamps: {page: [{id, file, cx, cy, w, h, angle, seed}]}, signature
    pictures (PNG files) to blend into the scan. Writes the edited PDF to /out.pdf.
    -> JSON {warnings, prov, failed: {stamp id: why it could not be blended}}"""
    edits, stamps = json.loads(edits_json), json.loads(stamps_json)
    warnings, prov, failed = {}, {}, {}
    doc = fitz.open(stream=_data, filetype="pdf")
    try:
        for pno in sorted(set(edits) | set(stamps), key=int):
            items, marks = edits.get(pno, {}), stamps.get(pno, [])
            for m in marks:
                with open(m["file"], "rb") as fh:
                    m["png"] = fh.read()
            st = _scans[int(pno)]
            sc, page = st["scan"], doc[int(pno)]
            res = sc.apply(doc, page, {int(i): t for i, t in items.items()}, marks)
            failed.update({m["id"]: m["error"] for m in marks if m.get("error")})
            stale = []
            for i, text in items.items():
                rep, err = res[int(i)]
                key = f"{pno}:scan:{i}"
                if err:
                    warnings[key] = "This edit could not be applied: " + err
                    continue
                prov[key], note = scanpdf.edit_notes(sc, int(i), text, rep)
                if note:
                    warnings[key] = note
                line = st["lines"][int(i)]
                if line["hidden"]:
                    stale.append((line["vbbox"], line["size"], text))
            scanpdf.sync_hidden(page, stale)
        with open(OUT, "wb") as fh:
            fh.write(doc.tobytes())                 # object numbers stay as they were: the page keeps using them
    finally:
        doc.close()
    return json.dumps({"warnings": warnings, "prov": prov, "failed": failed})


# ---------------------------------------------------------------- compress a PDF (shrinkpdf.py, as on the desktop)
SHRINK = None


def shrink_open(name, tell=None):
    """The PDF is in /shrink.pdf. tell(done, total) is called while its pictures are worked on."""
    global SHRINK
    import shrinkpdf
    SHRINK = None
    with open("/shrink.pdf", "rb") as fh:
        data = fh.read()
    os.remove("/shrink.pdf")
    SHRINK = shrinkpdf.Shrinker(data, name, tell=tell)
    return json.dumps(SHRINK.info() | {"levels": [n for n, _, _ in shrinkpdf.LEVELS]})


def _shrinker():
    if SHRINK is None:
        raise ValueError("this PDF is no longer held; choose it again")
    return SHRINK


def shrink_size(level):
    return json.dumps(_shrinker().measure(int(level)))


def shrink_pdf(level):
    with open("/shrink_out.pdf", "wb") as fh:
        fh.write(_shrinker().pdf(int(level)))


def shrink_preview(level, page):
    with open("/shrink.jpg", "wb") as fh:
        fh.write(_shrinker().preview(int(level), int(page)))


def shrink_drop():
    global SHRINK
    SHRINK = None
