// Headless end-to-end check of handwriting on scanned pages (the same Python and JS the browser runs).
//
//   bun tests/test-hand.mjs <scan.pdf> [--show] [--inside] [out.pdf]
//
// Needs tesseract.js for Node once, as tests/test-scan.mjs does (see there).
//
// On every scanned page it reports which lines were recognised as handwriting. Where the browser's text
// recognition read a handwritten line well enough to edit it, two of its words are swapped and the saved PDF
// is checked: nothing changed outside the edited lines, and reverting restores the original pixels exactly.
// A word that is not on the page must be refused, and locked handwriting (signatures, initials) must stay locked.
// --inside also changes one character inside a word (to another character written on the page) and checks that
// only that character was written anew: the rest of the word and everything else on the page keep their pixels.
// The browser's text recognition is made for print: it reads far less handwriting than the desktop editor, so
// "no handwritten line could be edited" is reported, not counted as a failure. The page's text is not printed
// unless --show is given.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Editor, mupdf } from "../engine.js";
import { ScanService, wordsOf, OCR_PARAMS } from "../scan.js";
import { bootScanPy } from "../scanpy.js";
import { loadPyodide } from "../lib/pyodide/pyodide.mjs";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2), show = args.includes("--show"), inside = args.includes("--inside");
const [inp, out] = args.filter(a => !a.startsWith("--"));

const { createWorker } = await import(process.env.TESSERACT_JS || "tesseract.js");
const tess = await createWorker("eng", 1, { langPath: path.join(web, "lib/tesseract"), gzip: true, cacheMethod: "none" });
await tess.setParameters(OCR_PARAMS);
const ocr = async png => wordsOf((await tess.recognize(Buffer.from(png), {}, { blocks: true })).data);
const backend = await bootScanPy({ loadPyodide, indexURL: path.join(web, "lib/pyodide") + "/", readText: async f => fs.readFileSync(path.join(web, "scan", f), "utf8") });
const svc = new ScanService({ backend, ocr });

function render(bytes, pno) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf"), page = doc.loadPage(pno);
  const pix = page.toPixmap(mupdf.Matrix.scale(3, 3), mupdf.ColorSpace.DeviceRGB, false, true);
  const r = { w: pix.getWidth(), h: pix.getHeight(), px: pix.getPixels().slice(), png: pix.asPNG().slice() };
  pix.destroy?.(); page.destroy?.(); doc.destroy?.();
  return r;
}
const same = (a, b) => { if (a.px.length !== b.px.length) return false; for (let i = 0; i < a.px.length; i++) if (a.px[i] !== b.px[i]) return false; return true; };

const data = new Uint8Array(fs.readFileSync(inp));
const ed = new Editor(data, path.basename(inp), { scan: async () => svc });
const fails = []; let pages = 0;
for (const pno of [...ed.scanPages]) {
  const info = await ed.readScan(pno);
  if (!info || info.status !== "ok") continue;
  const spans = ed.spanList(pno), hand = spans.filter(s => s.hand);
  if (!hand.length) continue;
  pages++;
  const name = s => show ? JSON.stringify(s.text) : "line " + s.id.split(":")[2];
  const free = hand.filter(s => s.editable), locked = hand.filter(s => !s.editable), why = {};
  for (const s of locked) why[s.reason] = (why[s.reason] || 0) + 1;
  console.log(`page ${pno + 1}: ${hand.length} lines recognised as handwriting, ${free.length} editable`);
  for (const [r, n] of Object.entries(why)) console.log(`   ${n} locked: ${r}`);
  for (const s of locked.slice(0, 3)) {
    let refused = false; try { await ed.setEdit(s.id, s.text + " x"); } catch (e) { refused = true; }
    if (!refused) fails.push("a locked handwritten line was edited");
  }
  const a = render(data, pno);
  if (free.length) {
    const s = free[0]; let refused = false;
    try { await ed.setEdit(s.id, ["Zqxjkv", ...s.text.split(/\s+/).slice(1)].join(" ")); await ed.revert(s.id); } catch (e) { refused = true; }
    console.log(`   a word that is not on the page is refused: ${refused}`);
    if (!refused) fails.push("a handwritten word that is not on the page was accepted");
    if (!same(a, render(ed.save(), pno))) fails.push("a refused handwriting edit changed the page");
  }
  if (inside) {
    const kind = c => /[0-9]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[A-Z]/.test(c) ? 2 : 3;
    const seen = [...new Set(free.flatMap(s => [...s.text.replace(/\s+/g, "")]))].filter(c => kind(c) < 3).sort();
    const tally = { applied: 0, whole: 0, refused: 0 };
    for (const s of free) {
      if (tally.applied + tally.whole + tally.refused >= 8) break;
      const toks = s.text.split(/\s+/), k = toks.findIndex(t => t.length >= 3 && kind(t.at(-1)) < 3);
      if (k < 0) continue;
      const last = toks[k].at(-1), n = toks.join("").length; let res = "refused";
      for (const c of seen.filter(c => c !== last && kind(c) === kind(last))) {
        const t2 = [...toks]; t2[k] = toks[k].slice(0, -1) + c;
        const chk = await ed.check(s.id, t2.join(" "));
        if (chk.fit || chk.unavailable.length || chk.pending.length) continue;
        try { await ed.setEdit(s.id, t2.join(" ")); } catch (e) { continue; }
        const s2 = ed.spanList(pno).find(x => x.id === s.id), p = s2.prov, b = render(ed.save(), pno);
        res = p.untouched + p.moved === n - 1 ? "applied" : "whole";
        const [x0, y0, x1, y1] = s.bbox, m = (y1 - y0) + 4; let changed = 0, outside = 0;
        for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { const i = (y * a.w + x) * 3;
          if (a.px[i] !== b.px[i] || a.px[i + 1] !== b.px[i + 1] || a.px[i + 2] !== b.px[i + 2]) { changed++;
            if (!(x >= (x0 - m) * 3 && x <= (x1 + m) * 3 && y >= (y0 - m) * 3 && y <= (y1 + m) * 3)) outside++; } }
        if (!changed) fails.push(`a changed character on ${name(s)} left the saved PDF as it was`);
        if (outside) fails.push(`changing one character on ${name(s)} changed ${outside} pixels outside its line`);
        if (!s2.warning && (p.simulated.length || p.joined)) fails.push("a character that is not the writer's own letter was written without telling the user");
        await ed.revert(s.id);
        break;
      }
      tally[res]++;
    }
    console.log(`   last character of a word changed to another one of this page: ${JSON.stringify(tally)}`);
    if (!same(a, render(ed.save(), pno))) fails.push("reverting a change inside a word did not restore the original pixels");
  }
  const done = [];
  for (const s of free) {
    const toks = s.text.split(/\s+/), big = [...new Set(toks.filter(t => t.length >= 2))].sort((x, y) => y.length - x.length).slice(0, 2);
    if (big.length < 2 || done.length >= 4) continue;
    const i = toks.indexOf(big[0]), j = toks.indexOf(big[1]); [toks[i], toks[j]] = [toks[j], toks[i]];
    const chk = await ed.check(s.id, toks.join(" "));
    if (chk.fit || chk.unavailable.length) continue;
    try { await ed.setEdit(s.id, toks.join(" ")); } catch (e) { fails.push(`swapping two words on ${name(s)} was refused: ${e.message}`); continue; }
    const s2 = ed.spanList(pno).find(x => x.id === s.id);
    console.log(`   ${name(s)}: two words swapped: ${JSON.stringify(s2.prov)}${s2.warning ? "; note: " + s2.warning : ""}`);
    if (s2.prov.simulated.length || s2.prov.joined) fails.push("a swap of existing words used something other than the page's own words");
    done.push(s);
  }
  if (!done.length) { console.log("   no handwritten line could be edited here (the browser's text recognition did not read one well enough)"); continue; }
  const saved = ed.save(), b = render(saved, pno);
  let changed = 0, outside = 0;
  const inBox = (x, y) => done.some(s => { const [x0, y0, x1, y1] = s.bbox, m = (y1 - y0) + 4;
    return x >= (x0 - m) * 3 && x <= (x1 + m) * 3 && y >= (y0 - m) * 3 && y <= (y1 + m) * 3; });
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { const i = (y * a.w + x) * 3;
    if (a.px[i] !== b.px[i] || a.px[i + 1] !== b.px[i + 1] || a.px[i + 2] !== b.px[i + 2]) { changed++; if (!inBox(x, y)) outside++; } }
  console.log(`   pixels changed: ${changed} of ${a.w * a.h}; outside the edited lines: ${outside}`);
  if (outside) fails.push(`${outside} pixels changed outside the edited lines`);
  if (!changed) fails.push("the saved PDF shows no change");
  if (out) { fs.writeFileSync(out, saved); fs.writeFileSync(out.replace(/\.pdf$/i, `_p${pno}.png`), b.png); }
  for (const s of done) await ed.revert(s.id);
  if (same(a, render(ed.save(), pno))) console.log("   revert restores the original pixels exactly"); else fails.push("reverting did not restore the original pixels");
}
if (!pages) console.log("no handwriting was recognised in this file");
console.log("RESULT:", fails.length ? "FAIL: " + fails.join("; ") : "PASS");
await tess.terminate();
process.exit(fails.length ? 1 : 0);
