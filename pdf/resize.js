// Resize image: crop a picture, give it smaller dimensions, store it lighter, see how large the file will be, save it.
// The desktop and the web editor use this same file (keep the two copies identical). Everything happens in this
// browser tab: the picture is never sent anywhere.
//
//   resizeImage(file, { decode })
//   decode (optional): async file -> Blob this browser can show, for kinds of picture it cannot open itself
import { dialogStyle } from "./images.js";

export const QUALITIES = [95, 90, 85, 80, 75, 70, 62, 55, 48, 40, 32, 25];      // JPEG quality, best first
const FLOOR = 7, MIDDLE = 5;      // "make it fit" goes down to quality 55 before it takes pixels away, and looks for the width at 70
const SHAPES = [["free", "Free"], ["image", "As the image"], ["1:1", "Square"], ["4:3", "4 : 3"], ["3:4", "3 : 4"], ["3:2", "3 : 2"], ["2:3", "2 : 3"],
  ["16:9", "16 : 9"], ["9:16", "9 : 16"], ["custom", "Other…"]];
export const canResize = f => !!f && (/^image\//.test(f.type || "") || /\.(jpe?g|png|gif|bmp|webp|heic|heif|avif)$/i.test(f.name || ""));
export const weight = n => n < 999500 ? Math.max(1, Math.round(n / 1e3)) + " KB" : (n / 1e6).toFixed(2) + " MB";
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// ---- the arithmetic of cropping (no page needed; checked by tests/test-resize.mjs)
// The largest rectangle of the shape `ratio` (width / height) inside rectangle c, on its middle.
export function shaped(c, ratio) {
  let w = c.w, h = w / ratio;
  if (h > c.h) { h = c.h; w = h * ratio; }
  w = clamp(Math.round(w), 1, c.w); h = clamp(Math.round(h), 1, c.h);
  return { x: c.x + Math.round((c.w - w) / 2), y: c.y + Math.round((c.h - h) / 2), w, h };
}
// Rectangle c moved by (dx, dy), kept inside a picture of W x H.
export function moved(c, dx, dy, W, H) {
  return { x: clamp(Math.round(c.x + dx), 0, W - c.w), y: clamp(Math.round(c.y + dy), 0, H - c.h), w: c.w, h: c.h };
}
// Rectangle c with one handle pulled by (dx, dy). The handle is (hx, hy): -1 left/top, 0 middle, 1 right/bottom.
// The opposite side stays where it is; with a `ratio` the shape is kept; the rectangle stays inside W x H and
// no side gets shorter than `least`.
export function pulled(c, hx, hy, dx, dy, W, H, ratio = null, least = 8) {
  let x0 = c.x, y0 = c.y, x1 = c.x + c.w, y1 = c.y + c.h;
  if (!ratio) {
    const lw = Math.min(least, W), lh = Math.min(least, H);
    if (hx < 0) x0 = clamp(x0 + dx, 0, x1 - lw); else if (hx > 0) x1 = clamp(x1 + dx, x0 + lw, W);
    if (hy < 0) y0 = clamp(y0 + dy, 0, y1 - lh); else if (hy > 0) y1 = clamp(y1 + dy, y0 + lh, H);
    x0 = Math.round(x0); y0 = Math.round(y0);
    return { x: x0, y: y0, w: Math.max(1, Math.round(x1) - x0), h: Math.max(1, Math.round(y1) - y0) };
  }
  const ax = hx < 0 ? x1 : hx > 0 ? x0 : (x0 + x1) / 2, ay = hy < 0 ? y1 : hy > 0 ? y0 : (y0 + y1) / 2;      // what stays where it is
  let w = hx && hy ? Math.max(c.w + hx * dx, (c.h + hy * dy) * ratio) : hx ? c.w + hx * dx : (c.h + hy * dy) * ratio;
  const roomW = hx < 0 ? ax : hx > 0 ? W - ax : 2 * Math.min(ax, W - ax), roomH = hy < 0 ? ay : hy > 0 ? H - ay : 2 * Math.min(ay, H - ay);
  const most = Math.min(roomW, roomH * ratio);
  w = clamp(w, Math.min(least * Math.max(1, ratio), most), most);
  const h = w / ratio, rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h));
  return { x: clamp(Math.round(hx < 0 ? ax - rw : hx > 0 ? ax : ax - rw / 2), 0, Math.max(0, W - rw)),      // from the whole-pixel size: the far side stays exactly
           y: clamp(Math.round(hy < 0 ? ay - rh : hy > 0 ? ay : ay - rh / 2), 0, Math.max(0, H - rh)), w: Math.min(rw, W), h: Math.min(rh, H) };
}
// The width and height that are saved: the crop, made smaller by `scale` (never larger), in the shape `ratio` if one is set.
export function saved(c, scale, ratio = null) {
  const w = Math.max(1, Math.round(c.w * Math.min(1, scale)));
  return [w, clamp(ratio ? Math.round(w / ratio) : Math.round(c.h * Math.min(1, scale)), 1, c.h)];
}
// The best version that weighs no more than `max` bytes. sizeAt(width, quality index) -> bytes (may be a promise).
// A lossy kind (JPEG) first lowers its quality, down to a floor, and only then gives up pixels; a kind that keeps
// every pixel (PNG) can only give up pixels. -> { ok, width, qi } or { ok: false, least: bytes of the smallest version }
export async function fitUnder(max, width, least, lossy, sizeAt) {
  const last = QUALITIES.length - 1, floor = lossy ? FLOOR : 0, middle = lossy ? MIDDLE : 0;
  const best = async (w, worst) => {      // the best quality that fits at this width, when `worst` is known to fit
    let lo = 0, hi = worst;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (await sizeAt(w, mid) <= max) hi = mid; else lo = mid + 1; }
    return lo;
  };
  if (await sizeAt(width, floor) <= max) return { ok: true, width, qi: await best(width, floor) };
  least = Math.min(least, width);
  if (await sizeAt(least, middle) > max) {
    const small = lossy ? await sizeAt(least, last) : await sizeAt(least, 0);
    return small <= max ? { ok: true, width: least, qi: await best(least, lossy ? last : 0) } : { ok: false, least: small };
  }
  let lo = least, hi = width;               // lo fits, hi does not
  while (hi - lo > Math.max(1, Math.floor(lo / 100))) { const mid = (lo + hi) >> 1; if (await sizeAt(mid, middle) <= max) lo = mid; else hi = mid; }
  return { ok: true, width: lo, qi: await best(lo, middle) };
}

const CSS = `
.rz .doc { display:flex; gap:10px; align-items:center; flex-wrap:wrap; } .rz .doc b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.rz .tab.on { border-color:#2563eb; color:#2563eb; } .rz input.r { width:56px; }
.rz .stage { margin-top:12px; border:1px solid #dfe3e8; border-radius:8px; background:#f3f4f6; display:flex; align-items:center; justify-content:center; padding:10px; min-height:120px; }
.rz .wrap { position:relative; overflow:hidden; line-height:0; touch-action:none; user-select:none; -webkit-user-select:none; flex:none; }
.rz .wrap img { display:block; width:100%; height:100%; pointer-events:none; }
.rz .box { position:absolute; box-sizing:border-box; border:1.5px solid #fff; outline:1px dashed #2563eb; outline-offset:-1px; box-shadow:0 0 0 4000px rgba(17,24,39,.55); cursor:move; }
.rz .box i { position:absolute; width:14px; height:14px; background:#fff; border:2px solid #2563eb; border-radius:3px; box-sizing:border-box; }
.rz .grp { display:flex; gap:8px; align-items:center; flex-wrap:wrap; } .rz .ow, .rz .oh { width:78px; } .rz .max { width:104px; }
.rz label.wide { display:flex; gap:8px; align-items:center; min-width:0; max-width:100%; white-space:nowrap; } .rz label.wide select { min-width:0; flex:1 1 auto; }
.rz .box i::after { content:""; position:absolute; inset:-11px; }      /* easier to take hold of with a finger */
.rz [hidden] { display:none !important; }
`;
let styled = false;

// opts.into: an element to stand in, as a page of its own; without it, a dialog over the page.
// The promise returned has add(files), to hand it another image.
export function resizeImage(file, opts = {}) {
  dialogStyle();
  if (!styled) { const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); styled = true; }
  let add;
  const made = new Promise(done => {
    const back = document.createElement("div"); back.className = opts.into ? "i2p-page" : "i2p-back";
    const cursors = { "-1,-1": "nwse-resize", "1,1": "nwse-resize", "1,-1": "nesw-resize", "-1,1": "nesw-resize", "0,-1": "ns-resize", "0,1": "ns-resize", "-1,0": "ew-resize", "1,0": "ew-resize" };
    const handles = Object.keys(cursors).map(k => { const [x, y] = k.split(",").map(Number);
      return `<i data-x="${x}" data-y="${y}" style="left:${50 * (x + 1)}%;top:${50 * (y + 1)}%;transform:translate(${-50 * (x + 1)}%,${-50 * (y + 1)}%);cursor:${cursors[k]}"></i>`; }).join("");
    back.innerHTML = `<div class="i2p rz" role="dialog" aria-label="Resize image">
      <h3>Resize image</h3>
      <div class="doc"><button class="more">Choose an image</button><input class="pick" type="file" accept="image/*,.heic,.heif,.avif" hidden>
        <b class="fname"></b><span class="facts muted">Choose an image, or drop one here.</span></div>
      <div class="row"><button class="tab on" data-tab="crop">Crop</button><button class="tab" data-tab="result">Result</button><span class="sp"></span>
        <span class="grp"><label>Shape <select class="shape">${SHAPES.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
        <span class="custom" hidden><input class="r rw" type="number" min="1" value="3" aria-label="Shape: width"> : <input class="r rh" type="number" min="1" value="4" aria-label="Shape: height"></span>
        <button class="whole">Whole image</button></span></div>
      <div class="stage"><div class="wrap" hidden><img class="src" alt="The image, with the part that is kept marked" draggable="false"><div class="box">${handles}</div></div></div>
      <div class="view" hidden title="Click to look closely"><img alt="The image as it will be saved"></div>
      <div class="row"><span class="grp"><label>Width <input class="ow" type="number" min="1"></label><span>×</span><label>Height <input class="oh" type="number" min="1"></label><span class="muted">pixels</span></span>
        <span class="sp"></span><span class="grp">${[25, 50, 75, 100].map(p => `<button data-pct="${p}">${p}%</button>`).join("")}</span></div>
      <div class="row"><label class="wide">Save as <select class="kind"><option value="image/jpeg">JPEG: smallest, for photos</option><option value="image/png">PNG: every pixel kept, for drawings</option></select></label></div>
      <div class="row"><label for="rz-q">Quality</label><input id="rz-q" class="level" type="range" min="0" max="${QUALITIES.length - 1}" step="1" value="3"><b class="lname"></b></div>
      <div class="ends"><span>Best quality</span><span>Smallest file</span></div>
      <div class="size"><b class="now">Choose an image to see the size.</b><div class="was muted"></div><div class="hint warn"></div></div>
      <div class="row"><label>Keep the file under <input class="max" type="number" min="1" step="1" placeholder="e.g. 200"></label>
        <select class="unit" aria-label="Unit"><option value="1000">KB</option><option value="1000000">MB</option></select>
        <button class="fit" disabled>Make it fit</button><span class="note muted"></span></div>
      <div class="row"><label>File name <input class="name" type="text" value="image.jpg"></label><span class="sp"></span>
        <button class="cancel">Cancel</button><button class="primary save" disabled>Download image</button></div></div>`;
    (opts.into || document.body).appendChild(back);
    const $ = s => back.querySelector(s);
    const inline = !!opts.into;      // on a page of its own (left navigation) instead of over the page
    if (inline) { back.firstElementChild.setAttribute("role", "region"); $(".cancel").textContent = "Clear"; }
    let src = null, from = null, W = 0, H = 0, crop = null, ratio = null, scale = 1, wish = 1, result = null, canvas = null, canvasKey = "";
    let seq = 0, gen = 0, timer = null, busy = 0, fitting = false, named = false, closed = false, drag = null, srcUrl = null, outUrl = null;
    const kind = () => $(".kind").value, lossy = () => kind() === "image/jpeg", qi = () => +$(".level").value;
    const ext = () => lossy() ? ".jpg" : ".png";
    const name = () => ($(".name").value.trim() || "image").replace(/\.(jpe?g|png)$/i, "") + ext();
    const finish = v => {
      if (closed) return; closed = true;
      document.removeEventListener("keydown", key, true); window.removeEventListener("resize", lay); back.remove(); clearTimeout(timer);
      for (const u of [srcUrl, outUrl]) if (u) URL.revokeObjectURL(u);
      src?.close?.(); done(v);
    };
    const key = e => { if (e.key === "Escape") { e.stopPropagation(); finish(null); } };
    if (!inline) { document.addEventListener("keydown", key, true); back.addEventListener("pointerdown", e => { if (e.target === back) finish(null); }); }
    $(".cancel").onclick = () => finish(null);

    function state() {
      for (const b of [".save", ".fit"]) $(b).disabled = !src || busy > 0 || !result;
      for (const b of [".shape", ".whole", ".ow", ".oh", ".kind", ".rw", ".rh"]) $(b).disabled = !src || fitting;      // nothing changes while "make it fit" is trying
      back.querySelectorAll("[data-pct]").forEach(b => { b.disabled = !src || fitting; });
      $(".level").disabled = !src || !lossy() || fitting; $(".more").disabled = fitting;
      $(".lname").textContent = lossy() ? QUALITIES[qi()] + "%" : "every pixel kept";
      $(".more").textContent = src ? "Choose another image" : "Choose an image";
    }
    // the picture in the crop view: as large as fits
    function lay() {
      if (!src) return;
      const k = Math.min(($(".stage").clientWidth - 22) / W, 300 / H, 1), wrap = $(".wrap");
      wrap.style.width = Math.max(1, Math.round(W * k)) + "px"; wrap.style.height = Math.max(1, Math.round(H * k)) + "px";
    }
    window.addEventListener("resize", lay);
    function place() {
      const b = $(".box").style;
      b.left = 100 * crop.x / W + "%"; b.top = 100 * crop.y / H + "%"; b.width = 100 * crop.w / W + "%"; b.height = 100 * crop.h / H + "%";
      const [w, h] = saved(crop, scale, ratio);
      if (document.activeElement !== $(".ow")) $(".ow").value = w;
      if (document.activeElement !== $(".oh")) $(".oh").value = h;
    }

    // The crop, drawn at the saved size. Made smaller in halves first: that keeps fine detail cleaner than one big step.
    function drawn(w, h) {
      const k = [crop.x, crop.y, crop.w, crop.h, w, h, kind()].join(",");
      if (canvas && canvasKey === k) return canvas;
      let cur = src, sx = crop.x, sy = crop.y, sw = crop.w, sh = crop.h;
      while (sw >= 2 * w && sh >= 2 * h && sw > 2 && sh > 2) {
        const c = document.createElement("canvas"); c.width = Math.ceil(sw / 2); c.height = Math.ceil(sh / 2);
        const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(cur, sx, sy, sw, sh, 0, 0, c.width, c.height);
        cur = c; sx = sy = 0; sw = c.width; sh = c.height;
      }
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const g = c.getContext("2d"); if (!g) throw new Error("this browser cannot make an image this large; make the dimensions smaller");
      if (lossy()) { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }      // a JPEG cannot be see-through: it stands on white
      g.imageSmoothingQuality = "high"; g.drawImage(cur, sx, sy, sw, sh, 0, 0, w, h);
      canvas = c; canvasKey = k; return c;
    }
    const encode = (w, h, q) => new Promise((res, rej) => {
      let c; try { c = drawn(w, h); } catch (e) { return rej(e); }
      c.toBlob(b => b ? res(b) : rej(new Error("this browser cannot make an image this large; make the dimensions smaller")), kind(), QUALITIES[q] / 100);
    });
    const untouched = (w, h) => crop.w === W && crop.h === H && w === W && h === H && from === file0 && file0.type === kind();
    let file0 = null;

    // The size is the size of the file as it will be saved: it is made, and its bytes are counted.
    function refresh(wait = 200) {
      clearTimeout(timer); const mine = ++seq; result = null; state();      // nothing to save until the new file is made
      $(".hint").textContent = "";
      if (!src) return;
      $(".now").textContent = "Working out the size…";
      timer = setTimeout(async () => {
        busy++; state();
        try {
          const [w, h] = saved(crop, scale, ratio);
          let blob = await encode(w, h, qi()), kept = false;
          if (mine !== seq || closed) return;
          if (untouched(w, h) && blob.size >= file0.size) { blob = file0; kept = true; }      // nothing was cropped or made smaller: never a heavier copy of the same picture
          result = blob;
          const less = Math.min(99, Math.round(100 * (1 - blob.size / file0.size)));
          $(".now").textContent = `File size: ${weight(blob.size)} · ${w} × ${h} pixels`;
          $(".was").textContent = `The image as it is: ${weight(file0.size)} · ${W} × ${H} pixels` + (less >= 1 ? ` · ${less}% smaller` : "");
          $(".hint").textContent = kept ? "A new copy would be heavier than the image is now, so it is kept as it is. " + (lossy() ? "Lower the quality, crop it or make it smaller." : "Crop it or make it smaller.")
            : blob.size > file0.size ? "This is heavier than the image as it is. " + (lossy() ? "Lower the quality or the dimensions." : "Make the dimensions smaller, or save it as JPEG.")
            : !lossy() ? "A PNG keeps every pixel, so only cropping and smaller dimensions make it lighter. A photo gets much lighter as JPEG."
            : qi() >= QUALITIES.length - 3 ? "Fine detail and small text may look rough at this quality. Look at Result before you save." : "";
          if (outUrl) URL.revokeObjectURL(outUrl);
          outUrl = URL.createObjectURL(blob); $(".view img").src = outUrl;
        } catch (e) { if (mine === seq && !closed) { result = null; $(".now").textContent = "The image could not be made: " + e.message; } }
        finally { busy--; if (!closed) state(); }
      }, wait);
    }

    async function load(f) {
      if (!f || fitting) return;
      const mine = ++gen; ++seq; clearTimeout(timer);
      $(".note").textContent = ""; $(".facts").textContent = "Opening the image…"; $(".fname").textContent = f.name || "image";
      let pic = null, shown = f;
      try { pic = await createImageBitmap(f); } catch (e) {
        if (opts.decode) try { shown = await opts.decode(f); pic = await createImageBitmap(shown); } catch (_) { pic = null; }
      }
      if (closed || mine !== gen) return pic?.close?.();
      if (!pic || !pic.width || !pic.height) {
        $(".facts").textContent = src ? `${W} × ${H} pixels · ${weight(file0.size)}` : "Choose an image, or drop one here."; $(".fname").textContent = src ? file0.name : "";
        $(".note").textContent = `${f.name || "That file"} could not be opened as an image in this browser.`; if (src) refresh(0); return;
      }
      src?.close?.(); src = pic; from = shown; file0 = f; W = pic.width; H = pic.height;
      crop = { x: 0, y: 0, w: W, h: H }; ratio = null; scale = wish = 1; result = null; canvas = null; canvasKey = "";
      $(".shape").value = "free"; $(".custom").hidden = true;
      $(".kind").value = /png/i.test(f.type) || /\.png$/i.test(f.name || "") ? "image/png" : "image/jpeg";
      if (srcUrl) URL.revokeObjectURL(srcUrl);
      srcUrl = URL.createObjectURL(shown); $(".src").src = srcUrl; $(".wrap").hidden = false;
      $(".facts").textContent = `${W} × ${H} pixels · ${weight(f.size)}`;
      if (!named) $(".name").value = (f.name || "image").replace(/\.[^.]+$/, "") + "-small" + ext();
      tab("crop"); lay(); place(); refresh(0);
    }
    add = fs => load([...fs].find(canResize));
    $(".more").onclick = () => $(".pick").click();
    $(".pick").onchange = e => { const f = e.target.files[0]; e.target.value = ""; load(f); };
    back.addEventListener("dragover", e => e.preventDefault());
    back.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); const fs = [...e.dataTransfer.files], f = fs.find(canResize);
      if (f) load(f); else if (fs.length && !fitting) $(".note").textContent = `${fs[0].name || "That file"} is not an image.`; });

    // ---- cropping: drag the frame to move it, a handle to change it
    const wrap = $(".wrap");
    wrap.addEventListener("pointerdown", e => {
      const h = e.target.closest("i"); if (!src || fitting || (!h && !e.target.closest(".box"))) return;
      e.preventDefault(); try { wrap.setPointerCapture(e.pointerId); } catch (x) {}
      drag = { x: e.clientX, y: e.clientY, c: { ...crop }, hx: h ? +h.dataset.x : 0, hy: h ? +h.dataset.y : 0, move: !h, k: W / Math.max(wrap.clientWidth, 1) };
    });
    wrap.addEventListener("pointermove", e => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) * drag.k, dy = (e.clientY - drag.y) * drag.k;
      crop = drag.move ? moved(drag.c, dx, dy, W, H) : pulled(drag.c, drag.hx, drag.hy, dx, dy, W, H, ratio);
      place();
    });
    const drop = () => { if (drag) { drag = null; refresh(); } };
    wrap.addEventListener("pointerup", drop); wrap.addEventListener("pointercancel", drop);
    const reshape = () => {
      const v = $(".shape").value; $(".custom").hidden = v !== "custom";
      const [a, b] = v === "custom" ? [+$(".rw").value, +$(".rh").value] : v === "image" ? [W, H] : v.split(":").map(Number);
      ratio = v === "free" || !(a > 0 && b > 0) ? null : a / b;
      if (ratio && src) crop = shaped(crop, ratio);
      if (src) { place(); refresh(); }
    };
    $(".shape").onchange = reshape; $(".rw").onchange = reshape; $(".rh").onchange = reshape;
    $(".whole").onclick = () => { $(".shape").value = "free"; $(".custom").hidden = true; ratio = null; crop = { x: 0, y: 0, w: W, h: H }; place(); refresh(); };

    // ---- dimensions: an image is made smaller, never larger
    const sized = which => () => {
      const v = Math.round(+$(which).value), note = $(".note");
      if (!(v >= 1)) return place();
      const most = which === ".ow" ? crop.w : saved(crop, 1, ratio)[1];
      note.textContent = v > most ? `An image is not made larger here: ${most} pixels is all this crop has.` : "";
      scale = which === ".ow" ? clamp(v, 1, crop.w) / crop.w : ratio ? clamp(Math.round(clamp(v, 1, most) * ratio), 1, crop.w) / crop.w : clamp(v, 1, crop.h) / crop.h;
      wish = scale; place(); refresh();
    };
    $(".ow").onchange = sized(".ow"); $(".oh").onchange = sized(".oh");
    back.querySelectorAll("[data-pct]").forEach(b => { b.onclick = () => { scale = wish = +b.dataset.pct / 100; $(".note").textContent = ""; place(); refresh(); }; });
    $(".kind").onchange = () => { if (!named && file0) $(".name").value = $(".name").value.replace(/\.(jpe?g|png)$/i, "") + ext(); refresh(); };
    $(".level").oninput = () => { $(".note").textContent = ""; refresh(); };
    $(".name").oninput = () => { named = true; };

    function tab(t) {
      back.querySelectorAll(".tab").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
      $(".stage").hidden = t !== "crop"; $(".view").hidden = t !== "result"; $(".view").classList.remove("zoom");
      if (t === "crop") lay();
    }
    back.querySelectorAll(".tab").forEach(b => { b.onclick = () => tab(b.dataset.tab); });
    $(".view").onclick = e => {
      const v = $(".view"), r = v.getBoundingClientRect(), img = $(".view img"), q = img.getBoundingClientRect();
      const fx = (e.clientX - q.left) / Math.max(q.width, 1), fy = (e.clientY - q.top) / Math.max(q.height, 1);
      if (v.classList.toggle("zoom")) { v.scrollLeft = fx * img.offsetWidth - r.width / 2; v.scrollTop = fy * img.offsetHeight - r.height / 2; }
    };

    $(".fit").onclick = async () => {
      const max = parseFloat($(".max").value) * +$(".unit").value, note = $(".note"), mine = gen;
      if (!(max > 0)) { note.textContent = "Type the largest size you can use."; return; }
      if (untouched(...saved(crop, wish, ratio)) && file0.size <= max) {      // nothing cropped or made smaller, and the image as it is fits
        scale = wish; if (lossy()) $(".level").value = 0; place(); note.textContent = "The image fits as it is."; refresh(0); return;
      }
      busy++; fitting = true; state(); note.textContent = "Trying the settings…";
      try {
        const tall = w => saved(crop, w / crop.w, ratio)[1], now = saved(crop, wish, ratio)[0];      // from the size asked for, so a larger limit gives pixels back
        const r = await fitUnder(max, now, Math.min(16, now), lossy(), async (w, q) => (await encode(w, tall(w), q)).size);
        if (closed || mine !== gen) return;
        if (!r.ok) note.textContent = `Even at ${Math.min(16, now)} pixels wide the file is ${weight(r.least)}: ${weight(max)} cannot be met.`;
        else {
          const fewer = r.width < now;
          scale = r.width / crop.w; $(".level").value = r.qi; place();
          note.textContent = (fewer ? `Made it ${r.width} × ${tall(r.width)} pixels` : "It fits at these dimensions") + (lossy() ? `, at quality ${QUALITIES[r.qi]}%.` : ".");
          refresh(0);
        }
      } catch (e) { note.textContent = "That did not work: " + e.message; }
      finally { busy--; fitting = false; if (!closed) state(); }
    };
    $(".save").onclick = () => {
      if (!result) return;
      const a = document.createElement("a"), u = URL.createObjectURL(result); a.href = u; a.download = name();
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000);
      $(".note").textContent = "Saved as " + name() + ".";
    };

    state();
    if (file) load(file);
  });
  made.add = add; return made;
}
