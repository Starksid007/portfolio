// Headless check of the arithmetic behind "Resize image" (resize.js): the crop frame and "make it fit".
// The drawing itself needs a browser and is checked there.
//
//   bun tests/test-resize.mjs
import { shaped, moved, pulled, saved, fitUnder, QUALITIES, weight } from "../resize.js";

const fails = [];
function rand(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const r = rand(7), int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const inside = (c, W, H) => Number.isInteger(c.x) && Number.isInteger(c.y) && Number.isInteger(c.w) && Number.isInteger(c.h) && c.x >= 0 && c.y >= 0 && c.w >= 1 && c.h >= 1 && c.x + c.w <= W && c.y + c.h <= H;
const RATIOS = [null, 1, 4 / 3, 3 / 4, 16 / 9, 9 / 16, 200 / 230, 3.5];

// 1. the frame: always inside the picture, the far side stays, the shape is kept
let n = 0, out = 0, slid = 0, bent = 0, thin = 0;
for (let i = 0; i < 200000; i++) {
  const W = int(20, 6000), H = int(20, 6000), ratio = RATIOS[int(0, RATIOS.length - 1)];
  let c = { w: int(8, W), h: int(8, H) }; c.x = int(0, W - c.w); c.y = int(0, H - c.h);
  if (ratio) c = shaped(c, ratio);
  if (!inside(c, W, H)) { out++; continue; }
  let hx = int(-1, 1), hy = int(-1, 1); if (!hx && !hy) hx = 1;
  const p = pulled(c, hx, hy, int(-7000, 7000), int(-7000, 7000), W, H, ratio); n++;
  if (!inside(p, W, H)) out++;
  if (!ratio) {
    if ((hx >= 0 && p.x !== c.x) || (hx <= 0 && p.x + p.w !== c.x + c.w) || (hy >= 0 && p.y !== c.y) || (hy <= 0 && p.y + p.h !== c.y + c.h)) slid++;
    if (p.w < Math.min(8, c.w) || p.h < Math.min(8, c.h)) thin++;
  } else {
    if ((hx > 0 && p.x !== c.x) || (hx < 0 && p.x + p.w !== c.x + c.w) || (hy > 0 && p.y !== c.y) || (hy < 0 && p.y + p.h !== c.y + c.h)) slid++;
    if (Math.abs(p.w - p.h * ratio) > Math.max(1, ratio) + 0.5 && Math.abs(p.w / ratio - p.h) > Math.max(1, 1 / ratio) + 0.5) bent++;
  }
  const m = moved(c, int(-7000, 7000), int(-7000, 7000), W, H);
  if (!inside(m, W, H) || m.w !== c.w || m.h !== c.h) out++;
  const [sw, sh] = saved(p, r() * 1.5, ratio);
  if (sw > p.w || sw < 1 || sh < 1 || sh > p.h) out++;      // never a pixel more than the crop has
}
console.log(`   ${n} pulls of the crop frame: outside the picture ${out}, far side moved ${slid}, shape lost ${bent}, thinner than allowed ${thin}`);
if (out || slid || bent || thin) fails.push("the crop frame does not hold");
const exact = saved(shaped({ x: 0, y: 0, w: 3000, h: 4000 }, 200 / 230), 200 / shaped({ x: 0, y: 0, w: 3000, h: 4000 }, 200 / 230).w, 200 / 230);
console.log(`   a 200 : 230 shape, 200 pixels wide, is saved as ${exact.join(" × ")}`);
if (exact[0] !== 200 || exact[1] !== 230) fails.push("an exact size cannot be reached");

// 2. make it fit, against a file that weighs as files do: by its pixels and its quality
const cost = q => [1, 0.72, 0.55, 0.45, 0.38, 0.33, 0.27, 0.23, 0.2, 0.17, 0.14, 0.12][q];
let calls = 0, most = 0, wrong = 0, tried = 0;
for (let i = 0; i < 3000; i++) {
  const width = int(40, 6000), per = 0.05 + r() * 0.6, lossy = r() < 0.7;
  const size = (w, q) => Math.round(600 + per * w * w * 0.75 * (lossy ? cost(q) : 1));
  const max = Math.round(size(width, 0) * (0.001 + r() * 1.3));
  calls = 0;
  const got = await fitUnder(max, width, Math.min(16, width), lossy, (w, q) => { calls++; return size(w, q); });
  most = Math.max(most, calls); tried++;
  if (!got.ok) { if (size(Math.min(16, width), lossy ? QUALITIES.length - 1 : 0) <= max) wrong++; continue; }
  if (size(got.width, got.qi) > max) wrong++;                                              // it must fit
  if (got.qi > 0 && size(got.width, got.qi - 1) <= max) wrong++;                           // and no better quality at that width does
  if (got.width < width && size(width, lossy ? 7 : 0) <= max) wrong++;                     // pixels are given up only when quality alone was not enough
  if (got.width < width && size(Math.ceil(got.width * 1.03) + 1, lossy ? 5 : 0) <= max) wrong++;      // and no more of them than needed
}
console.log(`   ${tried} files made to fit: wrong answers ${wrong}; at most ${most} tries each`);
if (wrong || most > 30) fails.push("make it fit gives a wrong answer or tries too often");
console.log(`   sizes are told as ${[532, 182400, 999499, 999500, 4630000].map(weight).join(", ")}`);

console.log("RESULT: " + (fails.length ? "FAIL: " + fails.join("; ") : "PASS"));
process.exit(fails.length ? 1 : 0);
