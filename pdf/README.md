# PDF Text Editor (web version)

Edit existing text in a PDF while keeping the original font, size, color and position.
Runs entirely in your browser: the PDF is never uploaded anywhere. Works as a static
site, so it can be hosted free on GitHub Pages.

## Use

1. Open the site and click **Open PDF** (or drag a PDF onto the page).
2. Click any text and type the new text.
3. Press **Enter** to apply, **Esc** to cancel, **Tab** for the next line.
4. **Undo** (Cmd/Ctrl+Z), **Revert** per edit and **Find** are available.
5. Click **Sign** to put your signature on a page (see "Signatures").
6. Click **Download PDF** to save `<name>_edited.pdf`.

The side panel tells you live whether every character exists in the PDF's own font.

### Letters the PDF never contained

PDFs usually include only the letters they use. If you type a new one:

- **Chrome / Edge:** click **Use my installed fonts** once and allow the prompt. The
  letter is then drawn with the same font from your computer when it is installed.
- **Safari / Firefox:** the closest built-in font is used (Helvetica, Times or Courier style).

Either way the editor warns you. Edits that only use letters already in the PDF match exactly.

## Signatures

**Sign** places a picture of your own signature anywhere on a page, as in other PDF readers.

1. Click **Sign** and make the signature: **Draw** it, **Type** your name, or **Upload a picture** (a photo of
   your signature on paper works: the paper is removed automatically and only the ink is kept).
2. Click the page where it should go. Drag it to move it, drag the square corner to resize it, drag the round
   handle to turn it. **Delete** removes the selected signature; **Undo** works as for text.
3. On a scanned page, **Match the scan** makes the signature look as if it had been scanned with the page
   (same softness, grain and ink darkness). Switched off, it is placed on top, crisp, as it is.

Signatures you made are kept in this browser only (its local storage), so you can reuse them; nothing is
uploaded. The editor only places your own signature. A signature, initials or a stamp that is already on a
document cannot be edited (see "Handwriting").

## Scanned PDFs

A scanned page is a picture, so there is no text or font in the file to reuse. The editor handles it differently:

1. When a scanned page scrolls into view, its text is read in your browser (tesseract.js). Nothing is uploaded.
   The first scanned page downloads the reader (about 40 MB, then kept by the browser) and takes a little
   longer; after that a page takes about 6 seconds.
2. Every printed letter on the page is measured: its place, size, tilt, darkness and how soft its edges are.
3. An edit is rebuilt from the page's own scanned letters. Letters you did not change are not touched at all.
   Changed letters are copied from elsewhere on the same page, in the same style, so sharpness, tilt and
   grain are the real ones.
4. The result is written back into the scan picture itself (on a JPEG scan as small patches placed exactly
   over the edited letters, so the rest of the picture is not compressed a second time). Nothing outside the
   edited line changes: an edit that would not fit in its place is refused.

What the side panel tells you while you type:

- **Green**: every letter you typed exists on this page in that style. The result matches the rest of the page.
- **Orange, "simulated"**: a letter is not printed anywhere on this page in that style (for example a bold Q).
  It is drawn from a font and blurred, tilted and grained to match. It can look slightly cleaner than the
  real letters, so check it at 300% zoom. In Chrome and Edge, **Use my installed fonts** lets the editor use
  the closest font on your computer; otherwise a built-in Helvetica, Times or Courier style is used.
- **Orange, "runs into"**: the new text is longer than the free space. Text does not reflow, so the edit
  is refused until it is shortened.

Lines shown in grey cannot be edited (hover or click for the reason): text that touches a ruled line, sits
under a stamp, could not be separated cleanly from the background, or was probably misread (the letter
shapes on the page do not look like the text that recognition reported, for example a 9 read as an 8).

### Handwriting

Handwriting has no font: every word is a one-off drawing. So the editor never draws a font into
handwriting. A handwritten line is edited only from the writer's own strokes:

- Lines are told apart as printed text, handwriting, or a mark that is not text (a signature, initials, a
  stamp). The side panel shows "Handwriting on a scanned picture" for a handwritten line.
- A new word must be written somewhere else on the same page: it is copied from there, set on the line the
  way the other words stand on it. Numbers and block capitals are put together from the page's own digits
  and capitals. Words you did not change are not touched; words after a change are moved along.
- **A change inside a word changes only that part.** If you change one digit of a date or one letter of a
  word, only that character is taken off and replaced by the same character written on its own elsewhere
  on the page. The other characters of the word are not touched at all. If that character is not written
  on its own anywhere on the page, the edit is refused: the rest of the word is not rewritten to get it done.
- A word that is not on the page is refused, with the reason. (The desktop version can also cut letters
  out of other words, put a word together from parts of other words, and has an optional handwriting model.)
- **Signatures and initials stay locked.** Handwriting that touches or sits under a signature, initials
  or a stamp, or next to a signature label (printed or handwritten), cannot be edited. Neither can a line
  that is itself a signature read as words: written much larger than the rest, or the only handwriting on
  a printed page, or a line that says nothing but a name or initials where a name is signed (at the end of
  the writing, set apart by clear paper, or alone to the right of it). This is deliberate, has no switch,
  and errs on the side of leaving a line alone. A name in ordinary-size, legible letters at the left margin
  between other lines of handwriting, with no label near it, looks like a line of the note and is not
  recognised.

In the browser this is limited by text recognition, which is made for print: it recognises that a line is
handwritten, but often cannot read what it says, and such lines stay grey ("the text reader was not sure
what this handwriting says"). Neat block capitals and numbers work best. The desktop version reads
handwriting far better.

Scanned-page limits:

- English and other Latin-script text.
- The browser's text reader makes more mistakes than the one in the desktop version (which uses the
  recognition built into macOS), so more lines are grey, mostly on faint or 1-bit black-and-white scans.
  Always check that the text shown in the edit box is what the page says before you change it.
- A searchable scan (hidden text under the picture) is edited as a picture, and the hidden text is updated too.
- Scanned pages need a recent browser (module workers and WebAssembly): Chrome, Edge, Firefox or Safari
  from 2023 onwards.

## Publish on GitHub Pages

1. Create a new repository on github.com (for example `pdf-editor`). Public is fine:
   the site contains only the tool, never anyone's documents.
2. Upload the contents of this folder. From Terminal:

       cd ~/Desktop/pdf-editor-web
       git init -b main
       git add .
       git commit -m "PDF text editor"
       git remote add origin https://github.com/<your-username>/pdf-editor.git
       git push -u origin main

   (Or use **Add file > Upload files** on github.com and drag everything in, including `lib/` and `scan/`.)
   The folder is about 56 MB, almost all of it in `lib/`; the largest single file is 17 MB, well under
   GitHub's 100 MB per-file limit.
3. In the repository: **Settings > Pages > Build and deployment > Source: Deploy from a branch**,
   branch `main`, folder `/ (root)`, **Save**.
4. After about a minute the site is live at `https://<your-username>.github.io/pdf-editor/`.
   Share that link.

To update later: change files, then `git add . && git commit -m "update" && git push`.

## Test locally

A static file server is enough (opening `index.html` directly from disk will not work,
browsers block WebAssembly modules on `file://`):

    cd ~/Desktop/pdf-editor-web
    python3 -m http.server 8770 --bind 127.0.0.1

Open http://127.0.0.1:8770 and stop with Ctrl+C.

Headless engine test (Node 18+ or Bun):

    node tests/test-engine.mjs samples/invoice.pdf /tmp/out.pdf '{"$40.00":"$48.00"}'

Headless scanned-page test (Bun). It runs the same Python and JavaScript as the browser, edits the lines
you name, and checks that nothing else on the page changed, that reverting restores the page exactly, and
that the saved PDF opened again reads the new text. tesseract.js is vendored for browsers only, so install
it once for the test:

    mkdir -p /tmp/tess && cd /tmp/tess && bun add tesseract.js@7
    TESSERACT_JS=/tmp/tess/node_modules/tesseract.js/src/index.js \
      bun ~/Desktop/pdf-editor-web/tests/test-scan.mjs <scan.pdf> '{"old line text":"new line text"}' /tmp/out.pdf

## Files

| File | Purpose |
|---|---|
| `index.html` | Editor page |
| `app.js` | Page logic |
| `engine.js` | PDF text replacement (runs in the browser) |
| `fontsource.js` | Installed-font lookup (Chrome/Edge), including .ttc collections |
| `scan.js` | Scanned pages: text recognition and the link to the Python worker |
| `scan-worker.js` / `scanpy.js` | Worker that runs the scanned-page Python (Pyodide) |
| `sign.js` | Signatures: the dialog that makes one, and moving, resizing and turning it on the page (same file as the desktop version) |
| `scan/scancore.py` | Scanned pages: letter analysis and edit rebuilding (same file as the desktop version) |
| `scan/handcore.py` | Scanned pages: handwriting, edited from the writer's own words (same file as the desktop version) |
| `scan/scanpdf.py` / `scan/fontindex.py` | Scanned pages: finds the scan picture in the PDF and writes the edit back (same files as the desktop version) |
| `scan/scanweb.py` | Scanned pages: entry points called from the browser |
| `lib/` | MuPDF.js 1.28.1 (WebAssembly PDF library) |
| `lib/pyodide/` | Pyodide 0.29.5 (Python in WebAssembly) with NumPy 2.2.5 and PyMuPDF 1.26.3 |
| `lib/tesseract/` | tesseract.js 7.0.0 and its English language data |
| `samples/` | Made-up test PDFs. Never commit real documents. |
| `tests/` | Headless tests: `test-engine.mjs` (ordinary PDFs), `test-scan.mjs` (scanned PDFs), `test-sign.mjs` (signatures), `test-hand.mjs` (handwriting) |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

## Limits

- Text does not reflow: keep replacements about the original length.
- Scanned pages: see "Scanned PDFs" above.
- Very large PDFs are limited by browser memory.

## License

AGPL-3.0, because it is built on MuPDF.js and PyMuPDF (both AGPL-3.0, https://mupdf.com). Keeping the
source public in the repository satisfies this.

Also included, under their own licences: Pyodide (MPL-2.0, https://pyodide.org), NumPy (BSD-3-Clause),
tesseract.js and the Tesseract English language data (Apache-2.0, https://github.com/naptha/tesseract.js).
