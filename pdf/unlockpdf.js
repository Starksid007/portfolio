// Unlock PDF: a copy of a password-protected PDF that opens without the password. All of it happens in this tab.
// (The desktop editor does the same in unlockpdf.py; keep the two in step.)
//
// What is done, and what is never done:
//   - The password is typed by the person using the editor. It is tried as typed (and in the other ways the same
//     letters can be stored, for accented letters). No other password is ever tried: this does not find a
//     forgotten password.
//   - A PDF can carry two passwords: one to open it, and one that set limits on printing, copying or changing.
//     Only what the typed password proves is removed. With the password to open, the copy opens freely and any
//     limits set under a different password stay in force. With the password that set the limits, they go too.
//   - A PDF that opens freely but is limited is unlocked only with the password that set the limits.
//   - The pages are not touched: nothing is drawn again, and the copy is checked before it is handed out.
//   - The password is not kept.
import * as mupdf from "./lib/mupdf.js";

const LIMITS = [      // [bits of the permissions number, what a reader is kept from]
  [4 | 2048, "printing"],
  [16, "copying"],
  [8 | 32 | 256 | 1024, "changing"],
];
const OWNS = 4;      // a password that turned out to be the one that set the limits (2: the one to open)
const SEEN = 32 << 20;      // bytes of pictures and other streams compared when the copy is checked (texts are always compared in full)

export const limits = permissions => LIMITS.filter(([bits]) => (permissions & bits) !== bits).map(([, what]) => what);
// the password as typed, and the other ways the same letters can be stored (an accented letter as one sign or two)
export const spellings = password => [...new Set([password, password.normalize("NFC"), password.normalize("NFKC")])];

const permissions = doc => { const e = doc.getTrailer().get("Encrypt"); return e.isDictionary() ? e.get("P").asNumber() : -1; };
const locked = doc => doc.getTrailer().get("Encrypt").isDictionary();
// Everything in the PDF as a reader gets it: one mark for each of its parts (its text, words included, and what it
// holds: a page description, a picture, an attachment). Read with the wrong key, all of them differ.
function marks(doc) {
  const out = new Set(), enc = new TextEncoder(); let left = SEEN;
  const lock = doc.getTrailer().get("Encrypt"), skip = lock.isIndirect() ? lock.asIndirect() : 0;      // the description of the protection itself
  for (let x = 1, n = doc.countObjects(); x < n; x++) {
    if (x === skip) continue;
    let part = "?", held = null, o = null;
    try { o = doc.newIndirect(x, 0); part = o.resolve().toString(true); } catch (e) {}
    if (part === "null" || /\/Type\s*\/(ObjStm|XRef)\b/.test(part)) continue;      // nothing, or only packaging
    if (left > 0 && o && o.isStream()) { try { held = o.readStream().asUint8Array(); } catch (e) { held = enc.encode("?"); } left -= held.length; }
    let a = 0x811c9dc5, b = 0x9e3779b9;      // two running sums over the text and what it holds
    const add = bytes => { for (let i = 0; i < bytes.length; i++) { a = Math.imul(a ^ bytes[i], 0x01000193); b = Math.imul(b + bytes[i], 0x85ebca6b) ^ (b >>> 13); } };
    add(enc.encode(part.replace(/\/Length\s+\d+(\s+\d+\s+R)?/g, ""))); if (held) add(held);
    out.add((a >>> 0) + ":" + (b >>> 0) + ":" + (held ? held.length : -1));
  }
  return out;
}
function has(bytes, word) {
  const w = [...word].map(c => c.charCodeAt(0));
  for (let i = bytes.indexOf(w[0]); i >= 0; i = bytes.indexOf(w[0], i + 1)) { let k = 1; while (k < w.length && bytes[i + k] === w[k]) k++; if (k === w.length) return true; }
  return false;
}

// One protected PDF and, once the right password was given, its unlocked copy.
export { marks };
export class Unlocker {
  constructor(data, name = "document.pdf") {
    this.data = data instanceof Uint8Array ? data : new Uint8Array(data); this.name = name; this.out = null;
    const doc = this._doc();
    try {
      this.needs = doc.needsPassword() ? "open" : locked(doc) && limits(permissions(doc)).length ? "limits" : "none";      // asked before any password is tried
      if (this.needs === "none" && doc.wasRepaired()) throw new Error("this PDF is damaged, so it cannot be unlocked here");      // whether it was protected can no longer be told
      this.limits = this.needs === "limits" ? limits(permissions(doc)) : [];
    } finally { doc.destroy?.(); }
  }
  _doc() {
    if (!has(this.data.subarray(0, 1024), "%PDF-")) throw new Error("this file doesn't look like a valid PDF");
    try { return mupdf.Document.openDocument(this.data.slice(), "application/pdf"); }
    catch (e) {
      if (has(this.data, "/Encrypt") && !has(this.data, "/Filter/Standard") && !has(this.data, "/Filter /Standard"))
        throw new Error("this PDF is protected by something other than a password (a certificate, or rights managed by a server), so it cannot be unlocked here");
      throw new Error("this file doesn't look like a valid PDF");
    }
  }
  info() { return { name: this.name, size: this.data.length, needs: this.needs, limits: this.limits }; }

  // Make the unlocked copy. -> { pages, size, kept: limits still in force, signed }
  unlock(password) {
    this.out = null;
    if (this.needs === "none") throw new Error("this PDF has no password: there is nothing to remove");
    if (typeof password !== "string" || !password) throw new Error("type the password");
    if (password.includes("\0") || password.isWellFormed?.() === false) throw new Error("that password is not right for this PDF");      // the library would stop reading at that sign, and try something that was not typed
    const doc = this._doc(); let out, pages, parts, kept, signed;
    try {
      let got = 0, typed;
      for (typed of spellings(password)) { got = doc.authenticatePassword(typed); if (got) break; }
      if (!got || (this.needs === "limits" && !(got & OWNS))) throw new Error("that password is not right for this PDF");
      // needsPassword() must not be asked from here on, and no other password tried: either makes the library forget
      // the password it was given, and the copy would be unreadable
      const perms = permissions(doc); pages = doc.countPages(); parts = marks(doc);
      kept = got & OWNS ? [] : limits(perms);      // limits set under a password that was not given
      const form = doc.getTrailer().get("Root").get("AcroForm");
      signed = form.isDictionary() && form.get("SigFlags").isNumber() && (form.get("SigFlags").asNumber() & 1) === 1;
      doc.authenticatePassword(typed);             // once more, right before the copy is written
      const secret = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
      out = doc.saveToBuffer(kept.length ? `encrypt=aes-256,owner-password=${secret},permissions=${perms}` : "encrypt=none").asUint8Array().slice();
    } finally { doc.destroy?.(); }
    Unlocker._check(out, pages, parts, kept);
    this.out = out;
    return { pages, size: out.length, kept, signed: signed || has(out, "/ByteRange") };
  }
  // the copy opens without a password, has every page, holds every part of the original as it was read with the
  // password, and kept exactly the limits it should
  static _check(out, pages, parts, kept) {
    let good = false;
    try {
      const doc = mupdf.Document.openDocument(out.slice(), "application/pdf");
      try {
        const got = marks(doc);
        good = !doc.needsPassword() && doc.countPages() === pages && [...parts].every(m => got.has(m))
          && limits(permissions(doc)).join() === kept.join() && (kept.length > 0 || !locked(doc));
      } finally { doc.destroy?.(); }
    } catch (e) {}
    if (!good) throw new Error("the unlocked copy did not come out right, so nothing was made; the PDF may be damaged");
  }
  pdf() { if (!this.out) throw new Error("this PDF is not unlocked yet: type its password first"); return this.out; }
}
