// Headless end-to-end check of scanned-page editing (the same Python and JS the browser runs, without a worker).
//
//   bun tests/test-scan.mjs <scan.pdf> ['{"old text":"new text"}'] [out.pdf]
//
// Needs tesseract.js for Node once (it is only vendored for browsers in lib/tesseract):
//   bun add tesseract.js@7        (in any folder; then point TESSERACT_JS at .../node_modules/tesseract.js if it is elsewhere)
//
// Verifies on the saved PDF that nothing changed outside the edited lines, that reverting every edit restores
// the original pixels exactly, and that the saved PDF, opened again in the editor, reads the new text.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Editor, mupdf } from "../engine.js";
import { ScanService, wordsOf, OCR_PARAMS } from "../scan.js";
import { bootScanPy } from "../scanpy.js";
import { loadPyodide } from "../lib/pyodide/pyodide.mjs";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [inp, editsJson = "{}", out] = process.argv.slice(2);
const edits = JSON.parse(editsJson);

const { createWorker } = await import(process.env.TESSERACT_JS || "tesseract.js");
const tess = await createWorker("eng", 1, { langPath: path.join(web, "lib/tesseract"), gzip: true, cacheMethod: "none" });
await tess.setParameters(OCR_PARAMS);
const ocr = async png => wordsOf((await tess.recognize(Buffer.from(png), {}, { blocks: true })).data);

let t = Date.now();
const backend = await bootScanPy({ loadPyodide, indexURL: path.join(web, "lib/pyodide") + "/", readText: async f => fs.readFileSync(path.join(web, "scan", f), "utf8") });
console.log(`Python ready in ${Date.now() - t} ms`);
const svc = new ScanService({ backend, ocr });

// the page as its scan picture shows it: rendered at 3 px per point, gray
function render(bytes, pno) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf"), page = doc.loadPage(pno);
  const pix = page.toPixmap(mupdf.Matrix.scale(3, 3), mupdf.ColorSpace.DeviceRGB, false, true);
  const r = { w: pix.getWidth(), h: pix.getHeight(), px: pix.getPixels().slice(), png: pix.asPNG().slice() };
  pix.destroy?.(); page.destroy?.(); doc.destroy?.();
  return r;
}

const data = new Uint8Array(fs.readFileSync(inp));
const ed = new Editor(data, path.basename(inp), { scan: async () => svc });
const fails = [], reopen = [];
console.log(`pages that look scanned: ${[...ed.scanPages].map(p => p + 1).join(", ") || "none"}`);
for (const pno of [...ed.scanPages]) {
  t = Date.now();
  const info = await ed.readScan(pno);
  console.log(`page ${pno + 1}: ${JSON.stringify(info)}  (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  if (!info || info.status !== "ok") { fails.push(`page ${pno + 1} was not read as a scan`); continue; }
  const spans = ed.spanList(pno);
  console.log(`   ordinary (digital) text offered on this page: ${spans.filter(s => !s.scan).length}`);
  for (const s of spans) if (s.scan && !s.editable) console.log(`   not editable: ${JSON.stringify(s.text)}: ${s.reason}`);
  // a replacement that is too long for its place must be refused, and must leave the page untouched
  const rows = spans.filter(s => s.scan), hgt = s => s.bbox[3] - s.bbox[1];
  const crowded = rows.find(s => s.editable && rows.some(n => n !== s && Math.min(s.bbox[3], n.bbox[3]) - Math.max(s.bbox[1], n.bbox[1]) > 0.5 * hgt(s)
    && n.bbox[0] - s.bbox[2] > 0 && n.bbox[0] - s.bbox[2] < 6 * hgt(s)));
  if (!crowded) console.log("   no line with a close right-hand neighbour to test an over-long edit on");
  else {
    const long = crowded.text + (" " + crowded.text).repeat(3), a = render(ed.save(), pno);
    let refused = false;
    try { await ed.setEdit(crowded.id, long); await ed.revert(crowded.id); } catch (e) { refused = true; }
    const r = await svc.backend.apply({ [pno]: { [crowded.id.split(":")[2]]: long } });     // straight at the letter engine
    const b = render(r.pdf, pno), c = render(ed.save(), pno);
    let same = a.px.length === b.px.length; for (let i = 0; same && i < a.px.length; i++) if (a.px[i] !== b.px[i] || a.px[i] !== c.px[i]) same = false;
    console.log(`   an over-long edit is refused (${refused}) and leaves the page untouched (${same})`);
    if (!refused) fails.push("an edit that runs into the next column was accepted");
    if (!same) fails.push("a refused edit changed the page");
  }
  const done = [];
  for (const s of spans) if (s.scan && s.text in edits) {
    if (!s.editable) { fails.push(`${JSON.stringify(s.text)} is not editable`); continue; }
    const chk = await ed.check(s.id, edits[s.text]);
    await ed.setEdit(s.id, edits[s.text]);
    const s2 = ed.spanList(pno).find(x => x.id === s.id);
    console.log(`   ${JSON.stringify(s.text)} -> ${JSON.stringify(edits[s.text])}: ${JSON.stringify(s2.prov)}${s2.warning ? "\n      warning: " + s2.warning : ""}`);
    if (JSON.stringify(chk.simulated) !== JSON.stringify(s2.prov.simulated)) fails.push("live check and the applied edit disagree about simulated letters");
    done.push(s);
  }
  const missing = Object.keys(edits).filter(k => !done.some(s => s.text === k));
  if (missing.length) fails.push(`lines not found on page ${pno + 1}: ${JSON.stringify(missing)}`);
  if (!done.length) continue;
  const saved = ed.save(), a = render(data, pno), b = render(saved, pno);
  let changed = 0, outside = 0;
  // allowed: the line's own box as text recognition reported it plus one line height around it (points -> render pixels)
  const inBox = (x, y) => done.some(s => { const [x0, y0, x1, y1] = s.bbox, m = (y1 - y0) + 4;
    return x >= (x0 - m) * 3 && x <= (x1 + m) * 3 && y >= (y0 - m) * 3 && y <= (y1 + m) * 3; });
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { const i = (y * a.w + x) * 3;
    if (a.px[i] !== b.px[i] || a.px[i + 1] !== b.px[i + 1] || a.px[i + 2] !== b.px[i + 2]) { changed++; if (!inBox(x, y)) outside++; } }
  console.log(`   pixels changed: ${changed} of ${a.w * a.h}; outside the edited lines: ${outside}`);
  if (outside) fails.push(`${outside} pixels changed outside the edited lines`);
  if (!changed) fails.push("the saved PDF shows no change");
  reopen.push({ pno, saved, want: done.map(s => edits[s.text]) });
  console.log(`   file ${data.length} -> ${saved.length} bytes`);
  if (out) { fs.writeFileSync(out, saved); fs.writeFileSync(out.replace(/\.pdf$/i, `_p${pno}.png`), b.png); }
  for (const s of done) await ed.revert(s.id);
  const c = render(ed.save(), pno);
  let same = c.px.length === a.px.length; for (let i = 0; same && i < a.px.length; i++) if (a.px[i] !== c.px[i]) same = false;
  if (same) console.log("   revert restores the original pixels exactly"); else fails.push("reverting did not restore the original pixels");
}
// the saved PDF, opened again in the editor, must read the new text on those lines
for (const { pno, saved, want } of reopen) {
  const ed2 = new Editor(saved, "saved.pdf", { scan: async () => svc });
  await ed2.readScan(pno);
  const read = ed2.spanList(pno).filter(s => s.scan).map(s => s.text.replace(/\s/g, ""));
  for (const w of want) { const hit = read.some(r => r.includes(w.replace(/\s/g, "")));
    console.log(`   saved PDF opened again reads ${JSON.stringify(w)}: ${hit}`);
    if (!hit) fails.push(`the saved PDF, opened again, does not read ${JSON.stringify(w)}`); }
}
console.log("RESULT:", fails.length ? "FAIL: " + fails.join("; ") : "PASS");
await tess.terminate();
process.exit(fails.length ? 1 : 0);
