// Headless check of signature placement (the same JS and Python the browser runs, without a worker).
//
//   bun tests/test-sign.mjs <file.pdf> <signature.png> [out.pdf]
//
// Works on ordinary and scanned PDFs; a scanned one needs tesseract.js for Node (see test-scan.mjs).
// Places the picture on page 1, moves, resizes and turns it, and verifies on the saved PDF that only the area
// of the signature changed, that the page keeps its size and text, and that removing the signature (and
// undoing everything) restores the page exactly.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Editor, mupdf } from "../engine.js";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [inp, sig, out] = process.argv.slice(2);
const data = new Uint8Array(fs.readFileSync(inp)), png = new Uint8Array(fs.readFileSync(sig));
const Z = 3;

let svc = null;
const scan = async () => {
  if (svc) return svc;
  const { ScanService, wordsOf, OCR_PARAMS } = await import("../scan.js");
  const { bootScanPy } = await import("../scanpy.js");
  const { loadPyodide } = await import("../lib/pyodide/pyodide.mjs");
  const { createWorker } = await import(process.env.TESSERACT_JS || "tesseract.js");
  const tess = await createWorker("eng", 1, { langPath: path.join(web, "lib/tesseract"), gzip: true, cacheMethod: "none" });
  await tess.setParameters(OCR_PARAMS);
  const backend = await bootScanPy({ loadPyodide, indexURL: path.join(web, "lib/pyodide") + "/", readText: async f => fs.readFileSync(path.join(web, "scan", f), "utf8") });
  svc = new ScanService({ backend, ocr: async p => wordsOf((await tess.recognize(Buffer.from(p), {}, { blocks: true })).data) });
  svc.stop = () => tess.terminate();
  return svc;
};

function shot(bytes) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf"), page = doc.loadPage(0);
  const pix = page.toPixmap(mupdf.Matrix.scale(Z, Z), mupdf.ColorSpace.DeviceRGB, false, true);
  const b = page.getBounds(), r = { w: pix.getWidth(), h: pix.getHeight(), px: pix.getPixels().slice(), pages: doc.countPages(), size: [b[2] - b[0], b[3] - b[1]],
    text: JSON.parse(page.toStructuredText("preserve-whitespace").asJSON()).blocks.flatMap(bl => (bl.lines || []).map(l => l.text)).join("\n") };
  pix.destroy?.(); page.destroy?.(); doc.destroy?.();
  return r;
}
const worst = (a, b) => { let m = a.px.length === b.px.length ? 0 : 999; for (let i = 0; !m && i < a.px.length; i++) if (a.px[i] !== b.px[i]) m = 1; return m; };

const ed = new Editor(data, path.basename(inp), { scan });
const fails = [], before = shot(data), [pw, ph] = ed.pageSizes[0];
const scanned = ed.scanPages.has(0) && (await ed.readScan(0))?.status === "ok";
console.log(`page 1 is ${scanned ? "a scan" : "an ordinary page"}`);
for (const match of scanned ? [true, false] : [false]) {
  const { id } = await ed.signSet(null, { page: 0, png, cx: 0.3 * pw, cy: 0.5 * ph, w: 120 });
  await ed.signSet(id, { cx: 0.62 * pw, cy: 0.72 * ph });               // move
  await ed.signSet(id, { w: 150, angle: -8, match });                    // resize, turn
  const s = ed.signList(0)[0], saved = ed.save(), after = shot(saved);
  // the turned picture fits in a circle of this radius about its centre
  const r = 0.5 * Math.hypot(s.w, s.h) + 6;
  let changed = 0, far = 0, faint = 0;
  for (let y = 0; y < after.h; y++) for (let x = 0; x < after.w; x++) {
    const i = (y * after.w + x) * 3, d = Math.max(Math.abs(after.px[i] - before.px[i]), Math.abs(after.px[i + 1] - before.px[i + 1]), Math.abs(after.px[i + 2] - before.px[i + 2]));
    if (!d) continue;
    changed++;
    if (Math.hypot(x / Z - s.cx, y / Z - s.cy) <= r) continue;
    // a page that contains a see-through picture is blended by the renderer in one more step, which can round
    // existing pixels by a level or two out of 255: that is not a change of the page's content
    if (d > 3) far++; else faint = Math.max(faint, d);
  }
  const how = match && !s.note ? "matched to the scan" : "placed on top";
  console.log(`signature ${how}: ${changed} pixels changed, outside its area: ${far}${faint ? ` (renderer rounding elsewhere: at most ${faint}/255)` : ""}${s.note ? "  note: " + s.note : ""}`);
  if (!changed) fails.push("the signature does not show in the saved PDF");
  if (far) fails.push(`${far} pixels changed away from the signature`);
  if (match && s.note) fails.push("the signature was not matched to the scan");
  const same = after.pages === before.pages && after.size.join() === before.size.join() && after.text === before.text;
  console.log(`   page count, size and text unchanged: ${same}`);
  if (!same) fails.push("the page itself changed");
  if (out) fs.writeFileSync(out.replace(/\.pdf$/, `_${match ? "matched" : "ontop"}.pdf`), saved);
  await ed.signSet(id, { remove: true });
  if (worst(shot(ed.save()), before)) fails.push("removing the signature did not restore the page");
  await ed.undo();                                                       // the removal
  if (worst(shot(ed.save()), after)) fails.push("undo did not bring the signature back as it was");
  while (ed.canUndo()) await ed.undo();
  if (ed.sigs.size || worst(shot(ed.save()), before)) fails.push("undoing everything did not restore the page");
  else console.log("   remove, undo and undo-all behave exactly");
}
// a picture that is not a picture must be refused and leave nothing behind
let refused = false;
try { await ed.signSet(null, { page: 0, png: new Uint8Array([1, 2, 3, 4]), cx: 10, cy: 10, w: 50 }); } catch (e) { refused = true; }
if (!refused || ed.sigs.size || ed.canUndo()) fails.push("a broken picture was accepted as a signature");
svc?.stop?.();
console.log("RESULT:", fails.length ? "FAIL: " + fails.join("; ") : "PASS");
process.exit(fails.length ? 1 : 0);
