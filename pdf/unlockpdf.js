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

export const limits = permissions => LIMITS.filter(([bits]) => (permissions & bits) !== bits).map(([, what]) => what);
// the password as typed, and the other ways the same letters can be stored (an accented letter as one sign or two)
export const spellings = password => [...new Set([password, password.normalize("NFC"), password.normalize("NFKC")])];

const permissions = doc => { const e = doc.getTrailer().get("Encrypt"); return e.isDictionary() ? e.get("P").asNumber() : -1; };
const locked = doc => doc.getTrailer().get("Encrypt").isDictionary();
// bytes of page descriptions: nothing can be read from them when a PDF is opened with the wrong key
function weight(doc) {
  let n = 0; const one = s => { if (s.isStream()) n += s.readStream().asUint8Array().length; };
  for (let i = 0; i < doc.countPages(); i++) { const c = doc.loadPage(i).getObject().get("Contents"); if (c.isArray()) for (let k = 0; k < c.length; k++) one(c.get(k)); else one(c); }
  return n;
}
function has(bytes, word) {
  const w = [...word].map(c => c.charCodeAt(0));
  for (let i = bytes.indexOf(w[0]); i >= 0; i = bytes.indexOf(w[0], i + 1)) { let k = 1; while (k < w.length && bytes[i + k] === w[k]) k++; if (k === w.length) return true; }
  return false;
}

// One protected PDF and, once the right password was given, its unlocked copy.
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
    catch (e) { throw new Error("this file doesn't look like a valid PDF"); }
  }
  info() { return { name: this.name, size: this.data.length, needs: this.needs, limits: this.limits }; }

  // Make the unlocked copy. -> { pages, size, kept: limits still in force, signed }
  unlock(password) {
    this.out = null;
    if (this.needs === "none") throw new Error("this PDF has no password: there is nothing to remove");
    if (typeof password !== "string" || !password) throw new Error("type the password");
    const doc = this._doc(); let out, pages, bytes, kept, signed;
    try {
      let got = 0, typed;
      for (typed of spellings(password)) { got = doc.authenticatePassword(typed); if (got) break; }
      if (!got || (this.needs === "limits" && !(got & OWNS))) throw new Error("that password is not right for this PDF");
      // needsPassword() must not be asked from here on: it makes the library forget the password it was given
      const perms = permissions(doc); pages = doc.countPages(); bytes = weight(doc);
      kept = got & OWNS ? [] : limits(perms);      // limits set under a password that was not given
      const form = doc.getTrailer().get("Root").get("AcroForm");
      signed = form.isDictionary() && form.get("SigFlags").isNumber() && (form.get("SigFlags").asNumber() & 1) === 1;
      doc.authenticatePassword(typed);             // once more, right before the copy is written
      const secret = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");
      out = doc.saveToBuffer(kept.length ? `encrypt=aes-256,owner-password=${secret},permissions=${perms}` : "encrypt=none").asUint8Array().slice();
    } finally { doc.destroy?.(); }
    Unlocker._check(out, pages, bytes, kept);
    this.out = out;
    return { pages, size: out.length, kept, signed: signed || has(out, "/ByteRange") };
  }
  // the copy opens without a password, has every page, reads as the original did, and kept exactly the limits it should
  static _check(out, pages, bytes, kept) {
    let good = false;
    try {
      const doc = mupdf.Document.openDocument(out.slice(), "application/pdf");
      try {
        good = !doc.needsPassword() && doc.countPages() === pages && weight(doc) === bytes
          && limits(permissions(doc)).join() === kept.join() && (kept.length > 0 || !locked(doc));
      } finally { doc.destroy?.(); }
    } catch (e) {}
    if (!good) throw new Error("the unlocked copy did not come out right, so nothing was made; the PDF may be damaged");
  }
  pdf() { if (!this.out) throw new Error("this PDF is not unlocked yet: type its password first"); return this.out; }
}
