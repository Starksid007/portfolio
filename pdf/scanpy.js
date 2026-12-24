// The Python side of scanned-page editing: boots Pyodide with numpy and PyMuPDF, loads the scan modules
// (scan/*.py, the same files the desktop editor uses) and exposes them as plain functions.
// Used inside the scan worker in the browser, and directly by the headless test.
const FILES = ["scancore.py", "handcore.py", "scanpdf.py", "fontindex.py", "shrinkpdf.py", "scanweb.py"];

export async function bootScanPy({ loadPyodide, indexURL, readText }) {
  const py = await loadPyodide({ indexURL });
  await py.loadPackage(["numpy", "pymupdf"]);            // the copies in lib/pyodide, nothing is fetched elsewhere
  py.FS.mkdirTree("/scan");
  for (const f of FILES) py.FS.writeFile("/scan/" + f, await readText(f));
  py.runPython("import sys, warnings\nsys.path.insert(0, '/scan')\nwarnings.filterwarnings('ignore')");
  const m = py.pyimport("scanweb");
  return {
    open(bytes) { py.FS.writeFile("/doc.pdf", bytes); return m.open_doc(); },
    // files: [{name: "ArialMT.ttf", data: Uint8Array}]  -> names of the fonts now used for matching
    fonts(files) {
      py.FS.mkdirTree("/fonts");
      for (const f of files) py.FS.writeFile("/fonts/" + f.name, f.data);
      return JSON.parse(m.use_fonts());
    },
    prepare(pno) { const r = JSON.parse(m.prepare(pno)); if (r.scan) r.png = py.FS.readFile("/ocr.png"); return r; },
    analyse(pno, words, taken) { return JSON.parse(m.analyse(pno, JSON.stringify(words), JSON.stringify(taken))); },
    preview(pno, idx, text) { return JSON.parse(m.preview(pno, idx, text)); },
    // stamps: {page: [{id, png: Uint8Array, cx, cy, w, h, angle, seed}]}: signature pictures to blend into the scan
    apply(edits, stamps = {}) {
      py.FS.mkdirTree("/sig");
      const meta = {};
      for (const [pno, list] of Object.entries(stamps)) meta[pno] = list.map(({ png, ...st }) => {
        py.FS.writeFile(`/sig/${st.id}.png`, png); return { ...st, file: `/sig/${st.id}.png` }; });
      const r = JSON.parse(m.apply(JSON.stringify(edits), JSON.stringify(meta))); r.pdf = py.FS.readFile("/out.pdf"); return r;
    },
    // Compress a PDF (scan/shrinkpdf.py). tell(done, total) is called while pictures are worked on.
    shrinkOpen(bytes, name, tell) { py.FS.writeFile("/shrink.pdf", bytes); return JSON.parse(m.shrink_open(name, tell || null)); },
    shrinkSize(level) { return JSON.parse(m.shrink_size(level)); },
    shrinkPdf(level) { m.shrink_pdf(level); const pdf = py.FS.readFile("/shrink_out.pdf"); py.FS.unlink("/shrink_out.pdf"); return { pdf }; },
    shrinkPreview(level, page) { m.shrink_preview(level, page); const jpg = py.FS.readFile("/shrink.jpg"); py.FS.unlink("/shrink.jpg"); return { jpg }; },
    shrinkDrop() { m.shrink_drop(); return {}; },
  };
}

// A Python error arrives with its whole traceback; people only need the last line.
export function pyMessage(e) {
  const lines = String((e && e.message) || e).trim().split("\n");
  return lines[lines.length - 1].replace(/^[A-Za-z_.]*(Error|Exception|Unavailable):\s*/, "") || "unknown error";
}
