// Compress PDF: choose a PDF, see how large it will be at each quality, make it fit a size, save it.
// The desktop and the web editor use this same file (keep the two copies identical). The PDF is worked on by
// the editor itself (`host`, below); nothing leaves this computer.
//
// host = {
//   wait                          (optional) what to say while the PDF is being read for the first time
//   load(file)                    -> { name, size, pages, pictures, can, signed, notes: [text], levels: [name, ...] (best first) }
//   size(level)                   -> { size: bytes of the PDF at this level, stored: pictures stored smaller, same: nothing gained }
//   progress()                    (optional) -> { done, total } pictures worked on, while size() is running
//   preview(level, page)          -> address of a picture of that page as it will look
//   save(level, name)             download the PDF
//   open(level, name)             open the PDF in the editor
//   drop()                        forget the PDF
// }   (every one of them may return a promise)
import { dialogStyle, megabytes } from "./images.js";

export const isPdf = f => !!f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
const START = 2;      // the level the slider stands on first: a clear gain that is hard to see

const CSS = `
.i2p .doc { display:flex; gap:10px; align-items:center; flex-wrap:wrap; } .i2p .doc b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.i2p .notes div { margin-top:8px; padding:8px 10px; border-radius:8px; background:#fffbeb; color:#92400e; }
.i2p .pager { display:flex; gap:8px; align-items:center; justify-content:center; margin-top:6px; color:#6b7280; } .i2p .pager button { padding:1px 9px; }
.i2p .view.tall { height:300px; } .i2p-page .view.tall { height:380px; } @media (max-width:440px) { .i2p .view.tall, .i2p-page .view.tall { height:230px; } }
`;
let styled = false;

// opts.into: an element to stand in, as a page of its own; without it, a dialog over the page.
// The promise returned has add(files), to hand it another PDF.
export function compressPdf(file, host, opts = {}) {
  dialogStyle();
  if (!styled) { const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); styled = true; }
  let add;
  const made = new Promise(done => {
    const back = document.createElement("div"); back.className = opts.into ? "i2p-page" : "i2p-back";
    back.innerHTML = `<div class="i2p" role="dialog" aria-label="Compress PDF">
      <h3>Compress PDF</h3>
      <div class="doc"><button class="more">Choose a PDF</button><input class="pick" type="file" accept="application/pdf,.pdf" hidden>
        <b class="fname"></b><span class="facts muted">Choose a PDF, or drop one here.</span></div>
      <div class="notes"></div>
      <div class="view tall" title="Click to look closely"><img alt="The page as it will look in the compressed PDF"></div>
      <div class="pager"><button class="prev" aria-label="Previous page">‹</button><span class="pno"></span><button class="next" aria-label="Next page">›</button></div>
      <div class="row"><label for="zip-level">Quality</label><input id="zip-level" class="level" type="range" min="0" max="0" step="1" value="0"><b class="lname"></b></div>
      <div class="ends"><span>Best quality</span><span>Smallest file</span></div>
      <div class="size"><b class="now">Choose a PDF to see the size.</b><div class="was muted"></div><div class="hint warn"></div></div>
      <div class="row"><label>Keep the PDF under <input class="max" type="number" min="0.01" step="0.1" placeholder="e.g. 2"> MB</label>
        <button class="fit" disabled>Make it fit</button><span class="note muted"></span></div>
      <div class="row"><label>File name <input class="name" type="text" value="compressed.pdf"></label><span class="sp"></span>
        <button class="cancel">Cancel</button><button class="open" disabled>Open in the editor</button><button class="primary save" disabled>Download PDF</button></div></div>`;
    (opts.into || document.body).appendChild(back);
    const $ = s => back.querySelector(s), esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const inline = !!opts.into;      // on a page of its own (left navigation) instead of over the page
    if (inline) { back.firstElementChild.setAttribute("role", "region"); $(".cancel").textContent = "Clear"; }
    let info = null, levels = [], page = 0, seq = 0, gen = 0, timer = null, tick = null, busy = 0, fitting = false, reading = false, named = false, closed = false, acting = false, shown = null;
    const free = u => { if (u && u.startsWith("blob:")) URL.revokeObjectURL(u); };
    const level = () => +$(".level").value;
    const name = () => ($(".name").value.trim() || "compressed").replace(/\.pdf$/i, "") + ".pdf";
    const forget = () => Promise.resolve().then(() => host.drop()).catch(() => {});
    const finish = async v => {
      if (closed) return; closed = true;
      document.removeEventListener("keydown", key, true); back.remove(); clearTimeout(timer); clearInterval(tick); free(shown);
      forget();      // not waited for: a cleared page is ready again at once
      done(v);
    };
    const cancel = () => { if (!acting) finish(null); };      // not while the PDF is being saved or opened
    const key = e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
    if (!inline) { document.addEventListener("keydown", key, true); back.addEventListener("pointerdown", e => { if (e.target === back) cancel(); }); }
    $(".cancel").onclick = cancel;

    function state() {
      const idle = !!info && !reading && !acting && !fitting;      // nothing changes while "make it fit" is trying
      for (const b of [".save", ".open", ".fit"]) $(b).disabled = !idle || busy > 0;
      $(".more").disabled = reading || acting || fitting; $(".level").disabled = !idle; $(".cancel").disabled = acting;
      $(".more").textContent = info ? "Choose another PDF" : "Choose a PDF";
      $(".pager").style.visibility = info && info.pages > 1 ? "visible" : "hidden";
      if (info) { $(".pno").textContent = `Page ${page + 1} of ${info.pages}`; $(".prev").disabled = page <= 0; $(".next").disabled = page >= info.pages - 1; }
    }

    // The size is the size of the PDF as it will be saved: the editor makes it and counts.
    function refresh(wait = 250) {
      clearTimeout(timer); clearInterval(tick); const mine = ++seq;
      $(".lname").textContent = levels[level()] || "";
      $(".hint").textContent = "";
      if (!info) return;
      $(".now").textContent = "Working out the size…";
      timer = setTimeout(async () => {
        busy++; state();
        if (host.progress) tick = setInterval(async () => {
          try { const p = await host.progress(); if (mine === seq && !closed && p && p.total > 1 && p.done < p.total) $(".now").textContent = `Working on the pictures: ${p.done + 1} of ${p.total}…`; } catch (e) {}
        }, 400);
        try {
          const r = await host.size(level()); if (mine !== seq || closed) return;
          const less = Math.min(99, Math.round(100 * (1 - r.size / info.size)));
          $(".now").textContent = "Compressed PDF: " + megabytes(r.size);
          $(".was").textContent = `The PDF as it is: ${megabytes(info.size)}` + (r.same ? " · nothing is gained at this setting, so the PDF stays as it is"
            : (less >= 1 ? ` · ${less}% smaller` : "") + (r.stored ? ` · ${r.stored} of ${info.pictures} ${info.pictures === 1 ? "picture" : "pictures"} stored smaller` : level() ? " · the pictures are as they were" : ""));
          $(".hint").textContent = r.stored && level() >= levels.length - 2 ? "Small print on scanned pages may be hard to read at this setting. Click the page above to look closely." : "";
          const u = await host.preview(level(), page); if (mine !== seq || closed) return free(u);
          free(shown); shown = u; $(".view img").src = u;
        } catch (e) { if (mine === seq && !closed) $(".now").textContent = "The size could not be worked out: " + e.message; }
        finally { if (mine === seq) clearInterval(tick); busy--; if (!closed) state(); }
      }, wait);
    }

    async function load(f) {
      if (!f || reading || acting || fitting) return;
      if (!isPdf(f)) { $(".note").textContent = `${f.name || "That file"} is not a PDF.`; return; }
      const mine = ++gen; ++seq; clearTimeout(timer); clearInterval(tick);
      reading = true; info = null; state();
      $(".fname").textContent = f.name || "document.pdf"; $(".facts").textContent = host.wait || "Reading the PDF…";
      $(".notes").innerHTML = ""; $(".note").textContent = ""; $(".now").textContent = "Reading the PDF…"; $(".was").textContent = ""; $(".view img").removeAttribute("src");
      try {
        const r = await host.load(f);
        if (closed || mine !== gen) return;
        info = r; levels = r.levels; page = 0;
        $(".level").max = levels.length - 1; $(".level").value = r.can ? Math.min(START, levels.length - 1) : 0;
        $(".fname").textContent = r.name;
        $(".facts").textContent = `${r.pages} ${r.pages === 1 ? "page" : "pages"} · ${megabytes(r.size)}`;
        $(".notes").innerHTML = (r.notes || []).map(n => `<div>${esc(n)}</div>`).join("");
        if (!named) $(".name").value = r.name.replace(/\.pdf$/i, "") + "_compressed.pdf";
      } catch (e) {
        if (closed || mine !== gen) return;
        $(".facts").textContent = ""; $(".fname").textContent = ""; $(".now").textContent = "Choose a PDF to see the size.";
        $(".note").textContent = `${f.name || "That file"} could not be used: ${e.message}`;
      } finally { if (mine === gen) { reading = false; if (!closed) { state(); refresh(0); } } }
    }
    add = fs => load([...fs].find(isPdf) || fs[0]);
    $(".more").onclick = () => $(".pick").click();
    $(".pick").onchange = e => { const f = e.target.files[0]; e.target.value = ""; load(f); };
    back.addEventListener("dragover", e => e.preventDefault());
    back.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); load([...e.dataTransfer.files].find(isPdf) || e.dataTransfer.files[0]); });
    $(".level").oninput = () => { $(".note").textContent = ""; refresh(); };
    $(".prev").onclick = () => { if (page > 0) { page--; state(); refresh(0); } };
    $(".next").onclick = () => { if (info && page < info.pages - 1) { page++; state(); refresh(0); } };
    $(".name").oninput = () => { named = true; };
    $(".view").onclick = e => {
      const v = $(".view"), r = v.getBoundingClientRect(), img = $(".view img"), q = img.getBoundingClientRect();
      const fx = (e.clientX - q.left) / Math.max(q.width, 1), fy = (e.clientY - q.top) / Math.max(q.height, 1);
      if (v.classList.toggle("zoom")) { v.scrollLeft = fx * img.offsetWidth - r.width / 2; v.scrollTop = fy * img.offsetHeight - r.height / 2; }
    };
    $(".fit").onclick = async () => {
      const max = parseFloat($(".max").value) * 1e6, note = $(".note"), mine = gen;
      if (!(max > 0)) { note.textContent = "Type the largest size you can use, in MB."; return; }
      let lo = 0, hi = levels.length - 1;
      busy++; fitting = true; state(); note.textContent = "Trying the settings…";
      try {
        const least = (await host.size(hi)).size;      // a stronger level is never larger, so the middle can be searched
        if (least > max) { lo = hi; note.textContent = `Even the smallest setting gives ${megabytes(least)}, which is more than ${megabytes(max)}.`; }
        else {
          while (lo < hi) { const mid = (lo + hi) >> 1; if ((await host.size(mid)).size <= max) hi = mid; else lo = mid + 1; }
          note.textContent = `"${levels[lo]}" is the best quality that fits.`;
        }
        if (!closed && mine === gen) { $(".level").value = lo; refresh(0); }
      } catch (e) { note.textContent = "That did not work: " + e.message; }
      busy--; fitting = false; if (!closed) state();
    };
    const act = which => async () => {
      acting = true; state();
      try { const r = await host[which](level(), name()); if (which === "open") { if (r !== false) return finish("opened"); } else $(".note").textContent = "Saved as " + name() + "."; }      // open answers false when the user kept the PDF that is in the editor
      catch (e) { $(".note").textContent = "That did not work: " + e.message; }
      finally { acting = false; }
      state();
    };
    $(".save").onclick = act("save"); $(".open").onclick = act("open");

    state();
    if (file) load(file);
  });
  made.add = add; return made;
}
