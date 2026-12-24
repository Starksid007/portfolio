// Headless check of PDF compression in the web editor: the same Python (scan/shrinkpdf.py) the browser runs,
// on made-up PDFs only.
//
//   bun tests/test-shrink.mjs
//
// It checks that the first level changes nothing a reader can see, that a stronger level never gives a larger
// file, that the size that is told is the size of the file that is saved, that text and pages stay as they
// were, that progress is told while pictures are worked on, and that the result opens in the editor.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Editor, mupdf } from "../engine.js";
import { Pictures } from "../imgpdf.js";
import { bootScanPy } from "../scanpy.js";
import { loadPyodide } from "../lib/pyodide/pyodide.mjs";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fails = [], mb = n => (n / 1e6).toFixed(2) + " MB";
function rand(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function photo(w, h, seed) {      // something like a photograph of a sheet of paper: soft light, grain, dark strokes
  const r = rand(seed), cw = Math.ceil(w / 100) + 1, ch = Math.ceil(h / 100) + 1, low = Array.from({ length: cw * ch * 3 }, () => (r() - 0.5) * 60);
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < 90; i++) { const y = 100 + r() * (h - 200) | 0, x = 100 + r() * (w - 800) | 0, n = 80 + r() * 520 | 0; for (let yy = y; yy < y + 6; yy++) dark.fill(1, yy * w + x, yy * w + x + n); }
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false), px = pix.getPixels();
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const b = ((y / 100 | 0) * cw + (x / 100 | 0)) * 3, d = dark[y * w + x] ? 150 : 0, t = 25 * (x / w - 0.5);
    for (let k = 0; k < 3; k++) px[i++] = Math.max(0, Math.min(255, 200 + low[b + k] + t + (r() - 0.5) * 20 - d));
  }
  const out = pix.asJPEG(92, false).slice(); pix.destroy?.(); return out;
}
function look(pdf) {      // every page: its size, its text, and what it looks like at 72 pixels per inch
  const doc = mupdf.Document.openDocument(pdf, "application/pdf"), out = [];
  for (let n = 0; n < doc.countPages(); n++) {
    const page = doc.loadPage(n), pix = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
    out.push({ size: page.getBounds().map(v => Math.round(v)).join(" "), text: page.toStructuredText().asText(), px: pix.getPixels().slice() });
    pix.destroy?.(); page.destroy?.();
  }
  doc.destroy?.(); return out;
}
const off = (a, b) => { let s = 0, m = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); s += d; if (d > m) m = d; } return [s / a.length, m]; };

let t = Date.now();
const py = await bootScanPy({ loadPyodide, indexURL: path.join(web, "lib/pyodide") + "/", readText: async f => fs.readFileSync(path.join(web, "scan", f), "utf8") });
console.log(`   Python ready in ${((Date.now() - t) / 1000).toFixed(1)} s`);

// 1. a scanned document
const P = new Pictures(), ids = [11, 12, 13].map(s => P.add(photo(2480, 3508, s), `p${s}.jpg`).id);
const scan = P.pdf(ids, 0, "a4");
let told = 0; t = Date.now();
const info = py.shrinkOpen(scan, "scan.pdf", () => { told++; });
const sizes = info.levels.map((_, k) => py.shrinkSize(k).size);
console.log(`   scanned document, ${info.pages} pages, ${mb(scan.length)}; pictures that can be stored smaller: ${info.can} of ${info.pictures}; all levels in ${((Date.now() - t) / 1000).toFixed(1)} s`);
console.log("   steps: " + sizes.map((s, k) => `${info.levels[k]} ${mb(s)}`).join(", "));
if (sizes.some((s, k) => k ? s > sizes[k - 1] : s > scan.length)) fails.push("a stronger level gave a larger file");
if (sizes.at(-1) > 0.25 * scan.length) fails.push("the smallest setting does not make a scanned document much smaller");
const made = info.levels.map((_, k) => py.shrinkPdf(k).pdf);
const exact = made.every((p, k) => p.length === sizes[k]);
console.log(`   the size told is the size saved: ${exact}; progress was told ${told} times`);
if (!exact) fails.push("the size that is told is not the size of the file");
if (!told) fails.push("no progress was told");
const was = look(scan), now = made.map(look);
if (now[0].some((p, i) => off(p.px, was[i].px)[1] > 0)) fails.push("the first level changed what a page looks like");
const far = now.map(pages => Math.max(...pages.map((p, i) => off(p.px, was[i].px)[0])));
console.log("   how far the pages are from the original (0 = the same): " + far.map(v => v.toFixed(1)).join(", "));
if (far[4] > 6 || far.at(-1) > 14) fails.push("a compressed page does not look like the original");
const pre = py.shrinkPreview(4, 1).jpg, img = new mupdf.Image(pre);
console.log(`   preview of page 2 at '${info.levels[4]}': ${img.getWidth()} x ${img.getHeight()} JPEG`);
if (Math.max(img.getWidth(), img.getHeight()) < 1500) fails.push("the preview is too small to judge by");

// 2. a PDF of text: nothing to store smaller, and the text stays
const text = new Uint8Array(fs.readFileSync(path.join(web, "samples/invoice.pdf")));
const ti = py.shrinkOpen(text, "invoice.pdf"), ts = ti.levels.map((_, k) => py.shrinkSize(k));
const tw = look(text), tn = look(py.shrinkPdf(8).pdf);
const same = tw.length === tn.length && tw.every((p, i) => p.text === tn[i].text && p.size === tn[i].size && off(p.px, tn[i].px)[1] === 0);
console.log(`   a PDF of text, ${mb(text.length)} -> ${mb(ts[0].size)} at every level: ${ts.every(s => s.size === ts[0].size)}; text and pages unchanged: ${same}; says why: ${ti.notes.length > 0}`);
if (!same || ts.some(s => s.size > text.length)) fails.push("a PDF of text was changed or grew");

// 3. refused, and dropped
let refused = 0;
for (const bad of [new Uint8Array(0), new TextEncoder().encode("hello"), photo(300, 200, 1)]) { try { py.shrinkOpen(bad, "x.pdf"); } catch (e) { refused++; } }
py.shrinkDrop(); let gone = false; try { py.shrinkSize(0); } catch (e) { gone = true; }
console.log(`   refused: ${refused} of 3; forgotten after the dialog closes: ${gone}`);
if (refused !== 3 || !gone) fails.push("something that is not a PDF was accepted, or the PDF was kept");

// 4. the result opens in the editor
const ed = new Editor(made[5], "scan.pdf", {});
console.log(`   opens in the editor: ${ed.pageSizes.length} pages`);
if (ed.pageSizes.length !== 3) fails.push("the compressed PDF does not open in the editor");

console.log("RESULT: " + (fails.length ? "FAIL: " + fails.join("; ") : "PASS"));
process.exit(fails.length ? 1 : 0);
