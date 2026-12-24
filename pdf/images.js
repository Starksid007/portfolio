// Images to PDF: choose pictures, see how large the PDF will be, make it smaller if it has to be, save it.
// The desktop and the web editor use this same file (keep the two copies identical). The pictures are worked
// on by the editor itself (`host`, below); nothing leaves this computer.
//
// host = {
//   options()                       -> { levels: [name, ...] (best quality first), pages: [[key, label], ...] }
//   add(blob, name)                 -> { id, name, w, h, size }; throws when it is not a picture it can read
//   thumb(id)                       -> address of a small picture for the list
//   preview(id, level)              -> address of the picture as it will be in the PDF
//   size(ids, level, page)          -> bytes of the PDF
//   save(ids, level, page, name)    download the PDF
//   open(ids, level, page, name)    open the PDF in the editor
//   drop(ids or null)               forget some pictures, or all of them
// }   (every one of them may return a promise)

const NAMES = /\.(jpe?g|png|gif|bmp|tiff?|webp|heic|heif|avif)$/i;
const BROWSER_ONLY = /(\.|\/)(webp|heic|heif|avif)$/i;     // read by the browser when the editor itself cannot
export const ACCEPT = "image/*,.heic,.heif,.avif,.tif,.tiff";
export const isPicture = f => !!f && (/^image\//.test(f.type || "") || NAMES.test(f.name || ""));
export function megabytes(n) {
  const m = n / 1e6;
  return (m >= 0.0995 ? m.toFixed(2) : m.toFixed(3)) + " MB" + (n < 1e6 ? ` (${Math.max(1, Math.round(n / 1e3))} KB)` : "");
}

const CSS = `
.i2p-back { position:fixed; inset:0; z-index:50; background:rgba(17,24,39,.45); display:flex; align-items:center; justify-content:center; }
.i2p { background:#fff; color:#1d2330; border-radius:10px; width:min(680px, 96vw); max-height:94vh; overflow:auto; padding:18px 20px;
       box-shadow:0 10px 40px rgba(0,0,0,.3); font:14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.i2p h3 { margin:0 0 10px; font-size:16px; } .i2p .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:12px; }
.i2p button, .i2p select, .i2p input[type=text], .i2p input[type=number] { font:inherit; border:1px solid #dfe3e8; background:#fff; border-radius:6px; padding:5px 10px; color:inherit; }
.i2p button { cursor:pointer; } .i2p button:disabled { opacity:.45; cursor:default; }
.i2p button.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
.i2p .sp { flex:1; } .i2p .muted { color:#6b7280; } .i2p .warn { color:#b45309; }
.i2p .note { padding:0; margin:0; background:none; font-size:inherit; } .i2p .note:empty { display:none; }      /* not the page's own .note */
.i2p .list { border:1px solid #dfe3e8; border-radius:8px; max-height:190px; overflow:auto; }
.i2p .item { display:flex; align-items:center; gap:10px; padding:6px 8px; border-bottom:1px solid #eef0f3; cursor:pointer; }
.i2p .item:last-child { border-bottom:0; } .i2p .item.on { background:#eff6ff; }
.i2p .item img { width:44px; height:44px; object-fit:contain; background:#f3f4f6; border-radius:4px; flex:none; }
.i2p .item .what { flex:1; min-width:0; } .i2p .item .what div { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.i2p .item button { padding:2px 8px; }
.i2p .empty { padding:22px; text-align:center; color:#6b7280; }
.i2p .view { margin-top:12px; height:240px; border:1px solid #dfe3e8; border-radius:8px; background:#f3f4f6; overflow:hidden; display:flex;
             align-items:center; justify-content:center; cursor:zoom-in; }
.i2p .view img { max-width:100%; max-height:100%; display:block; }
.i2p .view.zoom { overflow:auto; display:block; cursor:zoom-out; } .i2p .view.zoom img { max-width:none; max-height:none; width:300%; }
.i2p input[type=range] { flex:1; min-width:160px; } .i2p .ends { display:flex; justify-content:space-between; font-size:12px; color:#6b7280; }
.i2p .size { margin-top:12px; padding:10px 12px; border-radius:8px; background:#f3f4f6; }
.i2p .size b { font-size:18px; } .i2p input[type=number] { width:84px; } .i2p input[type=text] { width:200px; }
.i2p select, .i2p input[type=text] { max-width:100%; }
.i2p-page { display:flex; justify-content:center; align-items:flex-start; min-height:100%; padding:24px; }
.i2p-page .i2p { width:min(760px, 100%); max-height:none; overflow:visible; box-shadow:0 1px 4px rgba(0,0,0,.14); } .i2p-page .view { height:300px; }
@media (max-width:900px) { .i2p-page { padding:12px; } }
@media (max-width:440px) { .i2p { padding:14px 12px; } .i2p .item { gap:6px; padding:6px; } .i2p .item button { padding:2px 6px; } .i2p .view { height:200px; } }
`;
let styled = false;
// The look of this dialog, for the other dialogs of the same family (compress.js, resize.js) as well.
export function dialogStyle() {
  if (!styled) { const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); styled = true; }
}

// opts.into: an element to stand in, as a page of its own; without it, a dialog over the page.
// The promise returned has add(files), to hand it more pictures.
export function imagesToPdf(files, host, opts = {}) {
  dialogStyle();
  let add;
  const made = new Promise(done => {
    const back = document.createElement("div"); back.className = opts.into ? "i2p-page" : "i2p-back";
    back.innerHTML = `<div class="i2p" role="dialog" aria-label="Images to PDF">
      <h3>Images to PDF</h3>
      <div class="list"></div>
      <div class="row"><button class="more">Add images</button><input class="pick" type="file" accept="${ACCEPT}" multiple hidden>
        <span class="muted">One image per page, in this order.</span><span class="sp"></span>
        <label>Page size <select class="page"></select></label></div>
      <div class="view" title="Click to look closely"><img alt="The selected image as it will be in the PDF"></div>
      <div class="row"><label for="i2p-level">Quality</label><input id="i2p-level" class="level" type="range" min="0" max="0" step="1" value="0"><b class="lname"></b></div>
      <div class="ends"><span>Best quality</span><span>Smallest file</span></div>
      <div class="size"><b class="now">Add an image to see the size.</b><div class="was muted"></div><div class="hint warn"></div></div>
      <div class="row"><label>Keep the PDF under <input class="max" type="number" min="0.01" step="0.1" placeholder="e.g. 2"> MB</label>
        <button class="fit" disabled>Make it fit</button><span class="note muted"></span></div>
      <div class="row"><label>File name <input class="name" type="text" value="images.pdf"></label><span class="sp"></span>
        <button class="cancel">Cancel</button><button class="open" disabled>Open in the editor</button><button class="primary save" disabled>Download PDF</button></div></div>`;
    (opts.into || document.body).appendChild(back);
    const $ = s => back.querySelector(s), esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const inline = !!opts.into;      // on a page of its own (left navigation) instead of over the page
    if (inline) { back.firstElementChild.setAttribute("role", "region"); $(".cancel").textContent = "Clear"; }
    const items = []; let levels = ["Original quality"], sel = null, seq = 0, timer = null, working = 0, named = false, closed = false, shown = null, acting = false;
    const free = u => { if (u && u.startsWith("blob:")) URL.revokeObjectURL(u); };
    const ids = () => items.map(x => x.id), level = () => +$(".level").value, page = () => $(".page").value;
    const name = () => ($(".name").value.trim() || "images").replace(/\.pdf$/i, "") + ".pdf";
    const finish = async v => {
      if (closed) return; closed = true;
      document.removeEventListener("keydown", key, true); back.remove(); clearTimeout(timer);
      items.forEach(x => free(x.thumb)); free(shown);
      const mine = ids(); Promise.resolve().then(() => host.drop(mine)).catch(() => {});      // these pictures only, and not waited for: a cleared page is ready again at once
      done(v);
    };
    const cancel = () => { if (!acting) finish(null); };      // not while the PDF is being saved or opened
    const key = e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
    if (!inline) { document.addEventListener("keydown", key, true); back.addEventListener("pointerdown", e => { if (e.target === back) cancel(); }); }
    $(".cancel").onclick = cancel;
    const forget = id => Promise.resolve().then(() => host.drop([id])).catch(() => {});

    function list() {
      const box = $(".list");
      box.innerHTML = items.length ? items.map((x, i) => `<div class="item${x.id === sel ? " on" : ""}" data-id="${x.id}">
        <img src="${x.thumb || ""}" alt=""><div class="what"><div>${i + 1}. ${esc(x.name)}</div><div class="muted">${x.w} × ${x.h} pixels · ${megabytes(x.size)}</div></div>
        <button data-up="${i}" ${i ? "" : "disabled"} title="Move up" aria-label="Move ${esc(x.name)} up">↑</button>
        <button data-down="${i}" ${i < items.length - 1 ? "" : "disabled"} title="Move down" aria-label="Move ${esc(x.name)} down">↓</button>
        <button data-out="${i}" title="Remove" aria-label="Remove ${esc(x.name)}">×</button></div>`).join("")
        : `<div class="empty">${working ? "Reading the images…" : "No images yet. Add JPG, PNG or other images, or drop them here."}</div>`;
      for (const b of [".save", ".open", ".fit"]) $(b).disabled = !items.length || working > 0;
      if (!named && items.length) $(".name").value = items[0].name.replace(/\.[^.]+$/, "") + ".pdf";
    }
    $(".list").onclick = e => {
      const b = e.target.closest("button"), row = e.target.closest(".item"); if (!row) return;
      if (b) {
        const i = +(b.dataset.up ?? b.dataset.down ?? b.dataset.out);
        if (b.dataset.out != null) { const [x] = items.splice(i, 1); free(x.thumb); forget(x.id); if (sel === x.id) sel = items[Math.min(i, items.length - 1)]?.id ?? null; }
        else { const j = b.dataset.up != null ? i - 1 : i + 1; [items[i], items[j]] = [items[j], items[i]]; }
      } else sel = row.dataset.id;
      list(); refresh(0);
    };

    // The size is the size of the PDF as it will be saved: the editor makes it and counts.
    function refresh(wait = 250) {
      clearTimeout(timer); const mine = ++seq;
      $(".lname").textContent = levels[level()] || "";
      $(".hint").textContent = level() >= levels.length - 2 && levels.length > 2 ? "Small print may be hard to read at this setting. Click the picture above to look closely." : "";
      if (!items.length) { $(".now").textContent = "Add an image to see the size."; $(".was").textContent = ""; $(".view img").removeAttribute("src"); return; }
      $(".now").textContent = "Working out the size…";
      timer = setTimeout(async () => {
        try {
          const n = await host.size(ids(), level(), page()); if (mine !== seq || closed) return;
          const was = items.reduce((s, x) => s + x.size, 0), less = Math.min(99, Math.round(100 * (1 - n / was)));
          $(".now").textContent = "PDF size: " + megabytes(n);
          $(".was").textContent = `The ${items.length === 1 ? "image as it is" : items.length + " images as they are"}: ${megabytes(was)}` + (less >= 1 ? ` · the PDF is ${less}% smaller` : "");
          const u = await host.preview(sel ?? items[0].id, level()); if (mine !== seq || closed) return free(u);
          free(shown); shown = u; $(".view img").src = u;
        } catch (e) { if (mine === seq && !closed) $(".now").textContent = "The size could not be worked out: " + e.message; }
      }, wait);
    }

    async function read(f) {
      try { return await host.add(f, f.name); }
      catch (e) {                                   // a kind of picture the editor cannot read, but this browser may
        if (!BROWSER_ONLY.test(f.name || "") && !BROWSER_ONLY.test(f.type || "")) throw e;
        let pic; try { pic = await createImageBitmap(f); } catch (_) { throw e; }
        const c = document.createElement("canvas"); c.width = pic.width; c.height = pic.height;
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(pic, 0, 0); pic.close?.();
        const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.92)); if (!blob) throw e;
        return { ...await host.add(blob, f.name), size: f.size };
      }
    }
    async function addFiles(fs) {
      const bad = [];
      working++; list();
      for (const f of fs) {
        if (closed) return;
        try {
          const x = await read(f);
          if (closed) { forget(x.id); return; }               // read after the dialog was closed: not kept
          try { x.thumb = await host.thumb(x.id); } catch (e) { forget(x.id); throw e; }
          if (closed) { free(x.thumb); forget(x.id); return; }
          items.push(x); sel ??= x.id; list();
        }
        catch (e) { bad.push(e.message || f.name + " could not be read"); }
      }
      working--; list(); refresh(0);
      $(".note").textContent = bad.length ? "Left out: " + [...new Set(bad)].join("; ") : "";
    }
    add = fs => addFiles([...fs].filter(isPicture));
    $(".more").onclick = () => $(".pick").click();
    $(".pick").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
    back.addEventListener("dragover", e => e.preventDefault());
    back.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); const fs = [...e.dataTransfer.files], pics = fs.filter(isPicture);
      if (pics.length) addFiles(pics); else if (fs.length) $(".note").textContent = `${fs[0].name || "That file"} is not an image.`; });
    $(".level").oninput = () => { $(".note").textContent = ""; refresh(); };
    $(".page").onchange = () => refresh(0);
    $(".name").oninput = () => { named = true; };
    $(".view").onclick = e => {
      const v = $(".view"), r = v.getBoundingClientRect(), img = $(".view img"), q = img.getBoundingClientRect();
      const fx = (e.clientX - q.left) / Math.max(q.width, 1), fy = (e.clientY - q.top) / Math.max(q.height, 1);
      if (v.classList.toggle("zoom")) { v.scrollLeft = fx * img.offsetWidth - r.width / 2; v.scrollTop = fy * img.offsetHeight - r.height / 2; }
    };
    $(".fit").onclick = async () => {
      const max = parseFloat($(".max").value) * 1e6, note = $(".note");
      if (!(max > 0)) { note.textContent = "Type the largest size you can use, in MB."; return; }
      const all = ids(), pg = page(); let lo = 0, hi = levels.length - 1;
      for (const b of [".fit", ".save", ".open"]) $(b).disabled = true;
      note.textContent = "Trying the settings…";
      try {
        const least = await host.size(all, hi, pg);
        if (least > max) { lo = hi; note.textContent = `Even the smallest setting gives ${megabytes(least)}. Use fewer images to get under ${megabytes(max)}.`; }
        else {
          while (lo < hi) { const mid = (lo + hi) >> 1; if (await host.size(all, mid, pg) <= max) hi = mid; else lo = mid + 1; }
          note.textContent = `"${levels[lo]}" is the best quality that fits.`;
        }
        if (!closed) { $(".level").value = lo; refresh(0); }
      } catch (e) { note.textContent = "That did not work: " + e.message; }
      if (!closed) list();
    };
    const act = which => async () => {
      for (const b of [".save", ".open", ".fit"]) $(b).disabled = true;
      acting = true; $(".cancel").disabled = true;
      try { const r = await host[which](ids(), level(), page(), name()); if (which === "open") { if (r !== false) return finish("opened"); } else $(".note").textContent = "Saved as " + name() + "."; }      // open answers false when the user kept the PDF that is in the editor
      catch (e) { $(".note").textContent = "That did not work: " + e.message; }
      finally { acting = false; $(".cancel").disabled = false; }
      list();
    };
    $(".save").onclick = act("save"); $(".open").onclick = act("open");

    list();
    Promise.resolve(host.options()).then(o => {
      levels = o.levels; $(".level").max = levels.length - 1; $(".lname").textContent = levels[0];
      $(".page").innerHTML = o.pages.map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join("");
      addFiles([...files].filter(isPicture));
    }).catch(e => { $(".now").textContent = "Images cannot be turned into a PDF here: " + e.message; });
  });
  made.add = add; return made;
}
