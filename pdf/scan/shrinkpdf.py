"""Compress a PDF: tidy the file without loss, and store its pictures smaller.

The desktop and the web editor use this same file (keep the two copies identical).

What is done, and what is never done:
  - Every level tidies the file: what is no longer used is dropped, doubles are stored once, everything is packed.
    Nothing a reader can see changes.
  - From the second level on, the pictures are stored again with fewer pixels (no more than so many per inch of
    the size at which the page shows them) and as stronger JPEGs. Each picture is replaced only when that makes
    it lighter, and a stronger level never gives a larger file than a weaker one.
  - Text, lines, fonts, links, form fields and bookmarks are never touched: text stays sharp and can be selected.
  - Pictures that would suffer or grow are left as they are: black-and-white ones (1 bit), masks, pictures in
    print colours (CMYK and the like) and very small ones.
  - The result is never larger than the file that came in: when nothing is gained, the file is returned as it was.
    Nor is it ever larger than tidying alone would make it: then it is the tidied file, its pictures as they were.
  - A PDF that limits what may be done with it (printing, copying) keeps those limits.
"""
import math
import re
import zlib

import pymupdf as fitz

LEVELS = [  # (name, most pixels per inch on the page or None, JPEG quality or None: the pictures as they are)
    ("Original quality", None, None),
    ("Very high", 300, 88),
    ("High", 200, 80),
    ("Good", 150, 72),
    ("Medium", 130, 62),
    ("Reduced", 110, 52),
    ("Small", 96, 44),
    ("Very small", 84, 36),
    ("Smallest", 72, 30),
]
GAIN = 0.9              # a picture is first stored again only when the new one weighs less than this share of it
TINY = 4096             # bytes: pictures lighter than this are left alone
KEEP = 3                # compressed PDFs kept in memory (their sizes are kept for every level)
SAVE = dict(garbage=4, deflate=True, use_objstms=1, no_new_id=True, encryption=fitz.PDF_ENCRYPT_KEEP)      # KEEP: limits on printing or copying stay


class Shrinker:
    """One PDF and its compressed versions. tell(done, total) is called while pictures are worked on."""

    def __init__(self, data, name="document.pdf", tell=None):
        self.data, self.name, self.tell = bytes(data), name, tell
        if not self.data.lstrip()[:5].startswith(b"%PDF-") and b"%PDF-" not in self.data[:1024]:
            raise ValueError("this file doesn't look like a valid PDF")
        try:
            doc = fitz.open(stream=self.data, filetype="pdf")
        except Exception:
            raise ValueError("this file doesn't look like a valid PDF")
        try:
            if doc.needs_pass:
                raise ValueError("this PDF asks for a password; unlock it on the Unlock PDF page first")
            self.pages = doc.page_count
            if not self.pages:
                raise ValueError("this PDF has no pages")
            self.signed = doc.get_sigflags() in (1, 3) or b"/ByteRange" in self.data      # some signed files do not flag it
            self.mended = bool(doc.is_repaired)
            self.pics, self.left = self._pictures(doc)
        finally:
            doc.close()
        self.made, self.sizes, self.stored = {}, {}, {}
        self.versions = {x: [] for x in self.pics}      # per picture: its version at each lossy level, as far as made

    # ------------------------------------------------------------------ what is in the file
    @staticmethod
    def _space(doc, xref):
        """How the picture's colours are described: 'keep' (grey or RGB, the description stays), 'plain' (a colour
        table: stored again as plain grey or RGB), None (print colours and the like: the picture is left alone)."""
        def told(v):                                     # a description given as a reference: what it points to
            ref = re.match(r"\s*(\d+)\s+\d+\s+R\b", v)
            return doc.xref_object(int(ref.group(1)), compressed=True) if ref else v

        def light(v):                                    # grey or RGB, as opposed to print colours and the like
            profile = re.match(r"\s*\[\s*/ICCBased\s*(\d+)\s+\d+\s+R", v)
            if profile:                                  # a colour profile: for grey or RGB, or for print colours
                return doc.xref_get_key(int(profile.group(1)), "N")[1] in ("1", "3")
            return bool(re.match(r"\s*(/Device(RGB|Gray)\b|\[\s*/Cal(RGB|Gray)\b)", v))

        v = told(doc.xref_get_key(xref, "ColorSpace")[1])
        table = re.match(r"\s*\[\s*/Indexed\b(.*)", v, re.S)
        if table:                                        # a colour table: what counts is the colours it is made of
            return "plain" if light(told(table.group(1))) else None
        return "keep" if light(v) else None

    def _pictures(self, doc):
        """-> ({xref: (points wide, points high) of its largest showing on a page}, how many pictures are left alone)
        A page tells which pictures it shows and how large, but not which object each one is. They are told apart
        by their pixel size; two pictures with the same pixel size are both sized for the larger showing, which
        can only keep more pixels than needed, never fewer. No picture is opened for this."""
        shown = {}
        for page in doc:
            try:
                infos = page.get_image_info()
            except Exception:
                continue                                 # a page that cannot be read: its pictures are left alone
            for im in infos:
                a, b, c, d = tuple(im["transform"])[:4]
                key = (im["width"], im["height"])
                w, h = shown.get(key, (0.0, 0.0))
                shown[key] = (max(w, math.hypot(a, b)), max(h, math.hypot(c, d)))
        seen, pics, left = set(), {}, 0
        for pno in range(doc.page_count):
            try:
                items = doc.get_page_images(pno)
            except Exception:
                continue
            for item in items:
                x = item[0]
                if x in seen:
                    continue
                seen.add(x)
                get = lambda k: doc.xref_get_key(x, k)
                try:
                    need = shown.get((int(get("Width")[1]), int(get("Height")[1])))
                    ok = (need is not None and need[0] > 0 and need[1] > 0
                          and get("Subtype")[1] == "/Image" and get("ImageMask")[1] != "true" and get("BitsPerComponent")[1] != "1"
                          and get("Mask")[0] != "array" and len(doc.xref_stream_raw(x)) >= TINY and self._space(doc, x) is not None)
                    soft = get("SMask")
                    if ok and soft[0] == "xref" and doc.xref_get_key(int(soft[1].split()[0]), "Matte")[0] != "null":
                        ok = False                       # colours already mixed with the mask: both must keep their size
                except Exception:
                    ok = False
                if ok:
                    pics[x] = need
                else:
                    left += 1
        return pics, left

    def info(self):
        notes = []
        if self.signed:
            notes.append("This PDF carries a digital signature. A compressed copy is a changed file, so the signature "
                         "will no longer be valid in it. Keep the original as well.")
        if self.mended:
            notes.append("This PDF has faults that had to be mended to read it. Look through the compressed copy before "
                         "you part with the original.")
        if not self.pics:
            notes.append("There are no pictures in this PDF that can be stored smaller, so only tidying the file can help."
                         if not self.left else
                         "The pictures in this PDF are of kinds that are left as they are (black-and-white, masks, print "
                         "colours or very small), so only tidying the file can help.")
        return {"name": self.name, "size": len(self.data), "pages": self.pages, "pictures": len(self.pics) + self.left,
                "can": len(self.pics), "signed": self.signed, "notes": notes}

    # ------------------------------------------------------------------ pictures, stored again
    def _upto(self, doc, xref, level):
        """Make this picture's versions for every lossy level up to `level` (it is opened once for all of them).
        A version is (JPEG, width, height, colour description or None: as it was), or None: the picture as it is.
        Each level keeps the one before it unless its own is lighter, so a stronger level is never heavier."""
        vs = self.versions[xref]
        if len(vs) >= level:
            return
        pix = None
        try:
            pix = fitz.Pixmap(doc, xref)
            if pix.alpha:
                pix = fitz.Pixmap(pix, 0)
            n = pix.n
            space = None
            if self._space(doc, xref) == "plain" or n not in (1, 3):
                if n == 2 or n > 4 or pix.colorspace is None:
                    raise ValueError("colours that are left alone")
                if self._space(doc, xref) != "plain":
                    raise ValueError("colours that are left alone")
                pix = fitz.Pixmap(fitz.csGRAY if n == 1 else fitz.csRGB, pix)
                space = "/DeviceGray" if pix.n == 1 else "/DeviceRGB"
        except Exception:
            pix = None                                   # cannot be opened, or not to be touched: stays as it is
        weight = len(doc.xref_stream_raw(xref))
        if doc.xref_get_key(xref, "Filter")[0] == "null":      # stored unpacked: tidying alone packs it, so that is what a new version must beat
            weight = min(weight, len(zlib.compress(doc.xref_stream_raw(xref), 6)))
        if vs:
            weight = next((len(v[0]) for v in reversed(vs) if v), weight)
        pw, ph = self.pics[xref]
        for lv in range(len(vs) + 1, level + 1):
            best = vs[-1] if vs else None
            if pix is not None:
                _, dpi, quality = LEVELS[lv]
                k = min(1.0, max(pw * dpi / 72.0 / pix.width, ph * dpi / 72.0 / pix.height))
                if k > 0.9:                              # hardly any pixels fewer: not worth blurring it
                    k = 1.0
                w, h = max(1, int(round(pix.width * k))), max(1, int(round(pix.height * k)))
                try:
                    small = pix if k == 1.0 else fitz.Pixmap(pix, w, h)
                    jpg = small.tobytes("jpeg", jpg_quality=quality)
                    if len(jpg) < (weight if best else GAIN * weight):
                        best, weight = (jpg, w, h, space), len(jpg)
                except Exception:
                    pass
            vs.append(best)

    @staticmethod
    def _put(doc, xref, version):
        jpg, w, h, space = version
        doc.update_stream(xref, jpg, compress=False)
        for k, v in (("Filter", "/DCTDecode"), ("DecodeParms", "null"), ("Decode", "null"), ("Width", str(w)),
                     ("Height", str(h)), ("BitsPerComponent", "8")):
            doc.xref_set_key(xref, k, v)
        if space:
            doc.xref_set_key(xref, "ColorSpace", space)

    # ------------------------------------------------------------------ the compressed file
    def pdf(self, level):
        """The PDF at this level. Never larger than the file that came in (then it is that file, untouched)."""
        if not 0 <= level < len(LEVELS):
            raise ValueError("unknown quality")
        if level in self.made:
            self.made[level] = self.made.pop(level)      # used last: dropped last
            return self.made[level]
        doc = fitz.open(stream=self.data, filetype="pdf")
        try:
            stored = 0
            if level:
                for i, x in enumerate(self.pics):
                    if self.tell:
                        self.tell(i, len(self.pics))
                    self._upto(doc, x, level)
                    v = self.versions[x][level - 1]
                    if v:
                        self._put(doc, x, v)
                        stored += 1
            if self.tell:
                self.tell(len(self.pics), len(self.pics))
            out = doc.tobytes(**SAVE)
        finally:
            doc.close()
        if level and stored:
            tidy = self.pdf(0)                           # never larger than tidying alone makes it
            if len(out) >= len(tidy):
                out, stored = tidy, 0
        if len(out) >= len(self.data):
            out, stored = self.data, 0
        self.made[level], self.sizes[level], self.stored[level] = out, len(out), stored
        while len(self.made) > KEEP:
            self.made.pop(next(iter(self.made)))
        return out

    def measure(self, level):
        """-> {size: bytes of the PDF at this level, stored: pictures stored smaller in it, same: nothing was gained}"""
        if level not in self.sizes:
            self.pdf(level)
        return {"size": self.sizes[level], "stored": self.stored[level], "same": self.sizes[level] >= len(self.data)}

    def preview(self, level, page=0, side=2000):
        """A page as it will look at this level, as a JPEG whose longer side is about `side` pixels."""
        doc = fitz.open(stream=self.pdf(level), filetype="pdf")
        try:
            if not 0 <= page < doc.page_count:
                raise ValueError("no such page")
            p = doc[page]
            z = min(4.0, side / max(p.rect.width, p.rect.height, 1.0))
            return p.get_pixmap(matrix=fitz.Matrix(z, z), alpha=False).tobytes("jpeg", jpg_quality=92)
        finally:
            doc.close()
