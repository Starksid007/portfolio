// Unlock PDF: choose a PDF that asks for a password, type the password, save a copy that opens without it.
// The desktop and the web editor use this same file (keep the two copies identical). The PDF is worked on by
// the editor itself (`host`, below); neither the PDF nor the password leaves this computer.
// Only the password typed here is tried: a forgotten password cannot be found with this.
//
// host = {
//   load(file)          -> { name, size, needs: "open" (a password to open it) | "limits" (opens freely, but printing,
//                            copying or changing is limited) | "none", limits: [what is limited] }
//   unlock(password)    -> { pages, size, kept: [limits still in force: they were set with a different password], signed }
//                          fails with a message when the password is not right
//   save(name)          download the unlocked PDF
//   open(name)          open the unlocked PDF in the editor (false: the user kept the PDF that is in the editor)
//   drop()              forget the PDF
// }   (every one of them may return a promise)
import { dialogStyle, megabytes } from "./images.js";
import { isPdf } from "./compress.js";

const CSS = `
.i2p .doc { display:flex; gap:10px; align-items:center; flex-wrap:wrap; } .i2p .doc b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.i2p .notes div { margin-top:8px; padding:8px 10px; border-radius:8px; background:#fffbeb; color:#92400e; }
.i2p input.pw { font:inherit; border:1px solid #dfe3e8; background:#fff; border-radius:6px; padding:5px 10px; color:inherit; flex:1 1 180px; width:auto; min-width:0; max-width:320px; }
.i2p div.note { margin-top:10px; }
.i2p .see { display:flex; gap:5px; align-items:center; color:#6b7280; } .i2p .tip { margin-top:8px; font-size:13px; }
`;
let styled = false;
const list = a => a.length > 1 ? a.slice(0, -1).join(", ") + " and " + a[a.length - 1] : a[0] || "";

// opts.into: an element to stand in, as a page of its own; without it, a dialog over the page.
// The promise returned has add(files), to hand it another PDF.
export function unlockPdf(file, host, opts = {}) {
  dialogStyle();
  if (!styled) { const s = document.createElement("style"); s.textContent = CSS; document.head.appendChild(s); styled = true; }
  let add;
  const made = new Promise(done => {
    const back = document.createElement("div"); back.className = opts.into ? "i2p-page" : "i2p-back";
    back.innerHTML = `<div class="i2p" role="dialog" aria-label="Unlock PDF">
      <h3>Unlock PDF</h3>
      <div class="doc"><button class="more">Choose a PDF</button><input class="pick" type="file" accept="application/pdf,.pdf" hidden>
        <b class="fname"></b><span class="facts muted">Choose a PDF that asks for a password, or drop one here.</span></div>
      <div class="size"><b class="now">Choose a PDF to begin.</b><div class="was muted"></div></div>
      <div class="row"><label for="unl-pw">Password</label><input id="unl-pw" class="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" disabled>
        <label class="see"><input class="show" type="checkbox"> Show</label><button class="go primary" disabled>Unlock</button></div>
      <div class="tip muted">Type the password you were given for this PDF. It is used on this computer only and is not kept. A forgotten password cannot be found here.</div>
      <div class="note warn" role="status"></div>
      <div class="notes"></div>
      <div class="row"><label>File name <input class="name" type="text" value="unlocked.pdf"></label><span class="sp"></span>
        <button class="cancel">Cancel</button><button class="open" disabled>Open in the editor</button><button class="save" disabled>Download PDF</button></div></div>`;
    (opts.into || document.body).appendChild(back);
    const $ = s => back.querySelector(s), esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const inline = !!opts.into;      // on a page of its own (left navigation) instead of over the page
    if (inline) { back.firstElementChild.setAttribute("role", "region"); $(".cancel").textContent = "Clear"; }
    let info = null, result = null, gen = 0, reading = false, trying = false, acting = false, named = false, closed = false;
    const say = (text, calm = false) => { const n = $(".note"); n.className = "note " + (calm ? "muted" : "warn"); n.textContent = text; };
    const name = () => ($(".name").value.trim() || "unlocked").replace(/\.pdf$/i, "") + ".pdf";
    const finish = v => {
      if (closed) return; closed = true;
      document.removeEventListener("keydown", key, true); $(".pw").value = ""; back.remove();
      Promise.resolve().then(() => host.drop()).catch(() => {});      // not waited for: a cleared page is ready again at once
      done(v);
    };
    const cancel = () => { if (!acting) finish(null); };      // not while the PDF is being saved or opened
    const key = e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
    if (!inline) { document.addEventListener("keydown", key, true); back.addEventListener("pointerdown", e => { if (e.target === back) cancel(); }); }
    $(".cancel").onclick = cancel;

    function state() {
      const idle = !reading && !trying && !acting, can = !!info && info.needs !== "none";
      $(".more").disabled = !idle; $(".cancel").disabled = acting;
      $(".more").textContent = info ? "Choose another PDF" : "Choose a PDF";
      $(".pw").disabled = !can || !idle; $(".go").disabled = !can || !idle || !$(".pw").value;
      for (const b of [".save", ".open"]) $(b).disabled = !result || !idle;
      $(".go").classList.toggle("primary", !result); $(".save").classList.toggle("primary", !!result);      // the next thing to do stands out
    }
    function tell() {      // what this PDF asks for, or what was made of it
      const now = $(".now"), was = $(".was"), notes = [];
      if (!info) { now.textContent = reading ? "Reading the PDF…" : "Choose a PDF to begin."; was.textContent = ""; }
      else if (trying) { now.textContent = "Unlocking…"; was.textContent = ""; }
      else if (result) {
        now.textContent = info.needs === "open" ? "Unlocked: the copy opens without a password." : `Unlocked: the copy no longer limits ${list(info.limits)}.`;
        was.textContent = `${result.pages} ${result.pages === 1 ? "page" : "pages"} · ${megabytes(result.size)} · the pages are as they were`;
        if (result.kept.length) notes.push(`The copy still limits ${list(result.kept)}: that was set with a different password. Type that password instead to remove the limits too.`);
        if (result.signed) notes.push("This PDF is digitally signed. The unlocked copy no longer validates as signed, so keep the original as well.");
      }
      else if (info.needs === "open") { now.textContent = "This PDF asks for a password to open."; was.textContent = "Type it below to make a copy that opens without one."; }
      else if (info.needs === "limits") { now.textContent = `This PDF opens without a password, but limits ${list(info.limits)}.`; was.textContent = "Type the password that set those limits to make a copy without them."; }
      else { now.textContent = "This PDF has no password."; was.textContent = "There is nothing to remove: it can be shared as it is."; }
      $(".notes").innerHTML = notes.map(n => `<div>${esc(n)}</div>`).join("");
    }

    async function load(f) {
      if (!f || reading || trying || acting) return;
      if (!isPdf(f)) { say(`${f.name || "That file"} is not a PDF.`); return; }
      const mine = ++gen;
      reading = true; info = null; result = null; $(".pw").value = ""; hide(); say("");
      $(".fname").textContent = f.name || "document.pdf"; $(".facts").textContent = ""; state(); tell();
      try {
        const r = await host.load(f);
        if (closed || mine !== gen) return;
        info = r; $(".fname").textContent = r.name; $(".facts").textContent = megabytes(r.size);
        if (!named) $(".name").value = r.name.replace(/\.pdf$/i, "") + "_unlocked.pdf";
      } catch (e) {
        if (closed || mine !== gen) return;
        $(".fname").textContent = ""; $(".facts").textContent = "Choose a PDF that asks for a password, or drop one here.";
        say(`${f.name || "That file"} could not be used: ${e.message}`);
      } finally { if (mine === gen) { reading = false; if (!closed) { state(); tell(); if (info && info.needs !== "none") $(".pw").focus({ preventScroll: true }); } } }
    }
    add = fs => load([...fs].find(isPdf) || fs[0]);
    $(".more").onclick = () => $(".pick").click();
    $(".pick").onchange = e => { const f = e.target.files[0]; e.target.value = ""; load(f); };
    back.addEventListener("dragover", e => e.preventDefault());
    back.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); load([...e.dataTransfer.files].find(isPdf) || e.dataTransfer.files[0]); });

    async function unlock() {
      const typed = $(".pw").value, mine = gen;
      if (!info || info.needs === "none" || !typed || reading || trying || acting) return;
      trying = true; result = null; say(""); state(); tell();
      let got = null, why = "";
      try { got = await host.unlock(typed); } catch (e) { why = e.message; }
      if (closed || mine !== gen) return;
      trying = false; result = got;
      if (got) { $(".pw").value = ""; hide(); }      // the password has done its work: it is not left on the page
      else say(/not right/.test(why) ? "That password is not right for this PDF. Nothing was changed." : "That did not work: " + why);
      state(); tell();
      if (!got) { $(".pw").focus({ preventScroll: true }); $(".pw").select(); }
    }
    $(".go").onclick = unlock;
    $(".pw").oninput = () => { say(""); state(); };
    $(".pw").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); unlock(); } };
    $(".show").onchange = e => { $(".pw").type = e.target.checked ? "text" : "password"; };
    function hide() { $(".show").checked = false; $(".pw").type = "password"; }      // the next password typed is not readable until asked for
    $(".name").oninput = () => { named = true; };
    const act = which => async () => {
      if (!result) return;
      acting = true; state(); say("");
      try { const r = await host[which](name()); if (which === "open") { if (r !== false) return finish("opened"); } else say("Saved as " + name() + ".", true); }      // open answers false when the user kept the PDF that is in the editor
      catch (e) { say("That did not work: " + e.message); }
      finally { acting = false; }
      state();
    };
    $(".save").onclick = act("save"); $(".open").onclick = act("open");

    state();
    if (file) load(file);
  });
  made.add = add; return made;
}
