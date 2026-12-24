// Web worker: keeps Python (Pyodide + numpy + PyMuPDF) off the page's main thread.
import { loadPyodide } from "./lib/pyodide/pyodide.mjs";
import { bootScanPy, pyMessage } from "./scanpy.js";

const ready = bootScanPy({
  loadPyodide,
  indexURL: new URL("./lib/pyodide/", import.meta.url).href,
  readText: async f => { const r = await fetch(new URL("./scan/" + f, import.meta.url)); if (!r.ok) throw new Error("missing scan/" + f); return r.text(); },
});
ready.then(() => self.postMessage({ ready: true }), e => self.postMessage({ ready: false, error: pyMessage(e) }));

self.onmessage = async ev => {
  const { id, fn, args } = ev.data;
  try {
    const api = await ready;
    if (fn === "shrinkOpen") args[2] = (done, total) => self.postMessage({ progress: [done, total] });
    const result = api[fn](...args);
    const transfer = [];
    for (const k of ["png", "pdf", "jpg"]) if (result && result[k] instanceof Uint8Array) transfer.push(result[k].buffer);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ id, ok: false, error: pyMessage(e) });
  }
};
