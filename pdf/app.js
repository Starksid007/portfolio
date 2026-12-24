import { localFontsSupported, localFontsGranted, enableLocalFonts, localFontsEnabled, provideFont } from "./fontsource.js";
import { chooseSignature, mountSignature } from "./sign.js";
import { imagesToPdf, isPicture } from "./images.js";
import { compressPdf, isPdf } from "./compress.js";
import { resizeImage } from "./resize.js";
import { unlockPdf } from "./unlock.js";
import { navigation } from "./nav.js";

const $ = s => document.querySelector(s);
const state = { ed: null, pages: [], spans: {}, zoom: 1.25, urls: {}, selected: null, editor: null, name: "", rendered: new Set(),
                order: {}, reading: null, signs: {}, sigUrls: {}, selSig: null, placing: null };
let Editor = null;
const HINT = $("#selInfo").innerHTML;

// Scanned pages need a text reader and a letter analyser (lib/tesseract, lib/pyodide). They are loaded
// only when a PDF really has a scanned page, and run inside this tab like everything else.
let scanSvc = null;
const scanService = async () => {
  if (!scanSvc) {
    const { browserScanService } = await import("./scan.js");
    scanSvc = browserScanService(msg => { if (state.reading != null) reading(state.reading, msg); });
    if (localFontsEnabled()) await scanSvc.useFonts(provideFont).catch(() => {});
  }
  return scanSvc;
};

function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 3200); }
function busy(on) { $("#busy").classList.toggle("on", on); }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hex = c => "#" + c.toString(16).padStart(6, "0");
const showWs = s => s.replace(/ /g, "\u00b7");
const nextFrame = () => new Promise(r => setTimeout(r, 0));

// ------------------------------------------------------------ boot
(async () => {
  try {
    ({ Editor } = await import("./engine.js"));
    $("#dropMsg").innerHTML = 'Drop a PDF here, or click <b>Open PDF</b><br><button id="sampleBtn" style="margin-top:12px">Try a sample PDF</button>';
    $("#sampleBtn").onclick = async () => { const b = await (await fetch("samples/invoice.pdf")).arrayBuffer(); openFile(new File([b], "sample-invoice.pdf", { type: "application/pdf" })); };
    $("#openBtn").disabled = false; $("#imgBtn").disabled = false; $("#zipBtn").disabled = false; $("#keyBtn").disabled = false; $("#dropPics").hidden = false;
    if (await localFontsGranted()) await enableLocalFonts();
  } catch (e) {
    $("#dropMsg").textContent = "Could not load the PDF engine: " + e.message + ". Try a recent Chrome, Edge, Safari or Firefox.";
  }
})();

// ------------------------------------------------------------ images to PDF
// The pictures are worked on in this tab (imgpdf.js, loaded when it is first needed); nothing is uploaded.
let pics = null, picPdf = null;
const picHost = {
  async options() {
    const m = await import("./imgpdf.js");
    pics ??= new m.Pictures();
    return { levels: m.LEVELS.map(l => l[0]), pages: m.PAGES.map(p => [p[0], p[1]]) };
  },
  async add(blob, name) { await nextFrame(); picPdf = null; return pics.add(new Uint8Array(await blob.arrayBuffer()), name || "picture", blob.size); },
  thumb: id => URL.createObjectURL(new Blob([pics.thumb(id)], { type: "image/jpeg" })),
  preview(id, level) { const [data, type] = pics.preview(id, level); return URL.createObjectURL(new Blob([data], { type })); },
  async pdf(ids, level, page) {
    const key = ids.join(",") + "|" + level + "|" + page;
    if (picPdf?.key !== key) {
      for (const id of ids) for (let l = 0; l <= level; l++) if (!pics.ready(id, l)) { pics.make(id, l); await nextFrame(); }      // a step at a time, so the page stays alive
      picPdf = { key, data: pics.pdf(ids, level, page) };
    }
    return picPdf.data;
  },
  async size(ids, level, page) { return (await this.pdf(ids, level, page)).length; },
  async save(ids, level, page, name) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([await this.pdf(ids, level, page)], { type: "application/pdf" })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  },
  async open(ids, level, page, name) { if (!mayReplace()) return false; await openFile(new File([await this.pdf(ids, level, page)], name, { type: "application/pdf" }), true); },
  drop(ids) { picPdf = null; pics?.drop(ids); },
};
const openImages = files => { if (Editor) nav.show("images", files); };      // pictures given to the Edit page go to Images to PDF

// ------------------------------------------------------------ compress PDF
// The PDF is compressed in this tab, by the same Python that reads scanned pages (scan/shrinkpdf.py); nothing is uploaded.
const zipHost = {
  wait: "Getting the compressor ready (about 40 MB the first time, then kept by the browser)…",
  b: null, at: null,
  async load(f) {
    const b = this.b = (await scanService()).backend; this.at = null;
    if (!b.shrinkOpen) throw new Error("this page is using an older copy of the editor; reload the page and choose the PDF again");
    b.onProgress = (done, total) => { this.at = { done, total }; };
    return b.shrinkOpen(new Uint8Array(await f.arrayBuffer()), f.name || "document.pdf");
  },
  size(level) { this.at = null; return this.b.shrinkSize(level); },
  progress() { return this.at; },
  async preview(level, page) { return URL.createObjectURL(new Blob([(await this.b.shrinkPreview(level, page)).jpg], { type: "image/jpeg" })); },
  async save(level, name) {
    const { pdf } = await this.b.shrinkPdf(level);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  },
  async open(level, name) { if (!mayReplace()) return false; const { pdf } = await this.b.shrinkPdf(level); await openFile(new File([pdf], name, { type: "application/pdf" }), true); },
  drop() { return this.b?.shrinkDrop(); },
};

// ------------------------------------------------------------ unlock PDF
// The copy is made in this tab (unlockpdf.js, loaded when it is first needed); neither the PDF nor the password is uploaded or kept.
const keyHost = {
  u: null, turn: 0,
  async load(f) {
    const mine = ++this.turn, m = await import("./unlockpdf.js"), u = new m.Unlocker(new Uint8Array(await f.arrayBuffer()), f.name || "document.pdf");
    if (mine !== this.turn) throw new Error("another PDF was chosen meanwhile");
    this.u = u; return u.info();
  },
  async unlock(password) { await nextFrame(); return this.u.unlock(password); },
  async save(name) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([this.u.pdf()], { type: "application/pdf" })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  },
  async open(name) { if (!mayReplace()) return false; await openFile(new File([this.u.pdf()], name, { type: "application/pdf" }), true); },
  drop() { this.u = null; this.turn++; },
};

// ------------------------------------------------------------ open / render
// Another PDF takes the place of the one on the Edit page: ask first when that one has edits.
const mayReplace = () => !$("#editCount").textContent ||
  confirm(`The PDF on the Edit page has edits ${$("#editCount").textContent}. Anything you have not downloaded will be lost.\n\nOpen the other PDF instead?`);
async function openFile(f, asked = false) {
  if (!f || !Editor) return;
  if (isPicture(f)) return openImages([f]);
  if (!asked && !mayReplace()) return;
  busy(true); await nextFrame();
  try {
    let ed;
    try { ed = new Editor(await f.arrayBuffer(), f.name, { fontProvider: provideFont, scan: scanService }); }
    catch (e) { throw new Error(/password/i.test(e.message) ? e.message : "this file doesn't look like a valid PDF"); }
    state.ed?.close(); state.ed = ed;
    [...Object.values(state.urls), ...Object.values(state.sigUrls)].forEach(u => URL.revokeObjectURL(u));
    Object.assign(state, { name: f.name, pages: ed.pageSizes, spans: {}, urls: {}, selected: null, editor: null, rendered: new Set(), order: {}, reading: null,
      signs: {}, sigUrls: {}, selSig: null });
    placing(null);
    $("#fname").textContent = f.name; $("#drop").style.display = "none"; $("#pane-edit").classList.add("has-doc");
    ["#zoom", "#dlBtn", "#find", "#signBtn"].forEach(s => $(s).disabled = false);
    $("#undoBtn").disabled = true;
    buildPages(); loadAll();
    renderSide();
  } catch (e) { if (/password/i.test(e.message)) { toast("This PDF asks for a password: unlock it here first"); nav.show("unlock", [f]); }      // handed to Unlock PDF
    else toast("Could not open: " + e.message); }
  busy(false);
}

const io = new IntersectionObserver(entries => {
  for (const en of entries) if (en.isIntersecting) { const i = +en.target.dataset.page; if (!state.rendered.has(i)) renderImg(i); }
}, { root: $("#viewer"), rootMargin: "600px" });

function buildPages() {
  const wrap = $("#pages"); wrap.innerHTML = ""; state.rendered = new Set(); io.disconnect();
  state.pages.forEach(([w, h], i) => {
    const d = document.createElement("div"); d.className = "page"; d.id = "page" + i; d.dataset.page = i;
    d.style.width = w * state.zoom + "px"; d.style.height = h * state.zoom + "px";
    d.innerHTML = `<span class="pno">Page ${i + 1}</span><img alt="">`;
    wrap.appendChild(d); io.observe(d);
  });
}
function renderImg(i) {
  state.rendered.add(i);
  const [w, h] = state.pages[i];
  const z = Math.min(state.zoom * Math.max(window.devicePixelRatio || 1, 1.5), 4000 / Math.max(w, h)); // cap ~4000px
  const png = state.ed.render(i, z);
  if (state.urls[i]) URL.revokeObjectURL(state.urls[i]);
  state.urls[i] = URL.createObjectURL(new Blob([png], { type: "image/png" }));
  $(`#page${i} img`).src = state.urls[i];
}
// Ordinary pages list their text at once. A page that looks like a scan has to be read first (several
// seconds), so it is read when it scrolls into view, one page at a time; its text appears when that is done.
let scanIO = null, scanChain = Promise.resolve();
function loadAll() {
  const ed = state.ed;
  scanIO?.disconnect();
  scanIO = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    scanIO.unobserve(e.target); readScan(+e.target.dataset.page);
  }), { root: $("#viewer"), rootMargin: "200px" });
  state.pages.forEach((_, i) => {
    if (!ed.scanPages.has(i) || ed.scanInfo.has(i)) return loadSpans(i);
    chip(i, "Scanned page", ""); scanIO.observe($("#page" + i)); loadSigns(i);
  });
}
function readScan(i) {
  const ed = state.ed;
  chip(i, "Scanned page: waiting to be read", "busy");
  scanChain = scanChain.then(async () => {
    if (state.ed !== ed) return;
    state.reading = i; reading(i, "Getting the scanned-page reader ready");
    try { await ed.readScan(i); } catch (e) { console.error(e); }
    state.reading = null; reading(i, null);
    if (state.ed !== ed) return;
    loadSpans(i); renderSide();
  });
}
function reading(i, msg) {
  const pg = $("#page" + i); if (!pg) return;
  let d = pg.querySelector(".reading");
  if (!msg) return d?.remove();
  if (!d) { d = document.createElement("div"); d.className = "reading"; pg.appendChild(d); chip(i, "Scanned page: reading", "busy"); }
  d.textContent = msg;
}
function chip(i, text, cls) {
  const pg = $("#page" + i); if (!pg) return;
  let c = pg.querySelector(".chip");
  if (!text) return c?.remove();
  if (!c) { c = document.createElement("span"); pg.appendChild(c); }
  c.className = "chip " + cls; c.textContent = text; c.onclick = null; c.title = "";
  return c;
}
function scanChip(i) {
  const ed = state.ed, c = ed.scanInfo.get(i);
  if (!c) return chip(i, ed.scanPages.has(i) ? "Scanned page" : "", "");
  if (c.status === "ok") {
    const el = chip(i, !c.lines ? "Scanned page: no text found" : c.editable === c.lines
      ? `Scanned page: all ${c.lines} lines editable` : `Scanned page: ${c.editable} of ${c.lines} lines editable`, "");
    if (el) el.title = "Lines shown in grey cannot be edited; click one to see why.";
  } else {
    const el = chip(i, "Scanned page: could not be read (" + c.message + "). Click to try again", "err");
    if (el) el.onclick = () => { ed.scanInfo.delete(i); readScan(i); };
  }
}
function loadSigns(i) {
  const pg = $("#page" + i), ed = state.ed; if (!pg) return;
  pg.querySelectorAll(".sig").forEach(e => e.remove());
  for (const k of Object.keys(state.signs)) if (state.signs[k].page === i) delete state.signs[k];
  for (const g of ed.signList(i)) {
    state.signs[g.id] = g;
    state.sigUrls[g.id] ||= URL.createObjectURL(new Blob([ed.signPng(g.id)], { type: "image/png" }));
    const el = mountSignature(pg, g, state.zoom, state.sigUrls[g.id], {
      select: id => selectSign(id), change: f => doSign(g.id, f), remove: () => doSign(g.id, { remove: true }) });
    if (state.selSig === g.id) el.classList.add("sel");
  }
  if (state.selSig && !state.signs[state.selSig]) state.selSig = null;
}
function loadSpans(i) {
  const pg = $("#page" + i); if (!pg) return;
  pg.querySelectorAll(".span").forEach(e => e.remove());
  loadSigns(i);
  const ed = state.ed;
  if (ed.scanPages.has(i) && !ed.scanInfo.has(i)) return;      // a scan that has not been read yet
  scanChip(i);
  const list = ed.spanList(i);
  state.order[i] = list.map(s => s.id);
  for (const s of list) {
    state.spans[s.id] = s;
    const [x0, y0, x1, y1] = s.bbox, z = state.zoom, e = document.createElement("div");
    const locked = s.scan && !s.editable;
    e.className = "span" + (locked ? " locked" : "") + (s.edited != null ? (s.warning ? " warn" : " edited") : "") + (state.selected === s.id ? " sel" : "");
    e.dataset.id = s.id;
    Object.assign(e.style, { left: x0 * z + "px", top: y0 * z + "px", width: (x1 - x0) * z + "px", height: (y1 - y0) * z + "px" });
    e.title = locked ? "Can't be edited: " + s.reason : (s.edited ?? s.text);
    e.onclick = ev => { ev.stopPropagation(); startEdit(s.id); };
    pg.appendChild(e);
  }
  applyFind();
}

// ------------------------------------------------------------ editing
function cssFont(s) {
  const n = s.font.toLowerCase();
  const fam = /courier|mono|menlo|consol|code/.test(n) || (s.flags & 8) ? "ui-monospace, Menlo, monospace"
            : (/times|georgia|garamond|serif|roman|cambria|minion/.test(n) && !/sans/.test(n)) ? "Georgia, 'Times New Roman', serif"
            : "-apple-system, Helvetica, Arial, sans-serif";
  return { fam, bold: (s.flags & 16) || /bold|black|heavy/.test(n), ital: (s.flags & 2) || /italic|oblique/.test(n) };
}

async function startEdit(id) {
  if (state.editor && state.editor.id === id) return;
  await closeEditor(true);
  const s = state.spans[id]; if (!s) return;
  state.selected = id; state.selSig = null;
  document.querySelectorAll(".span.sel, .sig.sel").forEach(e => e.classList.remove("sel"));
  const el = document.querySelector(`.span[data-id="${CSS.escape(id)}"]`); if (!el) return;
  el.classList.add("sel");
  if (s.scan && !s.editable) { renderFontPanel(null); return renderSide(); }
  const [x0, y0, x1, y1] = s.bbox, z = state.zoom, f = cssFont(s);
  const inp = document.createElement("input");
  inp.className = "editbox"; inp.value = s.edited ?? s.text; inp.spellcheck = false;
  Object.assign(inp.style, { left: (x0 * z - 4) + "px", top: (y0 * z - 3) + "px", height: ((y1 - y0) * z + 6) + "px",
    fontSize: s.size * z + "px", fontFamily: f.fam, fontWeight: f.bold ? 700 : 400, fontStyle: f.ital ? "italic" : "normal",
    minWidth: Math.max((x1 - x0) * z + 12, 60) + "px" });
  const grow = () => { inp.style.width = "0px"; inp.style.width = (inp.scrollWidth + 8) + "px"; };
  inp.oninput = () => { grow(); scheduleCheck(); };
  inp.onkeydown = ev => {
    if (ev.key === "Enter") { ev.preventDefault(); closeEditor(true); }
    else if (ev.key === "Escape") { ev.preventDefault(); closeEditor(false); renderSide(); }
    else if (ev.key === "Tab") { ev.preventDefault(); const nx = neighbour(id, ev.shiftKey ? -1 : 1); closeEditor(true).then(() => nx && startEdit(nx)); }
  };
  inp.onblur = () => setTimeout(() => { if (state.editor && state.editor.inp === inp) closeEditor(true); }, 150);
  el.parentElement.appendChild(inp); state.editor = { id, inp };
  grow(); inp.focus(); inp.select();
  renderSide(); scheduleCheck();
}
function neighbour(id, dir) {
  const ids = state.pages.flatMap((_, p) => state.order[p] || []).filter(k => {
    const s = state.spans[k]; return k === id || (s && !(s.scan && !s.editable)); });
  return ids[ids.indexOf(id) + dir] || null;
}
let checkTimer;
function scheduleCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(async () => { const ed = state.editor; if (!ed) return;
    try { const r = await state.ed.check(ed.id, ed.inp.value); if (state.editor === ed) renderCheck(r); }
    catch (e) { console.error(e); const box = $("#liveCheck");
      if (state.editor === ed && box) box.innerHTML = `<div class="note warn">This text could not be checked: ${esc(e.message || String(e))}</div>`; } }, 180);
}
function renderCheck(r) {
  const box = $("#liveCheck"); if (!box) return;
  if (r.scan) {
    if (!r.ok) { box.innerHTML = ""; return renderFontPanel(null); }
    const list = a => `<b>${esc(a.join(" "))}</b>`, one = a => a.length === 1, notes = [];
    if (r.hand) {
      const stuck = r.stuck || [], lack = r.lack || [], never = r.unavailable.filter(t => !stuck.includes(t));
      if (stuck.length) notes.push(`Only the changed part of ${list(stuck)} would be written anew, but ${list(lack)} ${one(lack) ? "is" : "are"} not written on ${one(lack) ? "its" : "their"} own anywhere on this page. The rest of the word is not rewritten to get it done. The desktop editor can also cut letters out of other words.`);
      if (never.length) notes.push(`${list(never)} can't be written here: ${one(never) ? "it is" : "they are"} not written anywhere on this page. In the browser a handwritten word can only be the same word taken from elsewhere on the page, or be changed inside with letters that are written on their own on the page; the desktop editor can also put words together from parts.`);
      if (r.fit) notes.push(`The new text is longer than the free space and ${esc(r.fit)}. It can't be applied like this: writing on a scanned page cannot push other writing aside, so shorten it.`);
      if ((r.joined || []).length) notes.push(`${list(r.joined)} ${one(r.joined) ? "is" : "are"} put together from parts of other words on this page. The strokes are the writer's own, but the joins are new: look at ${one(r.joined) ? "it" : "them"} closely.`);
      if (state.editor && !state.editor.inp.value.trim()) notes.push("With no text left, the whole line is taken off the page.");
      const used = r.moved + r.page;
      box.innerHTML = notes.length ? notes.map(n => `<div class="note warn">${n}</div>`).join("")
        : `<div class="note ok">Every word is the writer's own, taken from this page${used ? `: ${r.kept ? r.kept + (r.kept === 1 ? " letter stays" : " letters stay") + " untouched, " : ""}${used} ${used === 1 ? "is" : "are"} re-used` : ""}. Nothing is drawn with a font.</div>`;
      return renderFontPanel(null);
    }
    if (r.unavailable.length) notes.push(`${list(r.unavailable)} can't be drawn: ${one(r.unavailable) ? "it is" : "they are"} not printed anywhere on this page and not in the matched font.`);
    if (r.simulated.length) notes.push(`${list(r.simulated)} ${one(r.simulated) ? "is" : "are"} not printed anywhere on this page in this style. ${one(r.simulated) ? "It" : "They"} will be simulated to match the scan and can look slightly cleaner than the real letters.`);
    if (r.fit) notes.push(`The new text is longer than the free space and ${esc(r.fit)}. It can't be applied like this: text on a scanned page cannot push other text aside, so shorten it.`);
    const used = r.moved + r.page, heavy = r.weighed || [];
    const count = [r.kept ? `${r.kept} ${r.kept === 1 ? "stays" : "stay"} untouched` : "", used ? `${used} ${used === 1 ? "is" : "are"} re-used from the scan` : ""].filter(Boolean).join(", ");
    // a letter the page only has in another weight: a real one is used, made as heavy as its neighbours, and said so
    const made = heavy.length ? `<div class="note info">${list(heavy)} ${one(heavy) ? "is" : "are"} not printed anywhere on this page in the weight of this line. ${one(heavy) ? "A real one" : "Real ones"} from this page ${one(heavy) ? "is" : "are"} used and made as heavy as the letters beside ${one(heavy) ? "it" : "them"}.</div>` : "";
    // one sign the reader got wrong does not lock the line: it is said, and the sign is left as printed
    const odd = (r.unsure || []).length ? `<div class="note info">One sign in this line, shown here as ${list(r.unsure)}, could not be read with certainty. It stays exactly as it is printed unless you change it.</div>` : "";
    box.innerHTML = notes.length ? notes.map(n => `<div class="note warn">${n}</div>`).join("") + made + odd
      : `<div class="note ok">Every letter is a real scanned letter from this page${count ? ": " + count : ""}. The result will match the rest of the page.</div>` + made + odd;
    return renderFontPanel(r);
  }
  if (!r.native) box.innerHTML = `<div class="note warn">This PDF's font can't be reused for new text, so it will be drawn with <b>${esc(r.fallback)}</b>.</div>`;
  else if (r.missing.length) box.innerHTML = `<div class="note warn">Not in the PDF's embedded font: <b>${esc(r.missing.join(" "))}</b><br>Those characters will use <b>${esc(r.fallback)}</b>. Everything else keeps the original font.</div>`;
  else box.innerHTML = `<div class="note ok">All characters are available in the original embedded font. The result will match exactly.</div>`;
  renderFontPanel(r);
}
function renderFontPanel(r) {
  const p = $("#fontPanel");
  const needs = r && (r.scan ? r.simulated.length : (r.missing.length || !r.native)) && !r.installed;
  if (!needs) { p.innerHTML = ""; return; }
  if (localFontsSupported() && !localFontsEnabled())
    p.innerHTML = `<div class="fontbar">${r.scan ? "Simulated letters are drawn from the closest built-in font. " : ""}For a closer match, let this page use the fonts installed on your computer.<br>
      <button id="lfBtn">Use my installed fonts</button></div>`;
  else if (!localFontsSupported())
    p.innerHTML = `<div class="fontbar">Tip: open this page in Chrome or Edge to draw ${r.scan ? "simulated" : "missing"} letters with the exact font installed on your computer.</div>`;
  else p.innerHTML = `<div class="fontbar">This font is not installed on your computer, so the closest built-in font is used.</div>`;
  const b = $("#lfBtn");
  if (b) b.onclick = async () => {
    if (await enableLocalFonts()) {
      state.ed.clearFallbacks(); toast("Installed fonts enabled.");
      await closeEditor(false);
      // scanned pages are matched again with the installed fonts; ordinary pages are simply redrawn
      await doEdit(async () => { if (!(await state.ed.rereadScans(provideFont))) await state.ed.rebuild(); }, null, true);
      const lost = state.ed.dropped || [];
      if (lost.length) toast(`${lost.length === 1 ? "One edit was" : lost.length + " edits were"} removed: with the installed fonts ${lost.length === 1 ? "its line is" : "their lines are"} no longer editable (${lost.map(t => JSON.stringify(t)).join(", ")}).`);
    }
    else toast("Font access was not granted.");
  };
}

async function closeEditor(apply) {
  const ed = state.editor; if (!ed) return;
  state.editor = null; ed.inp.remove();
  const s = state.spans[ed.id], cur = s.edited ?? s.text;
  if (!apply || ed.inp.value === cur) return;
  await doEdit(() => state.ed.setEdit(ed.id, ed.inp.value), ed.id);
}
async function doEdit(fn, id, allPages = false) {
  busy(true); await nextFrame();
  try {
    const page = await fn();
    $("#undoBtn").disabled = !state.ed.canUndo();
    const pages = allPages ? state.pages.map((_, i) => i) : page != null ? [page] : [];
    for (const p of pages) { if (state.rendered.has(p) || !allPages) renderImg(p); loadSpans(p); }
    renderSide();
    const w = id && state.ed.warnings.get(id); if (w) toast(w);
  } catch (e) { console.error(e); toast("Edit failed: " + e.message); }
  busy(false);
}

// ------------------------------------------------------------ signatures
// Pick one, click the page to place it, then drag it, resize it, turn it or remove it.
function placing(pic) {
  state.placing = pic; $("#pages").classList.toggle("placing", !!pic);
  $("#signBtn").textContent = pic ? "Cancel signing" : "Sign";
}
function selectSign(id) {
  if (state.editor) closeEditor(true);
  state.selSig = id; state.selected = null;
  document.querySelectorAll(".span.sel, .sig.sel").forEach(e => e.classList.remove("sel"));
  if (id) document.querySelector(`.sig[data-id="${id}"]`)?.classList.add("sel");
  renderFontPanel(null); renderSide();
}
async function doSign(id, f) {
  busy(true); await nextFrame();
  try {
    const r = await state.ed.signSet(id, f);
    $("#undoBtn").disabled = !state.ed.canUndo();
    state.selSig = f.remove ? null : r.id; state.selected = null;
    renderImg(r.page); loadSpans(r.page); renderSide();
    const note = state.signs[r.id]?.note; if (note && !id) toast(note);
  } catch (e) { console.error(e); toast("Signature failed: " + e.message); if (id && state.signs[id]) loadSigns(state.signs[id].page); }
  busy(false);
}
$("#signBtn").onclick = async () => {
  if (state.placing) return placing(null);
  await closeEditor(true);
  let pic; $("#app").inert = true;      // while the signature is being made, the page behind it cannot be reached by keyboard either
  try { pic = await chooseSignature(); } finally { $("#app").inert = false; }
  if (!pic) return;
  placing(pic); toast("Click the page where the signature should go");
};
$("#pages").addEventListener("click", e => {
  const pic = state.placing, pg = e.target.closest(".page"); if (!pic || !pg) return;
  e.stopPropagation(); placing(null);
  const i = +pg.dataset.page, r = pg.getBoundingClientRect(), [pw, ph] = state.pages[i], ratio = pic.h / pic.w;
  let w = Math.min(150, pw * 0.35); if (w * ratio > 64) w = 64 / ratio;
  const half = [w / 2, w * ratio / 2], fit = (v, m, max) => Math.min(Math.max(v, Math.min(m, max / 2)), Math.max(max - m, max / 2));
  const png = Uint8Array.from(atob(pic.url.split(",")[1]), c => c.charCodeAt(0));
  doSign(null, { png, page: i, w, cx: fit((e.clientX - r.left) / state.zoom, half[0], pw), cy: fit((e.clientY - r.top) / state.zoom, half[1], ph) });
}, true);
function signSide(g) {
  $("#selInfo").innerHTML = `<div class="kv">
    <b>Page</b><span>${g.page + 1}</span>
    <b>Width</b><span>${g.w.toFixed(0)} pt (${(g.w / 72 * 2.54).toFixed(1)} cm)</span>
    <b>Turned</b><span>${g.angle ? g.angle.toFixed(1) + "\u00b0" : "not turned"}</span></div>
    ${g.scan ? `<label class="tg" style="margin-top:10px;color:var(--ink)"><input id="sigMatch" type="checkbox" ${g.match ? "checked" : ""}> Match the scan</label>
      <div class="note info">${g.match ? "The signature is blended into the scanned picture, with the page's own softness, grain and ink strength, as if it had been signed before scanning."
        : "The signature sits on top of the page as a clean picture."}</div>` : ""}
    ${g.note ? `<div class="note warn">${esc(g.note)}</div>` : ""}
    <div class="note info">Drag it to move it. Drag the square corner to resize it and the round handle above it to turn it.</div>
    <button id="sigRemove" style="margin-top:8px">Remove signature</button>`;
  $("#sigRemove").onclick = () => doSign(g.id, { remove: true });
  if ($("#sigMatch")) $("#sigMatch").onchange = e => doSign(g.id, { match: e.target.checked });
}

// ------------------------------------------------------------ side panel
function provText(p) {
  const parts = [];
  if (p.untouched) parts.push(`${p.untouched} untouched`);
  if (p.moved) parts.push(`${p.moved} moved`);
  if (p.page) parts.push(`${p.page} copied from this page`);
  if (p.weighed && p.weighed.length) parts.push(`${p.weighed.join(" ")} taken from this page and made as heavy as the letters beside ${p.weighed.length === 1 ? "it" : "them"}`);
  if (p.joined) parts.push(`${p.joined} put together from parts of other words`);
  if (p.simulated.length) parts.push(`${p.simulated.length} simulated (${p.simulated.join(" ")})`);
  if (p.missing.length) parts.push(`${p.missing.length} not drawn (${p.missing.join(" ")})`);
  return "Letters in this edit: " + (parts.join(", ") || "none") + ".";
}
function renderSide() {
  const s = state.spans[state.selected], g = state.signs[state.selSig];
  $("#selTitle").textContent = g ? "Selected signature" : "Selected text";
  if (g) signSide(g);
  else if (s) {
    $("#selInfo").innerHTML = `<div class="kv">
      <b>Original</b><span style="word-break:break-word">${esc(showWs(s.text))}</span>
      ${s.edited != null ? `<b>Now</b><span style="word-break:break-word">${esc(showWs(s.edited))}</span>` : ""}
      ${s.scan ? `<b>Source</b><span>${s.hand ? "Handwriting on a scanned picture" : "Scanned picture"}</span>` : ""}
      ${s.hand ? `<b>Font</b><span class="muted">none: edited from the writer's own words</span>`
        : `<b>Font</b><span>${esc(s.font.split("+").pop() || "unknown")}${s.scan && s.font ? ' <span class="muted">(closest match)</span>' : ""}</span>`}
      <b>Size</b><span>${s.size.toFixed(2)} pt</span>
      <b>Color</b><span><i class="sw" style="background:${hex(s.color)}"></i>${hex(s.color)}</span>
      <b>Page</b><span>${s.page + 1}</span></div>
      ${s.native === "ok" ? "" : `<div class="note warn">Original font can't be reused: ${esc(s.native)}</div>`}
      ${s.scan && !s.editable ? `<div class="note info">This line can't be edited: ${esc(s.reason || "it could not be analysed reliably")}.</div>` : ""}
      ${s.scan && s.prov && s.edited != null ? `<div class="note info">${esc(provText(s.prov))}</div>` : ""}
      <div id="liveCheck"></div>
      ${s.warning ? `<div class="note warn">${esc(s.warning)}</div>` : ""}
      ${s.edited != null ? `<button id="revSel" style="margin-top:8px">Revert to original</button>` : ""}`;
    const rb = $("#revSel"); if (rb) rb.onclick = () => doEdit(() => state.ed.revert(s.id), s.id);
  } else $("#selInfo").innerHTML = HINT;
  const edited = Object.values(state.spans).filter(x => x.edited != null), signs = Object.values(state.signs);
  $("#editCount").textContent = edited.length + signs.length ? `(${edited.length + signs.length})` : "";
  $("#edits").innerHTML = edited.length + signs.length ? signs.map(x => `
    <div class="edit-item" data-sig="${x.id}">
      <div class="new">Signature</div>
      <div class="row"><span class="muted">Page ${x.page + 1}</span><button data-unsign="${x.id}">Remove</button></div>
    </div>`).join("") + edited.map(x => `
    <div class="edit-item" data-id="${esc(x.id)}">
      <div class="old">${esc(x.text)}</div><div class="new">${esc(x.edited) || '<i class="muted">(removed)</i>'}</div>
      ${x.warning ? `<div class="note warn" style="margin-top:6px">${esc(x.warning)}</div>` : ""}
      <div class="row"><span class="muted">Page ${x.page + 1}</span><button data-revert="${esc(x.id)}">Revert</button></div>
    </div>`).join("") : '<span class="muted">No edits yet.</span>';
  $("#edits").querySelectorAll(".edit-item").forEach(el => el.onclick = ev => {
    const rid = ev.target.dataset.revert;
    if (ev.target.dataset.unsign) { ev.stopPropagation(); return doSign(ev.target.dataset.unsign, { remove: true }); }
    if (el.dataset.sig) { document.querySelector(`.sig[data-id="${el.dataset.sig}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      return closeEditor(true).then(() => selectSign(el.dataset.sig)); }
    if (rid) { ev.stopPropagation(); return doEdit(() => state.ed.revert(rid), rid); }
    document.querySelector(`.span[data-id="${CSS.escape(el.dataset.id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    startEdit(el.dataset.id);
  });
}

function applyFind() {
  const q = $("#find").value.trim().toLowerCase(); let first = null;
  document.querySelectorAll(".span").forEach(e => {
    const s = state.spans[e.dataset.id]; const hit = q && (s.edited ?? s.text).toLowerCase().includes(q);
    e.classList.toggle("match", !!hit); if (hit && !first) first = e;
  });
  return first;
}

// ------------------------------------------------------------ wiring
$("#find").addEventListener("keydown", e => { if (e.key === "Enter") applyFind()?.scrollIntoView({ block: "center", behavior: "smooth" }); });
$("#find").addEventListener("input", applyFind);
$("#openBtn").onclick = () => $("#file").click();
$("#file").onchange = e => { openFile(e.target.files[0]); e.target.value = ""; };
// The left navigation: Edit PDF (shown first) and the tools, each on a page of its own.
const nav = navigation({
  tools: {
    images: (el, files) => imagesToPdf(files, picHost, { into: el }),
    compress: (el, files) => compressPdf(files.find(isPdf) || null, zipHost, { into: el }),
    resize: (el, files) => resizeImage(files[0] || null, { into: el }),
    unlock: (el, files) => unlockPdf(files.find(isPdf) || null, keyHost, { into: el }),
  },
  leave: name => { if (name === "edit") { closeEditor(true); placing(null); if (state.selSig) selectSign(null); } },      // nothing half-done is left behind on the Edit page
});
// a file dropped beside the pages must not make the browser leave the editor
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", e => { e.preventDefault(); $("#drop").classList.remove("over");
  if (nav.current() !== "edit" || !e.target.closest?.("#app")) return;      // anywhere on the Edit page, the bar on the left included
  const pics = [...e.dataTransfer.files].filter(isPicture); if (pics.length) openImages(pics); else openFile(e.dataTransfer.files[0]); });
$("#showBoxes").onchange = e => $("#pages").classList.toggle("show", e.target.checked);
$("#zoom").onchange = async e => { await closeEditor(true); state.zoom = +e.target.value; buildPages(); loadAll(); };
$("#undoBtn").onclick = () => doEdit(() => state.ed.undo(), null);
$("#dlBtn").onclick = async () => {
  await closeEditor(true); busy(true); await nextFrame();
  try {
    const blob = new Blob([state.ed.save()], { type: "application/pdf" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = state.name.replace(/\.pdf$/i, "") + "_edited.pdf"; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) { toast("Save failed: " + e.message); }
  busy(false);
};
document.addEventListener("keydown", e => {
  if (nav.current() !== "edit") return;      // the keys of the Edit page do nothing while a tool is shown
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
  if (e.key === "Escape" && state.placing) placing(null);
  else if (e.key === "Escape" && state.selSig && !typing) selectSign(null);
  else if ((e.key === "Delete" || e.key === "Backspace") && state.selSig && !typing && !document.querySelector(".sgn-back")) {
    e.preventDefault(); doSign(state.selSig, { remove: true }); }
  if ((e.metaKey || e.ctrlKey) && e.key === "z" && !state.editor && !$("#undoBtn").disabled
      && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) { e.preventDefault(); doEdit(() => state.ed.undo(), null); }
});
window.addEventListener("beforeunload", e => { if (state.ed && (state.ed.edits.size || state.ed.sigs.size)) { e.preventDefault(); e.returnValue = ""; } });
const v = $("#viewer");
v.addEventListener("dragover", e => { e.preventDefault(); $("#drop").classList.add("over"); });
v.addEventListener("dragleave", () => $("#drop").classList.remove("over"));
v.addEventListener("drop", () => $("#drop").classList.remove("over"));      // the file itself is taken by the window, above
v.addEventListener("click", e => { if (e.target === v || e.target.id === "pages" || e.target.closest(".page")) { closeEditor(true); if (state.selSig) selectSign(null); } });

// Footer source link: user.github.io/repo -> github.com/user/repo (AGPL source offer)
(() => {
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname), a = $("#srcLink");
  if (m) a.href = `https://github.com/${m[1]}/${location.pathname.split("/").filter(Boolean)[0] || m[1] + ".github.io"}`;
  else a.style.display = "none";
})();
