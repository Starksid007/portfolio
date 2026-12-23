// Signatures: make one (draw it, type it, or upload a picture of it), keep it for next time, and place it on a page.
// The desktop and the web editor use this same file (keep the two copies identical). Nothing leaves this
// computer: a kept signature is stored in this browser only.

const KEY = "pdfeditor.signatures.v1", KEEP = 6, MAX = 1000;
const FONTS = [
  ['"Snell Roundhand", "Savoye LET", "Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive', "Flowing"],
  ['"Bradley Hand", "Noteworthy", "Segoe Print", "Comic Sans MS", cursive', "Plain"],
  ['"Apple Chancery", "Zapfino", "Lucida Calligraphy", "URW Chancery L", cursive', "Formal"],
];
const INKS = ["#111827", "#1e3a8a"];

const CSS = `
.placing .page { cursor:crosshair; } .placing .span, .placing .sig { pointer-events:none; }
.sig { position:absolute; z-index:3; cursor:move; touch-action:none; outline:1.5px dashed transparent; outline-offset:2px; }
.sig:hover { outline-color:#9ca3af; } .sig.sel { outline-color:#2563eb; }
.sig img { display:none; width:100%; height:100%; opacity:.6; pointer-events:none; user-select:none; }
.sig.drag img { display:block; } .sig.drag { outline-color:#2563eb; }
.sig i, .sig button { display:none; position:absolute; width:14px; height:14px; border-radius:50%; background:#fff; border:2px solid #2563eb; padding:0; }
.sig.sel i, .sig.sel button { display:block; }
.sig .sig-size { right:-9px; bottom:-9px; border-radius:3px; cursor:nwse-resize; }
.sig .sig-turn { left:50%; top:-26px; margin-left:-7px; cursor:grab; }
.sig .sig-del { right:-9px; top:-9px; width:18px; height:18px; border-color:#b45309; color:#b45309; font:700 12px/12px sans-serif; cursor:pointer; }
.sgn-back { position:fixed; inset:0; z-index:50; background:rgba(17,24,39,.45); display:flex; align-items:center; justify-content:center; }
.sgn { background:#fff; color:#1d2330; border-radius:10px; width:min(600px, 94vw); max-height:92vh; overflow:auto; padding:18px 20px;
       box-shadow:0 10px 40px rgba(0,0,0,.3); font:14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.sgn h3 { margin:0 0 12px; font-size:16px; } .sgn .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:10px; }
.sgn button, .sgn select, .sgn input[type=text] { font:inherit; border:1px solid #dfe3e8; background:#fff; border-radius:6px; padding:5px 10px; color:inherit; }
.sgn button { cursor:pointer; } .sgn button.on { border-color:#2563eb; color:#2563eb; } .sgn button:disabled { opacity:.45; cursor:default; }
.sgn button.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
.sgn .pad { margin-top:10px; border:1px solid #dfe3e8; border-radius:8px; height:190px; position:relative; overflow:hidden;
            background:linear-gradient(#e5e7eb,#e5e7eb) no-repeat 8% 78% / 84% 1px, #fff; display:flex; align-items:center; justify-content:center; }
.sgn .pad canvas { max-width:100%; max-height:100%; } .sgn .pad canvas.draw { width:100%; height:100%; touch-action:none; cursor:crosshair; }
.sgn .hint { color:#6b7280; font-size:13px; margin-top:8px; } .sgn .sp { flex:1; }
.sgn .dot { width:22px; height:22px; border-radius:50%; padding:0; } .sgn .dot.on { outline:2px solid #2563eb; outline-offset:2px; }
.sgn .kept { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
.sgn .kept div { position:relative; border:1px solid #dfe3e8; border-radius:6px; width:120px; height:54px; cursor:pointer; display:flex; align-items:center; justify-content:center; }
.sgn .kept div:hover { border-color:#2563eb; } .sgn .kept img { max-width:104px; max-height:44px; }
.sgn .kept b { position:absolute; right:2px; top:0; color:#6b7280; font-weight:400; padding:0 4px; } .sgn .kept b:hover { color:#b45309; }
`;
let styled = false;
function style() {
  if (styled) return; styled = true;
  const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s);
}
const make = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

export function keptSignatures() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
function keep(list) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, KEEP))); } catch (e) {} }

// A picture of a signature -> a canvas that holds only its ink, see-through everywhere else, trimmed to the ink.
// A photo or scan of ink on paper has its paper removed (also under uneven light); null when no ink is found.
export function inkOnly(src) {
  const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
  const k = Math.min(1, MAX / Math.max(sw, sh)), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = make(w, h), g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(src, 0, 0, w, h);
  const im = g.getImageData(0, 0, w, h), d = im.data, n = w * h;
  let clear = 0; for (let i = 3; i < 4 * n; i += 4) if (d[i] < 250) clear++;
  if (clear < 0.02 * n) {
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) lum[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
    // the paper's brightness around every pixel: a bright level per tile, blended between tiles
    const T = Math.max(12, Math.round(Math.max(w, h) / 20)), gx = Math.ceil(w / T), gy = Math.ceil(h / T), paper = new Float32Array(gx * gy);
    for (let ty = 0; ty < gy; ty++) for (let tx = 0; tx < gx; tx++) {
      const hist = new Uint32Array(256); let cnt = 0;
      for (let y = ty * T; y < Math.min(h, ty * T + T); y++) for (let x = tx * T; x < Math.min(w, tx * T + T); x++) { hist[lum[y * w + x] | 0]++; cnt++; }
      let v = 255, acc = 0; for (; v > 0; v--) { acc += hist[v]; if (acc >= 0.2 * cnt) break; }
      paper[ty * gx + tx] = Math.max(v, 1);
    }
    const dark = new Float32Array(n), hist = new Uint32Array(1001);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(Math.max(y / T - 0.5, 0), gy - 1), y0 = Math.floor(fy), y1 = Math.min(y0 + 1, gy - 1), wy = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(Math.max(x / T - 0.5, 0), gx - 1), x0 = Math.floor(fx), x1 = Math.min(x0 + 1, gx - 1), wx = fx - x0;
        const p = (paper[y0 * gx + x0] * (1 - wx) + paper[y0 * gx + x1] * wx) * (1 - wy) + (paper[y1 * gx + x0] * (1 - wx) + paper[y1 * gx + x1] * wx) * wy;
        const v = Math.min(Math.max(1 - lum[y * w + x] / p, 0), 1); dark[y * w + x] = v; hist[Math.round(v * 1000)]++;
      }
    }
    let ref = 1000, acc = 0; for (; ref > 0; ref--) { acc += hist[ref]; if (acc >= 0.003 * n) break; }
    ref /= 1000;
    if (ref < 0.12) return null;
    let r = 0, gg = 0, b = 0, m = 0;
    for (let i = 0; i < n; i++) if (dark[i] > 0.75 * ref) { r += d[4 * i]; gg += d[4 * i + 1]; b += d[4 * i + 2]; m++; }
    r /= m; gg /= m; b /= m;
    for (let i = 0; i < n; i++) {
      const t = Math.min(Math.max((dark[i] / ref - 0.25) / 0.4, 0), 1);
      d[4 * i] = r; d[4 * i + 1] = gg; d[4 * i + 2] = b; d[4 * i + 3] = Math.round(255 * t * t * (3 - 2 * t));
    }
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[4 * (y * w + x) + 3] > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  g.putImageData(im, 0, 0);
  x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); x1 = Math.min(w - 1, x1 + 2); y1 = Math.min(h - 1, y1 + 2);
  const out = make(x1 - x0 + 1, y1 - y0 + 1);
  out.getContext("2d").drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

// The dialog. Resolves to {url: PNG data URL (see-through around the ink), w, h} or null when cancelled.
export function chooseSignature() {
  style();
  return new Promise(done => {
    const back = document.createElement("div"); back.className = "sgn-back";
    back.innerHTML = `<div class="sgn" role="dialog" aria-label="Add a signature">
      <h3>Add a signature</h3>
      <div class="kept"></div>
      <div class="row" style="margin-top:0">
        <button data-tab="draw">Draw</button><button data-tab="type">Type</button><button data-tab="upload">Upload a picture</button>
        <span class="sp"></span>
        ${INKS.map(c => `<button class="dot" data-ink="${c}" style="background:${c}" title="Ink colour"></button>`).join("")}
      </div>
      <div class="pad"></div>
      <div class="row tools"></div>
      <div class="hint"></div>
      <div class="row">
        <label><input type="checkbox" class="keepit" checked> Keep it in this browser for next time</label>
        <span class="sp"></span><button class="cancel">Cancel</button><button class="primary use" disabled>Use signature</button>
      </div></div>`;
    document.body.appendChild(back);
    const $ = s => back.querySelector(s), pad = $(".pad"), tools = $(".tools"), hint = $(".hint"), use = $(".use");
    let ink = INKS[0], tab = "draw", result = null, redo = () => {};
    const finish = v => { document.removeEventListener("keydown", key, true); back.remove(); done(v); };
    const key = e => { if (e.key === "Escape") { e.stopPropagation(); finish(null); } };
    document.addEventListener("keydown", key, true);
    back.addEventListener("pointerdown", e => { if (e.target === back) finish(null); });
    $(".cancel").onclick = () => finish(null);
    const set = c => { result = c; use.disabled = !c; };
    const pack = c => ({ url: c.toDataURL("image/png"), w: c.width, h: c.height });
    use.onclick = () => {
      const c = inkOnly(result); if (!c) return;
      const pic = pack(c);
      if ($(".keepit").checked) keep([pic, ...keptSignatures().filter(p => p.url !== pic.url)]);
      finish(pic);
    };
    const kept = () => {
      const list = keptSignatures(), box = $(".kept");
      box.style.display = list.length ? "" : "none";
      box.innerHTML = list.map((p, i) => `<div data-i="${i}" title="Use this signature"><img src="${p.url}" alt="Kept signature ${i + 1}"><b data-x="${i}" title="Forget this signature">×</b></div>`).join("");
      box.onclick = e => {
        const x = e.target.dataset.x, i = e.target.closest("div[data-i]")?.dataset.i;
        if (x != null) { const l = keptSignatures(); l.splice(+x, 1); keep(l); kept(); }
        else if (i != null) finish(keptSignatures()[+i]);
      };
    };
    const tabs = {
      draw() {
        const c = make(1040, 380); c.className = "draw"; pad.appendChild(c);
        const g = c.getContext("2d"); let strokes = [], cur = null;
        const paint = () => {
          g.clearRect(0, 0, c.width, c.height); g.strokeStyle = g.fillStyle = ink; g.lineWidth = 5; g.lineCap = g.lineJoin = "round";
          for (const s of strokes) {
            if (s.length === 1) { g.beginPath(); g.arc(s[0][0], s[0][1], 2.5, 0, 7); g.fill(); continue; }
            g.beginPath(); g.moveTo(s[0][0], s[0][1]);
            for (let i = 1; i < s.length - 1; i++) g.quadraticCurveTo(s[i][0], s[i][1], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
            g.lineTo(s[s.length - 1][0], s[s.length - 1][1]); g.stroke();
          }
          set(strokes.length ? c : null);
        };
        const at = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
        c.onpointerdown = e => { e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch (x) {} cur = [at(e)]; strokes.push(cur); paint(); };
        c.onpointermove = e => { if (cur) { cur.push(at(e)); paint(); } };
        c.onpointerup = c.onpointercancel = () => { cur = null; };
        tools.innerHTML = `<button class="clear">Clear</button>`; tools.querySelector(".clear").onclick = () => { strokes = []; paint(); };
        hint.textContent = "Sign with the mouse, trackpad or finger."; redo = paint;
      },
      type() {
        const c = make(1040, 380); pad.appendChild(c);
        tools.innerHTML = `<input type="text" class="name" placeholder="Your name" style="flex:1; min-width:180px" maxlength="60">
          <select class="face">${FONTS.map((f, i) => `<option value="${i}">${f[1]}</option>`).join("")}</select>`;
        const name = tools.querySelector(".name"), face = tools.querySelector(".face");
        const paint = () => {
          const g = c.getContext("2d"); g.clearRect(0, 0, c.width, c.height);
          const t = name.value.trim(); if (!t) return set(null);
          let size = 150; g.font = `${size}px ${FONTS[+face.value][0]}`;
          size = Math.min(size, size * (c.width - 80) / g.measureText(t).width); g.font = `${size}px ${FONTS[+face.value][0]}`;
          g.fillStyle = ink; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t, c.width / 2, c.height / 2);
          set(c);
        };
        name.oninput = face.onchange = paint; name.focus();
        hint.textContent = "Your name is drawn in a handwriting-style font from this computer."; redo = paint;
      },
      upload() {
        tools.innerHTML = `<input type="file" class="pic" accept="image/*">`;
        const show = c => { pad.innerHTML = ""; if (c) pad.appendChild(c); set(c); };
        tools.querySelector(".pic").onchange = e => {
          const f = e.target.files[0]; if (!f) return;
          const img = new Image(), u = URL.createObjectURL(f);
          img.onload = () => { URL.revokeObjectURL(u); const c = inkOnly(img); show(c);
            hint.textContent = c ? "Only the ink is kept: the paper around it is removed." : "No signature was found in this picture. Use a photo of dark ink on plain light paper."; };
          img.onerror = () => { URL.revokeObjectURL(u); show(null); hint.textContent = "This file could not be read as a picture."; };
          img.src = u;
        };
        hint.textContent = "A photo or scan of your signature on plain paper, or a PNG with a see-through background."; redo = () => {};
      },
    };
    const open = t => {
      tab = t; pad.innerHTML = ""; tools.innerHTML = ""; set(null);
      back.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
      back.querySelectorAll("[data-ink]").forEach(b => { b.style.visibility = t === "upload" ? "hidden" : ""; });
      tabs[t]();
    };
    back.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => open(b.dataset.tab));
    back.querySelectorAll("[data-ink]").forEach(b => b.onclick = () => { ink = b.dataset.ink;
      back.querySelectorAll("[data-ink]").forEach(x => x.classList.toggle("on", x === b)); redo(); });
    back.querySelector("[data-ink]").classList.add("on");
    kept(); open("draw");
  });
}

// Show a placed signature on its page so it can be moved, resized, turned and removed.
// s: {id, cx, cy, w, h, angle} in page points; url: its picture (shown only while it is being dragged, the page
// itself shows the result). on: {select(id), change({cx, cy, w, angle}), remove()}
export function mountSignature(pageEl, s, zoom, url, on) {
  style();
  const el = document.createElement("div"); el.className = "sig"; el.dataset.id = s.id;
  el.innerHTML = `<img alt="" src="${url}"><i class="sig-turn" title="Turn"></i><i class="sig-size" title="Resize"></i><button class="sig-del" title="Remove signature" aria-label="Remove signature">×</button>`;
  const cur = { cx: s.cx, cy: s.cy, w: s.w, angle: s.angle }, ratio = s.h / s.w;
  const lay = () => Object.assign(el.style, { left: (cur.cx - cur.w / 2) * zoom + "px", top: (cur.cy - cur.w * ratio / 2) * zoom + "px",
    width: cur.w * zoom + "px", height: cur.w * ratio * zoom + "px", transform: `rotate(${cur.angle}deg)` });
  lay();
  let drag = null;
  const begin = kind => e => {
    if (e.button) return;
    e.preventDefault(); e.stopPropagation(); try { el.setPointerCapture(e.pointerId); } catch (x) {} on.select(s.id);
    const r = pageEl.getBoundingClientRect(), c = [r.left + cur.cx * zoom, r.top + cur.cy * zoom];
    drag = { kind, c, p: [e.clientX, e.clientY], s: { ...cur }, moved: false };
  };
  el.onpointerdown = begin("move");
  el.querySelector(".sig-size").onpointerdown = begin("size");
  el.querySelector(".sig-turn").onpointerdown = begin("turn");
  el.querySelector(".sig-del").onpointerdown = e => e.stopPropagation();
  el.querySelector(".sig-del").onclick = e => { e.stopPropagation(); on.remove(); };
  el.onclick = e => e.stopPropagation();
  el.onpointermove = e => {
    if (!drag) return;
    const { kind, c, p, s: s0 } = drag, dx = e.clientX - p[0], dy = e.clientY - p[1];
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true; el.classList.add("drag");
    if (kind === "move") { cur.cx = s0.cx + dx / zoom; cur.cy = s0.cy + dy / zoom; }
    else if (kind === "size") cur.w = Math.max(12, s0.w * Math.hypot(e.clientX - c[0], e.clientY - c[1]) / Math.max(Math.hypot(p[0] - c[0], p[1] - c[1]), 1));
    else { const a = (Math.atan2(e.clientY - c[1], e.clientX - c[0]) - Math.atan2(p[1] - c[1], p[0] - c[0])) * 180 / Math.PI;
      cur.angle = ((s0.angle + a + 540) % 360) - 180; if (Math.abs(cur.angle) < 2) cur.angle = 0; }
    lay();
  };
  el.onpointerup = el.onpointercancel = () => {
    const d = drag; drag = null; el.classList.remove("drag");
    if (d && d.moved) on.change({ cx: cur.cx, cy: cur.cy, w: cur.w, angle: cur.angle });
  };
  pageEl.appendChild(el);
  return el;
}
