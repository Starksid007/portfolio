# PDF Text Editor (web version)

Edit existing text in a PDF while keeping the original font, size, color and position.
Runs entirely in your browser: the PDF is never uploaded anywhere. Works as a static
site, so it can be hosted free on GitHub Pages.

## Use

The bar on the left holds the five tools: **Edit PDF** (shown when the editor opens), **Images to PDF**,
**Compress PDF**, **Resize image** and **Unlock PDF**. Each is a page of its own. A page keeps what you were doing when
you look at another one (a text edit you were typing is applied first); **Clear** on a tool page starts
it over. On a narrow window or a phone the bar
sits along the top.

On **Edit PDF**:

1. Click **Open PDF** (or drop a PDF anywhere on the page).
2. Click any text and type the new text.
3. Press **Enter** to apply, **Esc** to cancel, **Tab** for the next line.
4. **Undo** (Cmd/Ctrl+Z), **Revert** per edit and **Find** are available.
5. Click **Sign** to put your signature on a page (see "Signatures").
6. Click **Download PDF** to save `<name>_edited.pdf`.

The side panel tells you live whether every character exists in the PDF's own font. The buttons for a PDF and the side panel appear once a PDF is open. The list of edits you made sits at
the bottom of the side panel under **Edit history (n)**: it is closed to begin with; click it to see the
edits and to revert one.

Opening another PDF while the one on the Edit page has edits asks first, because edits you have not
downloaded would be lost. That holds for **Open PDF**, a dropped PDF and **Open in the editor** on a tool page.

The other four pages: **Images to PDF** makes a PDF out of pictures, **Compress PDF** makes a PDF file
smaller, **Resize image** crops a picture or makes its file lighter, **Unlock PDF** removes the password from
a PDF you have the password for. Each has its own section below.

## Images to PDF

**Images to PDF** makes a PDF out of pictures: open its page and choose the pictures, or drop them there
(pictures dropped on the Edit PDF page go there too).

- **What goes in.** JPG/JPEG, PNG, TIFF, GIF and BMP in every browser; WebP, AVIF and HEIC/HEIF (iPhone
  photos) where the browser itself can show them (HEIC: Safari). One picture per page, in the
  order of the list; the arrows change the order, the cross takes a picture out, **Add images** adds more
  (up to 200).
- **Page size.** The same shape as the picture, or A4 or Letter with a white margin (the sheet is laid on
  its side for a wide picture).
- **The size is shown before you save.** "PDF size: 1.54 MB" is not an estimate: the PDF is made and its
  bytes are counted, so the file you download is exactly that large.
- **Making it smaller.** The **Quality** slider has nine steps, from "Original quality" to "Smallest".
  At "Original quality" a JPEG goes into the PDF untouched, byte for byte, and other pictures are kept
  without loss. Each further step stores the picture with fewer pixels and stronger JPEG compression. A
  compressed version is used only when it is smaller than the picture as it was, and a picture is never
  enlarged. On a made-up 3000 x 2000 photograph the steps give 2.8 MB, 2.6, 1.0, 0.34, 0.16, 0.09, 0.07,
  0.04 and 0.03 MB.
- **Keep the PDF under N MB.** Type the largest size you can use and click **Make it fit**: the best
  quality that fits is chosen. If even the smallest setting is too large, it says so and how large that is.
- **Judge it before saving.** The preview shows the selected picture as it will be in the PDF; click it
  to look closely. Stronger steps cost sharpness, and small print can become hard to read at the last two
  (a note appears there).
- **Save.** **Download PDF** saves it; **Open in the editor** opens it here, as a scanned document, so
  the text in it can be edited and it can be signed.

Photographs taken with the phone held sideways come out upright (the JPEG is not saved again to turn
it), and so do TIFF scans that carry a turn. A picture file that is cut off is refused rather than put in
half grey. A lower quality step never gives a larger PDF: where a step would not make a picture lighter,
the picture stays as the step before left it. Three things to know: "Very high" keeps all the pixels and
only compresses a little more; an animated GIF gives its first frame; a PNG with 16 bits per colour is
stored with 8. The pictures never leave the browser tab and are forgotten when you click Clear or close the tab.

### Letters the PDF never contained

PDFs usually include only the letters they use. If you type a new one:

- **Chrome / Edge:** click **Use my installed fonts** once and allow the prompt. The
  letter is then drawn with the same font from your computer when it is installed.
- **Safari / Firefox:** the closest built-in font is used (Helvetica, Times or Courier style).

Either way the editor warns you. Edits that only use letters already in the PDF match exactly.

## Compress PDF

**Compress PDF** makes a PDF file smaller: open its page and choose a PDF (or drop one there).

- **The size is shown before you save.** "Compressed PDF: 1.37 MB" is not an estimate: the PDF is made and
  its bytes are counted, so the file you download is exactly that large.
- **Quality.** Nine steps. "Original quality" only tidies the file (parts nothing uses are removed and the
  contents are packed tighter); nothing on any page changes. Each further step also stores the pictures
  inside the PDF with fewer pixels and stronger JPEG compression: "Very high" keeps up to 300 dots per
  inch, "High" 200, "Good" 150, and so on down to "Smallest" at 72. A picture is replaced only when the
  new version is lighter, it is never enlarged, and a stronger step never gives a larger file.
- **What is never touched.** Text, fonts, drawings, links, bookmarks, form fields and page sizes. Typed
  text stays sharp and selectable at every step. On a scanned page the text is part of the picture, so
  there it softens with the picture.
- **Pictures left as they are.** Black-and-white (1-bit) pictures, masks, pictures in print colours (CMYK
  and the like) and very small ones.
- **Keep the PDF under N MB.** Type the largest size you can use and click **Make it fit**: the best
  quality that fits is chosen. If even the smallest setting is too large, it says so and how large that is.
- **Judge it before saving.** The preview shows each page as it will look (the arrows change the page);
  click it to look closely. Small print on scanned pages can become hard to read at the last two steps
  (a note appears there).
- **Save.** **Download PDF** saves `<name>_compressed.pdf`; **Open in the editor** opens it here.
- **What to expect.** Scans and PDFs full of photographs shrink a lot: a made-up three-page scan of
  6.89 MB gives 1.12 MB at "High", 0.30 MB at "Medium" and 0.06 MB at "Smallest". A PDF that is mostly
  typed text has little to give: only the tidying helps, and a note says so. The result is never larger
  than the PDF you chose: when nothing is gained you get the same file back.
- **Kept as they are.** Limits the PDF sets on printing or copying stay in force. No step gives
  a larger file than tidying alone (the first step).
- **Not handled.** A PDF that needs a password to open is refused: unlock it first (see "Unlock PDF"). A digitally signed PDF can be
  compressed, but its digital signature no longer validates afterwards (a note warns you first).

The first use loads the PDF tools into the browser (about 40 MB, then kept by the browser). The PDF never leaves the browser tab and is forgotten when you click Clear, choose another PDF or close the tab. The file you chose is never changed.

## Resize image

**Resize image** makes a picture file lighter: crop it, give it fewer pixels, or compress it harder.
Open its page and choose a JPG/JPEG or PNG (other kinds open too where the browser itself can show them: WebP and AVIF in
current browsers, HEIC in Safari).

- **Crop.** Drag the handles of the frame to keep only part of the picture, or drag inside the frame to
  move it. **Shape** fixes the proportions (as the image, square, 4:3, 3:2, 16:9, upright ones, or your
  own). **Whole image** takes the crop away.
- **Dimensions.** Type the width or the height in pixels and the other follows, or use 25%, 50%, 75%,
  100%. A picture is made smaller, never larger.
- **Save as.** JPEG, with a **Quality** slider from 95% to 25%, or PNG, which keeps every pixel (so a
  PNG gets lighter only by cropping or by fewer pixels; a photograph gets much lighter as JPEG).
  See-through parts stay see-through in a PNG and become white in a JPEG.
- **The size is shown before you save.** "File size: 162 KB · 1200 × 900 pixels" is not an estimate: the
  file is made and its bytes are counted.
- **Keep the file under N KB or MB.** Type the largest size you can use and click **Make it fit**. A
  JPEG first lowers its quality (not below 55%) and only then gives up pixels; a PNG gives up pixels.
  It tells you what it chose, and says so when the size cannot be met.
- **Judge it before saving.** **Result** shows the picture exactly as it will be saved; click it to look
  closely.
- **Never a heavier copy.** When nothing was cropped or made smaller and a new copy would weigh more than
  the picture does now, the picture is kept as it is.
- **Not carried over.** Details stored inside a photograph (date, camera, place) are not copied into the
  new file. A photograph taken with the phone held sideways is saved upright. An animated picture gives
  its first frame. The result is a JPEG or a PNG; other kinds are not written.

The work is done in the browser tab; the picture is not sent anywhere, and the file you chose is never changed.

## Unlock PDF

**Unlock PDF** makes a copy of a password-protected PDF that opens without the password, so you can pass
it on. You type the password you were given; the copy is made in your browser tab.

1. Open the page and choose the PDF (or drop it there). A protected PDF you try to open on the Edit PDF page
   is handed to this page as well.
2. Type the password and press **Enter** (or click **Unlock**). **Show** lets you read what you typed.
3. **Download PDF** saves `<name>_unlocked.pdf`; **Open in the editor** opens it on the Edit PDF page.

What to know:

- **You need the password.** Only the password you type is tried. A forgotten password cannot be found
  here, and there is nothing in the editor that guesses one.
- **A PDF can carry two passwords.** One opens it. The other set limits on printing, copying or changing.
  The page removes what your password proves: with the password to open, the copy opens freely, and limits
  set under a different password stay in force (the page says so). Type that other password instead and
  the limits go too.
- **A PDF that opens freely but is limited** is unlocked only with the password that set the limits.
- **The pages are not touched.** Text, pictures, links and bookmarks are what they were; nothing is drawn
  again. The copy is checked before you get it: it must open without a password, have every page, and
  every part of the original (each page's content, picture, font, attachment) must be in it exactly as it
  was read with the password, or nothing is made.
- **A digitally signed PDF** no longer validates as signed once it is unlocked (a note says so): keep the
  original as well.
- **The password is not kept.** It is cleared from the page once it has worked, and neither it nor the PDF
  leaves the browser tab. The PDF is forgotten when you click Clear, choose another PDF or close the tab.
  The file you chose is never changed.
- **Not handled.** Protection that is not a password (a certificate, or rights managed by a company's
  server) is not removed. Whether you may pass on an unlocked copy is for you to judge.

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
   grain are the real ones. "The same style" is measured on the ink, not taken from a font name: a letter
   must be as heavy (stroke width within about 13%) and as tall as the letters it will stand beside, and
   where two lines have letters in common those letters must look alike. A bold total gets a bold 8, not the
   regular 8 two lines above it.
4. The result is written back into the scan picture itself (on a JPEG scan as small patches placed exactly
   over the edited letters, so the rest of the picture is not compressed a second time). Nothing outside the
   edited line changes: an edit that would not fit in its place is refused.

What the side panel tells you while you type:

- **Green**: every letter you typed exists on this page in that style. The result matches the rest of the page.
- **Grey note, "made as heavy as the letters beside it"**: the page has that letter, but only in another weight
  (a regular 8 for a bold total). The real letter is used and its strokes are made heavier or lighter, by a
  fraction of a pixel, until they measure what its new neighbours measure. How much heavier, wider and taller
  is learned from letters that the page prints in both weights, and the change is first tried on those: it is
  used only if they come out like the real ones. Otherwise the letter is simulated (next point).
- **Orange, "simulated"**: a letter is not printed anywhere on this page in that style (for example a bold Q).
  It is drawn from a font and blurred, tilted and grained to match. It can look slightly cleaner than the
  real letters, so check it at 300% zoom. In Chrome and Edge, **Use my installed fonts** lets the editor use
  the closest font on your computer; otherwise a built-in Helvetica, Times or Courier style is used.
- **Orange, "runs into"**: the new text is longer than the free space. Text does not reflow, so the edit
  is refused until it is shortened.

Lines shown in grey cannot be edited (hover or click for the reason): text that touches a ruled line, sits
under a stamp, could not be separated cleanly from the background, or was probably misread (the letter
shapes on the page do not look like the text that recognition reported, for example a 9 read as an 8).
One sign read wrongly (a currency sign the reader does not know, a bullet) does not lock a line whose letters
and digits were all read right: a grey note names it, and it stays exactly as printed unless you change it.

A PDF that holds only a picture of a page is handled this way too, even when the picture was made from a
digital document and looks perfectly sharp: there is no text in such a file to edit.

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

Headless images-to-PDF test (Bun), on pictures it makes up itself:

    bun tests/test-images.mjs

Headless compress-PDF test (Bun; it runs the same Python as the browser, on PDFs it makes up itself) and the
crop and make-it-fit arithmetic of Resize image:

    bun tests/test-shrink.mjs
    bun tests/test-resize.mjs
    bun tests/test-unlock.mjs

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
| `nav.js` | The bar on the left: shows one tool page at a time and keeps the others as they were (same file as the desktop version) |
| `sign.js` | Signatures: the dialog that makes one, and moving, resizing and turning it on the page (same file as the desktop version) |
| `images.js` | Images to PDF: the page (same file as the desktop version) |
| `imgpdf.js` | Images to PDF: reads the pictures, compresses them, makes the PDF and counts its size (runs in the browser) |
| `compress.js` | Compress PDF: the page (same file as the desktop version) |
| `scan/shrinkpdf.py` | Compress PDF: tidies the PDF, stores its pictures smaller and counts the size (same file as the desktop version) |
| `unlock.js` | Unlock PDF: the page (same file as the desktop version) |
| `unlockpdf.js` | Unlock PDF: tries the typed password, makes the unlocked copy and checks it (runs in the browser) |
| `resize.js` | Resize image: cropping, dimensions, quality and the file size, all in the browser (same file as the desktop version) |
| `scan/scancore.py` | Scanned pages: letter analysis and edit rebuilding (same file as the desktop version) |
| `scan/handcore.py` | Scanned pages: handwriting, edited from the writer's own words (same file as the desktop version) |
| `scan/scanpdf.py` / `scan/fontindex.py` | Scanned pages: finds the scan picture in the PDF and writes the edit back (same files as the desktop version) |
| `scan/scanweb.py` | Scanned pages and Compress PDF: entry points called from the browser |
| `lib/` | MuPDF.js 1.28.1 (WebAssembly PDF library) |
| `lib/pyodide/` | Pyodide 0.29.5 (Python in WebAssembly) with NumPy 2.2.5 and PyMuPDF 1.26.3 |
| `lib/tesseract/` | tesseract.js 7.0.0 and its English language data |
| `samples/` | Made-up test PDFs. Never commit real documents. |
| `tests/` | Headless tests: `test-engine.mjs` (ordinary PDFs), `test-scan.mjs` (scanned PDFs), `test-sign.mjs` (signatures), `test-hand.mjs` (handwriting), `test-unlock.mjs` (unlock PDF), `test-images.mjs` (images to PDF), `test-shrink.mjs` (compress PDF), `test-resize.mjs` (resize image) |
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
