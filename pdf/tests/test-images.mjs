// Headless check of images to PDF (imgpdf.js), on made-up pictures only.
//
//   bun tests/test-images.mjs
//
// It checks that a JPEG goes into the PDF untouched, that a picture a camera stored on its side comes out
// upright (all eight ways a camera can say so), that each step of compression gives a smaller or equal file
// and never a larger picture than the original, that see-through pictures stand on white, that grey pictures
// stay grey, that the page sizes are right, that what is not a picture (or is cut off) is refused, and that
// the PDF opens in the editor.
import { Editor, mupdf } from "../engine.js";
import { Pictures, LEVELS, kind } from "../imgpdf.js";

const fails = [], mb = n => (n / 1e6).toFixed(2) + " MB";
function rand(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
// a picture from a function (x, y) -> [r, g, b] or [r, g, b, a] or grey
function picture(w, h, f, as = "jpeg", q = 95) {
  const first = f(0, 0), n = typeof first === "number" ? 1 : first.length;
  const pix = new mupdf.Pixmap(n === 1 ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], n === 4), px = pix.getPixels();
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y); if (n === 1) px[i++] = c; else for (let k = 0; k < n; k++) px[i++] = c[k]; }
  const out = as === "png" ? pix.asPNG() : pix.asJPEG(q, false); pix.destroy?.(); return out;
}
const corner = (W, H) => (x, y) => x >= W / 8 && x < W / 4 && y >= H / 4 && y < H / 2 ? [20, 20, 20]      // a mark that tells mirrored from turned
  : y < H / 2 ? (x < W / 2 ? [220, 30, 30] : [30, 170, 30]) : (x < W / 2 ? [30, 30, 220] : [230, 210, 30]);
function photo(w, h, seed = 3) {      // something like a photograph of a sheet of paper: soft light, grain, dark strokes
  const r = rand(seed), cw = Math.ceil(w / 100) + 1, ch = Math.ceil(h / 100) + 1, low = Array.from({ length: cw * ch * 3 }, () => (r() - 0.5) * 60);
  const strokes = Array.from({ length: 60 }, () => [100 + r() * (h - 200) | 0, 100 + r() * (w - 800) | 0, 80 + r() * 520 | 0]);
  const dark = new Uint8Array(w * h); for (const [y, x, n] of strokes) for (let yy = y; yy < y + 6; yy++) dark.fill(1, yy * w + x, yy * w + x + n);
  return (x, y) => { const b = ((y / 100 | 0) * cw + (x / 100 | 0)) * 3, d = dark[y * w + x] ? 150 : 0, t = 25 * (x / w - 0.5);
    return [0, 1, 2].map(k => Math.max(0, Math.min(255, 200 + low[b + k] + t + (r() - 0.5) * 20 - d))); };
}
function turned(jpg, o) {      // the same JPEG, saying (as a camera does) that it is to be shown turned
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0];
  const out = new Uint8Array(jpg.length + app1.length + 4);
  out.set(jpg.subarray(0, 2)); out.set([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255], 2); out.set(app1, 6); out.set(jpg.subarray(2), 6 + app1.length);
  return out;
}
// where a point of the upright picture comes from in the stored one (worked out another way than imgpdf.js does)
const from = { 1: (x, y) => [x, y], 2: (x, y) => [1 - x, y], 3: (x, y) => [1 - x, 1 - y], 4: (x, y) => [x, 1 - y],
               5: (x, y) => [y, x], 6: (x, y) => [y, 1 - x], 7: (x, y) => [1 - y, 1 - x], 8: (x, y) => [1 - y, x] };
function shot(pdf, n, w, h) {
  const doc = mupdf.Document.openDocument(pdf, "application/pdf"), page = doc.loadPage(n), b = page.getBounds();
  const pix = page.toPixmap(mupdf.Matrix.scale(w / (b[2] - b[0]), h / (b[3] - b[1])), mupdf.ColorSpace.DeviceRGB, false, true);
  const r = { w: pix.getWidth(), px: pix.getPixels().slice(), pages: doc.countPages(), size: [b[2] - b[0], b[3] - b[1]] };
  pix.destroy?.(); page.destroy?.(); doc.destroy?.();
  r.at = (x, y) => [0, 1, 2].map(k => r.px[(y * r.w + x) * 3 + k]);
  return r;
}
const has = (pdf, part) => Buffer.from(pdf.buffer, pdf.byteOffset, pdf.length).indexOf(Buffer.from(part.buffer, part.byteOffset, part.length)) >= 0;
const far = (a, b) => Math.max(...a.map((v, k) => Math.abs(v - b[k])));
const P = new Pictures();

// 1. a JPEG goes in untouched, and the size is what the pictures weigh
const big = picture(3000, 2000, photo(3000, 2000), "jpeg", 93), a = P.add(big, "photo.jpg");
let pdf = P.pdf([a.id], 0, "image");
console.log(`   photo ${a.w} x ${a.h}, ${mb(big.length)}: PDF at original quality ${mb(pdf.length)}; JPEG inside is the file as it was: ${has(pdf, big)}`);
if (!has(pdf, big)) fails.push("the JPEG was not put into the PDF untouched");
if (pdf.length > big.length * 1.01 + 8000) fails.push("the PDF is much larger than its picture");

// 2. each step is smaller or equal, never a larger picture than the original, and it does get smaller
const sizes = LEVELS.map((_, k) => P.pdf([a.id], k, "image").length);
console.log("   steps: " + sizes.map((s, k) => `${LEVELS[k][0]} ${mb(s)}`).join(", "));
if (sizes.some((s, k) => k && s > sizes[k - 1])) fails.push("a stronger compression gave a larger file");
if (sizes.at(-1) > 0.15 * sizes[0]) fails.push("the smallest setting does not make the file much smaller");
for (let k = 1; k < LEVELS.length; k++) {
  const img = new mupdf.Image(P.pics.get(a.id).at(k)[0]), side = Math.max(img.getWidth(), img.getHeight()); img.destroy?.();
  if (side > 3000 || (LEVELS[k][1] && side > LEVELS[k][1])) fails.push(`level ${k} stores a picture ${side} pixels long`);
}
const small = picture(900, 600, photo(900, 600), "jpeg", 40), b = P.add(small, "small.jpg");
const kept = [1, 2, 3].map(k => has(P.pdf([b.id], k, "image"), small));
console.log(`   a JPEG that is already small is kept as it is at the high settings: ${kept}`);
if (!kept.every(Boolean)) fails.push("a picture was replaced by a larger version of itself");

// 3. pictures a camera stored turned or mirrored come out upright, as they are and compressed
const base = picture(400, 200, corner(400, 200)), col = corner(400, 200), bad = [];
for (let o = 1; o <= 8; o++) {
  const file = o > 1 ? turned(base, o) : base, c = P.add(file, `c${o}.jpg`), [W, H] = o >= 5 ? [200, 400] : [400, 200];
  if (c.w !== W || c.h !== H) bad.push(`orientation ${o}: reported ${c.w} x ${c.h}`);
  for (const level of [0, 4]) {
    const s = shot(P.pdf([c.id], level, "image"), 0, W, H);
    for (const [fx, fy] of [[0.3, 0.7], [0.7, 0.3], [0.7, 0.7], [0.4, 0.2], [0.19, 0.37], [0.81, 0.37], [0.19, 0.63], [0.81, 0.63], [0.37, 0.19], [0.63, 0.19], [0.37, 0.81], [0.63, 0.81]]) {
      const [sx, sy] = from[o](fx, fy);
      if (far(s.at(Math.round(fx * W), Math.round(fy * H)), col(Math.round(sx * 400), Math.round(sy * 200))) > 40) { bad.push(`orientation ${o} at level ${level}`); break; }
    }
  }
  if (o > 1 && !has(P.pdf([c.id], 0, "image"), file)) bad.push(`orientation ${o}: the JPEG was saved again to turn it`);
}
console.log(`   8 ways a camera stores a picture, as it is and compressed: ${bad.length ? bad : "all upright"}`);
fails.push(...bad);

// 4. see-through pictures: kept without loss as they are, on white when compressed
const rr = rand(1), noise = Array.from({ length: 300 * 100 * 3 }, () => rr() * 255 | 0);
const holeF = (x, y) => x < 100 ? [noise[(y * 100 + x) * 3], noise[(y * 100 + x) * 3 + 1], noise[(y * 100 + x) * 3 + 2], 255]
  : x >= 150 && x < 350 && y >= 100 && y < 200 ? [0, 0, 0, 0] : [40, 90, 200, 255];
const t = P.add(picture(500, 300, holeF, "png"), "hole.png");
let exact = 0;
for (const level of [0, 3]) {
  const s = shot(P.pdf([t.id], level, "image"), 0, 500, 300);
  if (Math.min(...s.at(250, 150)) < 245 || far(s.at(430, 50), [40, 90, 200]) > (level ? 25 : 2)) fails.push(`a see-through picture is wrong at level ${level}`);
  if (!level) for (let y = 0; y < 300; y++) for (let x = 0; x < 100; x++) exact = Math.max(exact, far(s.at(x, y), holeF(x, y)));
}
console.log(`   see-through PNG: stands on white; as it is, its pixels differ by ${exact} (kept without loss)`);
if (exact > 0) fails.push("a PNG was not kept without loss at original quality");

// 5. grey stays grey
const gf = photo(1600, 1200), g = P.add(picture(1600, 1200, (x, y) => gf(x, y)[0], "jpeg", 90), "grey.jpg");
const gi = new mupdf.Image(P.pics.get(g.id).at(4)[0]), chans = gi.getColorSpace().getNumberOfComponents(); gi.destroy?.();
console.log(`   grey picture compressed is stored with ${chans} colour channel(s)`);
if (chans !== 1) fails.push("a grey picture was stored in colour");

// 6. page sizes
const wide = P.add(picture(600, 300, corner(600, 300)), "wide.jpg"), tall = P.add(picture(300, 600, corner(300, 600)), "tall.jpg");
pdf = P.pdf([wide.id, tall.id], 0, "a4");
const rs = [0, 1].map(n => shot(pdf, n, 100, 100).size.map(Math.round));
pdf = P.pdf([wide.id, tall.id], 0, "image");
const shapes = [0, 1].map(n => { const s = shot(pdf, n, 100, 100).size; return +(s[0] / s[1]).toFixed(3); });
const a4 = shot(P.pdf([wide.id], 0, "a4"), 0, 842, 595), inMargin = far(a4.at(12, 300), [255, 255, 255]) === 0 && far(a4.at(421, 50), [255, 255, 255]) === 0 && far(a4.at(40, 110), [220, 30, 30]) < 40;
console.log(`   A4: pages ${JSON.stringify(rs)}, white margin around the picture: ${inMargin}; own shape: ${shapes}`);
if (JSON.stringify(rs) !== "[[842,595],[595,842]]" || shapes[0] !== 2 || shapes[1] !== 0.5 || !inMargin) fails.push("page sizes are wrong");

// 7. several pictures: order and count
const many = P.pdf([a.id, t.id, g.id, wide.id], 5, "a4"), n = shot(many, 0, 50, 50).pages;
console.log(`   4 pictures at 'Reduced' on A4: ${n} pages, ${mb(many.length)}; made twice, same size: ${many.length === P.pdf([a.id, t.id, g.id, wide.id], 5, "a4").length}`);
if (n !== 4) fails.push("the PDF of several pictures has the wrong number of pages");

// 8. what is not a picture, or is cut off
const enc = s => new TextEncoder().encode(s), whole = picture(900, 600, photo(900, 600), "png");
let refused = 0;
for (const junk of [new Uint8Array(0), enc("not a picture at all"), enc("%PDF-1.7\n"), big.slice(0, 2000), big.slice(0, big.length >> 1), whole.slice(0, whole.length >> 1),
                    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)])]) {
  try { P.add(junk, "junk"); } catch (e) { refused++; }
}
console.log(`   what is not a picture, or is cut off, refused: ${refused} of 7`);
if (refused !== 7) fails.push("something that is not a picture was accepted");

// 9. the PDF opens in the editor; thumbnail and preview
const ed = new Editor(P.pdf([a.id, wide.id], 3, "a4"), "images.pdf");
console.log(`   opens in the editor: ${ed.pageSizes.length} pages`);
if (ed.pageSizes.length !== 2) fails.push("the PDF does not open in the editor");
const [pv, mime] = P.preview(a.id, 0);
if (kind(P.thumb(a.id)) !== "jpeg" || pv !== big || mime !== "image/jpeg") fails.push("thumbnail or preview is wrong");
P.drop(); if (P.pics.size) fails.push("the pictures were not forgotten");
console.log("RESULT:", fails.length ? "FAIL: " + fails.join("; ") : "PASS");
process.exit(fails.length ? 1 : 0);
