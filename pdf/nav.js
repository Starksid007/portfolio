// The left navigation: Edit PDF and the tools, one of them shown at a time. The desktop and the web editor
// use this same file (keep the two copies identical).
//
//   navigation({ tools, leave }) -> { show(name, files), current() }
//   tools: { name: (element, files) -> promise with add(files) }   a tool is started the first time it is shown;
//          the promise ends with "opened" when its result was opened in the editor, anything else when it was cleared
//   leave(name)   (optional) called when the page `name` is left
// The page has <nav id="nav"> with buttons carrying data-pane="name", and one <section class="pane" id="pane-name"> each.
export function navigation({ tools = {}, leave = () => {} }) {
  const nav = document.querySelector("#nav"), live = {};
  let current = "edit";
  function show(name, files = []) {
    if (name !== current) leave(current);
    current = name;
    nav.querySelectorAll("[data-pane]").forEach(b => {
      const on = b.dataset.pane === name; b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    document.querySelectorAll(".pane").forEach(p => { p.hidden = p.id !== "pane-" + name; });
    const at = document.activeElement;      // the keyboard stays somewhere that can be seen
    if (!at || at === document.body || at.closest("[hidden]") || (at.dataset.pane && at.dataset.pane !== name)) nav.querySelector(".on")?.focus({ preventScroll: true });
    if (tools[name]) {
      if (live[name]) { if (files.length) live[name].add(files); }
      else {
        const run = live[name] = tools[name](document.querySelector("#pane-" + name), files);
        run.then(v => {
          if (live[name] === run) delete live[name];
          if (v === "opened") show("edit"); else if (current === name) show(name);      // cleared: start again, empty
        });
      }
    }
    window.dispatchEvent(new Event("resize"));      // a page that was hidden has no size until it is shown
  }
  nav.addEventListener("click", e => { const b = e.target.closest("[data-pane]"); if (b && !b.disabled) show(b.dataset.pane); });
  return { show, current: () => current };
}
