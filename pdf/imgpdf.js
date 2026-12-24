// Pictures to PDF: one picture per page, and the size of the PDF is known before it is saved.
// The same rules as images.py of the desktop editor: a JPEG goes into the PDF exactly as it is (it is not
// opened and saved again, so nothing is lost), other pictures are kept without loss. To make the PDF smaller
// the pictures are scaled down and saved as JPEG, in the steps of LEVELS. A picture is never made larger, and
// a smaller version is only used when its file really is smaller than the picture as it is.
// Everything runs in this tab; nothing is uploaded.
import * as mupdf from "./lib/mupdf.js";

export const LEVELS = [   // [name, longest side in pixels or null: as it is, JPEG quality or null: the picture as it is]
  ["Original quality", null, null], ["Very high", null, 90], ["High", 3000, 84], ["Good", 2400, 78], ["Medium", 2000, 70],
  ["Reduced", 1600, 62], ["Small", 1300, 52], ["Very small", 1000, 42], ["Smallest", 800, 32],
];
export const PAGES = [["image", "Same shape as the picture", null], ["a4", "A4", [595.28, 841.89]], ["letter", "Letter", [612, 792]]];
const LONG = 841.89;      // "image": the page has the picture's shape and is as long as an A4 sheet
const MARGIN = 24;        // white around a picture on an A4 or Letter page
const MOST = 200;         // pictures in one PDF
// How a camera says its picture is to be turned (EXIF orientation): where a point of the stored picture
// (x to the right, y down, both 0..1) goes in the upright one. [a, b, c, d, e, f]: x' = ax + cy + e, y' = bx + dy + f
const TURN = { 1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, 1, 0], 3: [-1, 0, 0, -1, 1, 1], 4: [1, 0, 0, -1, 0, 1],
               5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, 1, 0], 7: [0, -1, -1, 0, 1, 1], 8: [0, -1, 1, 0, 0, 1] };
const FLIP = [1, 0, 0, -1, 0, 1];
const SHOWS = ["jpeg", "png", "gif", "bmp"];      // what every browser can show
const then = ([a, b, c, d, e, f], [A, B, C, D, E, F]) =>      // the move m followed by the move n
  [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
const begins = (d, s, at = 0) => d.length >= at + s.length && [...s].every((c, i) => d[at + i] === (typeof c === "string" ? c.charCodeAt(0) : c));
const u16 = (d, i) => (d[i] << 8) | d[i + 1];

// What sort of picture file this is, by how it begins.
export function kind(d) {
  if (begins(d, [0xff, 0xd8, 0xff])) return "jpeg";
  if (begins(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (begins(d, "GIF8")) return "gif";
  if (begins(d, "BM")) return "bmp";
  if (begins(d, [0x49, 0x49, 0x2a, 0]) || begins(d, [0x4d, 0x4d, 0, 0x2a])) return "tiff";
  if (begins(d, "RIFF") && begins(d, "WEBP", 8)) return "webp";
  if (begins(d, "ftyp", 4)) return begins(d, "avif", 8) || begins(d, "avis", 8) ? "avif" : "heic";
  return null;
}

// Is the file all there? A JPEG or PNG that was cut off still opens, as a picture that is partly grey.
export function whole(d) {
  const k = kind(d);
  if (k === "png") { const t = d.subarray(Math.max(0, d.length - 64)); for (let i = 0; i + 4 <= t.length; i++) if (begins(t, "IEND", i)) return true; return false; }
  if (k === "bmp") {                                  // rows that are not packed: the header says how many bytes follow
    if (d.length < 34) return false;
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength), start = v.getUint32(10, true), packed = v.getUint32(30, true);
    if (v.getUint32(14, true) >= 40 && (packed === 0 || packed === 3))
      return start + Math.floor((v.getUint16(28, true) * Math.abs(v.getInt32(18, true)) + 31) / 32) * 4 * Math.abs(v.getInt32(22, true)) <= d.length;
    return v.getUint32(2, true) <= d.length;
  }
  if (k !== "jpeg") return true;
  let i = 2;
  while (i + 4 <= d.length && d[i] === 0xff) {
    const m = d[i + 1];
    if (m === 0xff) i += 1;
    else if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) i += 2;
    else if (m === 0xda) {                            // the picture itself begins: its end mark must follow
      for (let j = i; j + 1 < d.length; j++) if (d[j] === 0xff && d[j + 1] === 0xd9) return true;
      return false;
    }
    else i += 2 + u16(d, i + 2);
  }
  return false;
}

// The way to turn that a TIFF directory names (tag 0x0112, 1..8); 1 when it names none.
function namedTurn(t) {
  try {
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength), le = t[0] === 0x49, off = v.getUint32(4, le);
    for (let k = 0, c = v.getUint16(off, le); k < c; k++) {
      const e = off + 2 + 12 * k;
      if (v.getUint16(e, le) === 0x0112) { const o = v.getUint16(e + 8, le); return o >= 1 && o <= 8 ? o : 1; }
    }
  } catch (e) {}
  return 1;
}

// How a JPEG or TIFF says it is to be turned (1..8); 1 when it does not say.
export function orientation(d) {
  if (kind(d) === "tiff") return namedTurn(d);
  let i = 2;
  while (i + 4 <= d.length && d[i] === 0xff) {
    const m = d[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xda || m === 0xd9) break;
    const n = u16(d, i + 2);
    if (m === 0xe1 && begins(d, "Exif", i + 4) && d[i + 8] === 0 && d[i + 9] === 0) return namedTurn(d.subarray(i + 10, i + 2 + n));
    i += 2 + n;
  }
  return 1;
}

// A page of pw x ph with the picture file `data` drawn upright in box [x, y, width, height] (y down from the top).
function addPage(doc, pw, ph, [x, y, w, h], data, turn = 1) {
  const img = new mupdf.Image(data), res = doc.newDictionary(), xo = doc.newDictionary();
  try { xo.put("Im0", doc.addImage(img)); } finally { img.destroy?.(); }
  res.put("XObject", xo);
  // the picture's own square (y up) -> the stored picture (y down) -> upright -> the box -> the page (y up)
  const m = then(then(then(FLIP, TURN[turn]), [w, 0, 0, h, x, y]), [1, 0, 0, -1, 0, ph]);
  doc.insertPage(-1, doc.addPage([0, 0, pw, ph], 0, res, `q ${m.map(v => v.toFixed(5)).join(" ")} cm /Im0 Do Q`));
}

let count = 0;
class Picture {
  constructor(data, name, size) {
    this.id = "p" + (++count) + Math.random().toString(36).slice(2, 8);
    this.name = name; this.data = data; this.size = size ?? data.length;      // size: of the file that was chosen
    this.kind = kind(data); this.turn = this.kind === "jpeg" || this.kind === "tiff" ? orientation(data) : 1;
    let img;
    try { img = new mupdf.Image(data); } catch (e) { throw new Error(`${name} is not a picture this editor can read`); }
    try {
      this.w = img.getWidth(); this.h = img.getHeight();
      const cs = img.getColorSpace(); this.gray = !cs || cs.getNumberOfComponents() === 1; cs?.destroy?.();
      if (!(this.w > 0 && this.h > 0)) throw new Error(`${name} is not a picture this editor can read`);
      if (!whole(data)) throw new Error(`${name} is incomplete: the file is cut off`);
      if (this.w * this.h > 150e6) throw new Error(`${name} is too large a picture (${this.w} x ${this.h})`);
      if (this.kind === "gif" || this.kind === "tiff") {      // these say only when they are opened that they are cut off
        try { img.toPixmap().destroy?.(); } catch (e) { throw new Error(`${name} is incomplete or damaged`); }
      }
    } finally { img.destroy?.(); }
    this.made = {}; this.small = null;
  }
  get shown() { return this.turn >= 5 ? [this.h, this.w] : [this.w, this.h]; }      // width and height when it is upright
  // The picture upright on white, its longest side at most `side` pixels (null: as it is), as a JPEG.
  drawn(side, quality) {
    const [W, H] = this.shown, k = side ? Math.min(1, side / Math.max(W, H)) : 1;
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const s = Math.floor((Math.max(w, h) + 9999) / 10000);      // a PDF page cannot be as large as a very large picture
    const doc = new mupdf.PDFDocument(); let page = null, pix = null;
    try {
      addPage(doc, w / s, h / s, [0, 0, w / s, h / s], this.data, this.turn);
      page = doc.loadPage(0);
      pix = page.toPixmap(mupdf.Matrix.scale(s, s), this.gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, false, true);
      return pix.asJPEG(quality, false).slice();
    } finally { pix?.destroy?.(); page?.destroy?.(); doc.destroy?.(); }
  }
  // What this version of the picture weighs inside a PDF (a BMP of 26 MB can weigh 0.1 MB there).
  static weight(data, turn) {
    const doc = new mupdf.PDFDocument();
    try {
      addPage(doc, 100, 100, [0, 0, 100, 100], data, turn);
      const buf = doc.saveToBuffer("garbage,compress");
      try { return buf.getLength(); } finally { buf.destroy?.(); }
    } finally { doc.destroy?.(); }
  }
  // -> [picture file, how it is to be turned, what it weighs in a PDF] for this level.
  // A stronger level never weighs more than a weaker one: it keeps the weaker one's version when its own
  // is not lighter (a page of sharp black marks is lighter as it is than as any JPEG).
  at(level) {
    if (!this.made[level]) {
      let best;
      if (level === 0) best = [this.data, this.turn, Picture.weight(this.data, this.turn)];
      else {
        best = this.at(level - 1);
        const [, side, quality] = LEVELS[level], jpg = this.drawn(side, quality), weight = Picture.weight(jpg, 1);
        if (weight < best[2]) best = [jpg, 1, weight];
      }
      this.made[level] = best;
    }
    return this.made[level];
  }
  info() { const [w, h] = this.shown; return { id: this.id, name: this.name, w, h, size: this.size }; }
}

// The pictures that were chosen, and the PDF made of them.
export class Pictures {
  constructor() { this.pics = new Map(); }
  add(data, name = "picture", size) {
    if (this.pics.size >= MOST) throw new Error(`at most ${MOST} pictures go into one PDF`);
    const pic = new Picture(data instanceof Uint8Array ? data : new Uint8Array(data), name, size);
    this.pics.set(pic.id, pic);
    return pic.info();
  }
  _pic(id) { const p = this.pics.get(id); if (!p) throw new Error("a picture is no longer there; choose the pictures again"); return p; }
  drop(ids = null) { for (const id of ids ?? [...this.pics.keys()]) this.pics.delete(id); }
  ready(id, level) { return !!this._pic(id).made[level]; }
  make(id, level) { this._pic(id).at(level); }
  thumb(id) { const p = this._pic(id); return p.small ??= p.drawn(220, 70); }
  // The picture as it will be in the PDF, in a form every browser shows. -> [file, its type]
  preview(id, level) {
    if (!(level >= 0 && level < LEVELS.length)) throw new Error("unknown quality");
    const p = this._pic(id); let [data] = p.at(level);
    if (!SHOWS.includes(kind(data))) data = p.drawn(2400, 90);
    return [data, "image/" + kind(data)];
  }
  pdf(ids, level = 0, page = "image") {
    const sheet = PAGES.find(p => p[0] === page);
    if (!sheet || !(level >= 0 && level < LEVELS.length)) throw new Error("unknown page size or quality");
    if (!Array.isArray(ids) || !ids.length) throw new Error("no picture was chosen");
    const doc = new mupdf.PDFDocument();
    try {
      for (const id of ids) {
        const pic = this._pic(id), [data, turn] = pic.at(level), [W, H] = pic.shown;
        let pw, ph, k;
        if (sheet[2]) {
          [pw, ph] = sheet[2]; if (W > H) [pw, ph] = [ph, pw];      // a wide picture on a sheet lying on its side
          k = Math.min((pw - 2 * MARGIN) / W, (ph - 2 * MARGIN) / H);
        } else { k = LONG / Math.max(W, H); pw = Math.max(W * k, 20); ph = Math.max(H * k, 20); }
        addPage(doc, pw, ph, [(pw - W * k) / 2, (ph - H * k) / 2, W * k, H * k], data, turn);
      }
      const buf = doc.saveToBuffer("garbage,compress");
      try { return buf.asUint8Array().slice(); } finally { buf.destroy?.(); }
    } finally { doc.destroy?.(); }
  }
}
