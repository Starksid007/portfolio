// Scanned pages (pictures of text). Everything runs in this browser tab:
//   - text recognition: tesseract.js (lib/tesseract)
//   - letter analysis and writing the edit back into the scan: Python in a worker (lib/pyodide, scan/*.py)
// Nothing is uploaded. The parts are only loaded when a PDF really contains a scanned page.

// Typefaces worth matching scanned text against when the browser can supply installed fonts.
export const CANDIDATE_FONTS = ["ArialMT", "Arial-BoldMT", "Helvetica", "Helvetica-Bold", "HelveticaNeue", "HelveticaNeue-Bold",
  "ArialNarrow", "ArialNarrow-Bold", "TimesNewRomanPSMT", "TimesNewRomanPS-BoldMT", "Georgia", "Georgia-Bold", "Verdana",
  "Verdana-Bold", "Tahoma", "Tahoma-Bold", "TrebuchetMS", "TrebuchetMS-Bold", "CourierNewPSMT", "CourierNewPS-BoldMT"];

export class ScanService {
  // backend: {open, fonts, prepare, analyse, preview, apply} (may be async);  ocr: async png -> words
  // apply(edits, stamps): edits {page: {line: text}}, stamps {page: [{id, png, cx, cy, w, h, angle, seed}]} (signatures)
  constructor({ backend, ocr, onStatus = () => {} }) {
    this.backend = backend; this.ocr = ocr; this.onStatus = onStatus; this.words = new Map(); this.installed = false;
    this.doc = 0;
  }
  // One document at a time. -> the document's ticket: every later call names it, and a call made for a
  // document that is no longer the open one fails instead of mixing two documents up.
  async open(bytes) { const doc = ++this.doc; this.words = new Map(); await this.backend.open(bytes); return doc; }
  _current(doc) { if (doc !== this.doc) throw new Error("another PDF was opened in the meantime"); }
  // -> {scan:false} for an ordinary page, else {scan:true, kind, lines, hidden, fonts, installed}
  async read(doc, pno, taken) {
    this._current(doc);
    const mine = this.words;
    this.onStatus("Getting the scanned-page reader ready (about 40 MB the first time, then kept by the browser)");
    const p = await this.backend.prepare(pno);
    this._current(doc);
    if (!p.scan) return p;
    let words = mine.get(pno);
    if (!words) {
      this.onStatus("Reading the text on this scanned page");
      words = await this.ocr(p.png);
      mine.set(pno, words);           // `mine` belongs to this document even if another one has opened since
      this._current(doc);
    }
    this.onStatus("Measuring the letters on this page");
    const r = await this.backend.analyse(pno, words, taken);
    this._current(doc);
    return r;
  }
  async preview(doc, pno, idx, text) { this._current(doc); return this.backend.preview(pno, idx, text); }
  async apply(doc, edits, stamps = {}) { this._current(doc); const r = await this.backend.apply(edits, stamps); this._current(doc); return r; }
  // provider: async postscriptName -> {data: Uint8Array} | null (see fontsource.js). -> true when fonts were found
  async useFonts(provider) {
    const files = [];
    for (const ps of CANDIDATE_FONTS) {
      let got = null;
      try { got = await provider(ps); } catch (e) { got = null; }
      const data = got && (got.data || got);
      if (!data || !data.length) continue;
      const ttc = data[0] === 0x74 && data[1] === 0x74 && data[2] === 0x63 && data[3] === 0x66;
      files.push({ name: ps + (ttc ? ".ttc" : ".ttf"), data });
    }
    if (!files.length) return false;
    await this.backend.fonts(files);
    this.installed = true;
    return true;
  }
  dispose() { this.backend.dispose?.(); this.ocrDispose?.(); }
}

// ---------------------------------------------------------------- browser parts
function workerBackend() {
  const w = new Worker(new URL("./scan-worker.js", import.meta.url), { type: "module" });
  const waiting = new Map(); let seq = 0, fail = null;
  const ready = new Promise((res, rej) => {
    w.onmessage = ev => {
      const d = ev.data;
      if ("ready" in d) return d.ready ? res() : rej(new Error("the scanned-page reader could not start: " + d.error));
      if ("progress" in d) return void api.onProgress?.(...d.progress);
      const p = waiting.get(d.id); if (!p) return; waiting.delete(d.id);
      d.ok ? p.res(d.result) : p.rej(new Error(d.error));
    };
    w.onerror = ev => { fail = new Error("the scanned-page reader could not start" + (ev.message ? ": " + ev.message : ""));
      rej(fail); for (const p of waiting.values()) p.rej(fail); waiting.clear(); };
  });
  ready.catch(() => {});
  const call = (fn, args, transfer = []) => ready.then(() => new Promise((res, rej) => {
    if (fail) return rej(fail);
    const id = ++seq; waiting.set(id, { res, rej }); w.postMessage({ id, fn, args }, transfer);
  }));
  const api = {
    open: bytes => { const copy = bytes.slice(); return call("open", [copy], [copy.buffer]); },
    fonts: files => call("fonts", [files]),
    prepare: pno => call("prepare", [pno]),
    analyse: (pno, words, taken) => call("analyse", [pno, words, taken]),
    preview: (pno, idx, text) => call("preview", [pno, idx, text]),
    apply: (edits, stamps = {}) => call("apply", [edits, stamps]),
    dispose: () => w.terminate(),
    // compress a PDF (scan/shrinkpdf.py); onProgress(done, total) is called while its pictures are worked on
    onProgress: null,
    shrinkOpen: (bytes, name) => { const copy = bytes.slice(); return call("shrinkOpen", [copy, name], [copy.buffer]); },
    shrinkSize: level => call("shrinkSize", [level]),
    shrinkPdf: level => call("shrinkPdf", [level]),
    shrinkPreview: (level, page) => call("shrinkPreview", [level, page]),
    shrinkDrop: () => call("shrinkDrop", []),
  };
  return api;
}

// tesseract.js blocks -> flat word list ({text, bbox, conf 0..100, line}); shared with the headless test
export function wordsOf(data) {
  const words = []; let line = 0;
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    for (const w of l.words || []) words.push({ text: w.text, bbox: [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1], conf: w.confidence, line });
    line++;
  }
  return words;
}
export const OCR_PARAMS = { tessedit_pageseg_mode: "11" };     // "sparse text": finds every piece of text, tables included

function tesseractOcr() {
  let worker = null;
  const start = async () => {
    const { default: Tesseract } = await import("./lib/tesseract/tesseract.esm.min.js");
    const base = new URL("./lib/tesseract", import.meta.url).href;
    const w = await Tesseract.createWorker("eng", 1, { workerPath: base + "/worker.min.js", corePath: base, langPath: base, gzip: true });
    await w.setParameters(OCR_PARAMS);
    return w;
  };
  const ocr = async png => {
    worker ||= start();
    const w = await worker.catch(e => { worker = null; throw new Error("text recognition could not start: " + (e.message || e)); });
    const { data } = await w.recognize(new Blob([png], { type: "image/png" }), {}, { blocks: true });
    return wordsOf(data);
  };
  ocr.dispose = () => worker?.then(w => w.terminate()).catch(() => {});
  return ocr;
}

export function browserScanService(onStatus) {
  const ocr = tesseractOcr();
  const s = new ScanService({ backend: workerBackend(), ocr, onStatus });
  s.ocrDispose = ocr.dispose;
  return s;
}
