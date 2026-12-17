/**
 * Tracing every pixel at once. The image is 32 x 32; the short box is at the
 * right with the camera in front of it.
 *
 *   The question     Why does one pass leave most pixels black, and how many
 *                    passes until it is a picture?
 *   What you change  You throw passes: "throw 1024 rays" sends one ray
 *                    through every pixel. You can start the rays at the lamp
 *                    instead.
 *   What you read    How many pixels this pass lit, and how many have been
 *                    lit by any pass so far, beside the average.
 *   What you inspect Point at a pixel in either picture: its ray from this
 *                    pass is picked out in the box, with what became of it
 *                    and in how many passes that pixel has had light.
 *
 * The flight is what a throw looks like; it is not operated. Every ray moves
 * at the same steady speed along its own path, so they do not land together:
 * there are no steps. Left alone the page throws passes itself, faster and
 * faster.
 *
 * What is drawn is where the rays are now, not where they have been: each
 * ray still going is a short streak. The exception is a ray that reaches the
 * lamp: at that moment its whole path lights up, the lamp glows, and its
 * pixel is recorded. When the pass is over only the recorded rays stay.
 *
 *   from the camera  Each pixel's ray leaves the eye through that pixel and
 *                    bounces. A ray that lands on the lamp turns the colour
 *                    of the light it brings back, and its pixel lights with
 *                    exactly that value. Every other pixel stays black.
 *   from the lamp    1024 rays leave the lamp instead. Every time one lands,
 *                    the point it lit is joined to the eye (if nothing is in
 *                    the way and it is inside the picture) and the pixel it
 *                    is seen through receives its light.
 *
 * Nothing is drawn by hand:
 *   - from the camera is plain unidirectional path tracing (BSDF sampling
 *     only), one sample per pixel, seeded pixelSeedKey(x, y, pass);
 *   - from the lamp is the bidirectional tracer restricted to its t = 1
 *     strategies (a light path joined straight to the eye), unweighted:
 *     light tracing. The lamp's own pixels cannot be reached that way, so
 *     they are filled by the s = 0, t = 2 strategy (looking straight at it).
 * Both stop after eight surfaces with no roulette, so both estimate the same
 * image.
 *
 * In "this pass" a value brighter than the screen can show is scaled down to
 * keep its hue; "average" is the true mean.
 *
 * Built from demos/pixel-bounce, light-bounce, one-sample, many-samples and
 * depth-terms. One pixel's path, slowly, with the light coming back along
 * it, is its own page: gallery/tracing-one-path.
 *
 * Query: ?paused starts with nothing thrown; ?from=lamp starts the rays at
 * the lamp; ?passes=n throws n passes at once; ?px=x,y points at a pixel.
 */
import { buildScene } from '@/core/scene/scene';
import { UnidirectionalPT } from '@/core/integrators/pt';
import { BDPT, type StrategyContribution } from '@/core/integrators/bdpt';
import { IndependentSampler } from '@/core/sampler/independent';
import { pixelSeedKey } from '@/core/sampler/sampler';
import { ArrayRecorder } from '@/trace/records';
import { segments, setSegments } from '@/viz/lines';
import { srgbEncode } from '@/render/film';
import { playButton, sep, chips, barLabel } from '../_shell/house';
import { createBoxPage, FilmView, sideLabel, place, textButton, fitHue } from '../_shell/box';

// --- Figure spec -------------------------------------------------------------
const RES = 32;
const N = RES * RES;
const MAX_HITS = 8;
const SPEED = 5; // how far a ray travels in a second, at the pace of the first pass (the box is 4 across)
const TAIL = 1.3; // length of the streak behind a ray still going
const FLASH = 0.6; // seconds a ray that has just reached the lamp is drawn heavy
const JOIN = 0.5; // seconds a lit point stays joined to the eye (from the lamp)
const TRAIL = 0.5; // opacity of the streaks
const HOLD = 1.0;
const ANIMATED = 4; // passes thrown by the page itself that are still drawn in flight
const MANUAL = 1.3; // pace of a pass thrown by hand
const PALE: [number, number, number] = [0.96, 0.94, 0.88]; // the pointed-at ray, carrying nothing
const CAP_PASSES = 1000; // it stops there until play is pressed again
const DARK: [number, number, number] = [0.42, 0.47, 0.52]; // a ray carrying nothing yet
const q = new URLSearchParams(location.search);

type Mode = 'camera' | 'lamp';

const page = createBoxPage({ res: RES, sideFrac: 0.3, sideMax: 400, sideFracNarrow: 0.3 });
const { desc, emissive, bar } = page;
const eye = page.frame.eye;

// --- Tracing a pass -------------------------------------------------------------
const scene = buildScene(desc, RES, RES);
const sampler = new IndependentSampler(0);
const fromCamera = new UnidirectionalPT({ maxBounces: MAX_HITS, rrStartDepth: 999, sampleNEE: false });
const sink = {
  items: [] as StrategyContribution[],
  add(c: StrategyContribution) {
    this.items.push(c);
  },
};
const fromLamp = new BDPT({
  maxBounces: MAX_HITS,
  rrStartDepth: 999,
  strategyFilms: sink,
  strategyFilter: (s, t) => t === 1 || (s === 0 && t === 2),
  unweighted: true,
});

interface Ray {
  /** From the camera: the pixel it went through. */
  px: number;
  /** Its points, 3 numbers each: where it starts, each surface it lands on, and for a ray that left the box a point outside. */
  p: Float32Array;
  /** Surfaces it lands on. */
  n: number;
  /** Segments drawn: n, or one more for a ray that left the box. */
  m: number;
  /** How far it has travelled at each point. */
  len: Float32Array;
  /** From the camera: it ended on the lamp and brought back `hue`. */
  lit: boolean;
  /** From the camera: one colour. From the lamp: one per segment. */
  hue: Float32Array;
  escaped: boolean;
  /** From the lamp: the landings the camera sees, by point index. */
  seen: { at: number; px: number; hue: [number, number, number] }[];
}
interface Arrival {
  /** How far its ray has travelled when it is recorded. */
  dist: number;
  px: number;
  rgb: readonly [number, number, number];
}
interface Pass {
  rays: Ray[];
  /** From the camera: each pixel's ray. */
  byPx: (Ray | null)[];
  /** In the order they happen. */
  arrivals: Arrival[];
  /** Arrivals recorded so far. */
  shown: number;
  /** When the first ray lands, and when the last one is done. */
  first: number;
  far: number;
  committed: boolean;
}

const unit = (r: number, g: number, b: number): [number, number, number] => {
  const m = Math.max(r, g, b);
  return m > 0 ? [r / m, g / m, b / m] : [0, 0, 0];
};

function tracePass(mode: Mode, index: number): Pass {
  const rays: Ray[] = [];
  const byPx: (Ray | null)[] = new Array(N).fill(null);
  const arrivals: Arrival[] = [];
  let far = 0;
  let first = Infinity;
  for (let y = 0; y < RES; y++) {
    for (let x = 0; x < RES; x++) {
      const key = pixelSeedKey(x, y, index);
      sampler.startPixelSample(key);
      const rec = new ArrayRecorder();
      rec.beginPath(key);
      sink.items.length = 0;
      const out = (mode === 'camera' ? fromCamera : fromLamp).sampleContributions([x, y], sampler, scene, rec);
      rec.endPath();
      const record = rec.records[0]!;
      let vs = mode === 'camera' ? record.vertices : record.lightVertices;
      if (vs.length === 0) continue;
      const hit = vs.findIndex((v, i) => i > 0 && v.primitiveName !== null && emissive.has(v.primitiveName));
      if (hit > 0) vs = vs.slice(0, hit + 1);
      const n = vs.length - 1;
      const last = vs[n]!;
      const escaped = hit < 0 && n < MAX_HITS && n > 0 && last.wiSampled !== null;
      const m = escaped ? n + 1 : n;
      const p = new Float32Array(3 * (m + 1));
      vs.forEach((v, i) => p.set(v.p, 3 * i));
      if (escaped) p.set([last.p[0] + 2.4 * last.wiSampled![0], last.p[1] + 2.4 * last.wiSampled![1], last.p[2] + 2.4 * last.wiSampled![2]], 3 * m);
      const len = new Float32Array(m + 1);
      for (let k = 1; k <= m; k++) len[k] = len[k - 1]! + Math.hypot(p[3 * k]! - p[3 * k - 3]!, p[3 * k + 1]! - p[3 * k - 2]!, p[3 * k + 2]! - p[3 * k - 1]!);
      const ray: Ray = { px: y * RES + x, p, n, m, len, lit: false, hue: new Float32Array(3), escaped, seen: [] };
      if (mode === 'camera') {
        const rgb: [number, number, number] = [0, 0, 0];
        for (const c of out) {
          rgb[0] += c.value.r;
          rgb[1] += c.value.g;
          rgb[2] += c.value.b;
        }
        if (hit > 0 && rgb[0] + rgb[1] + rgb[2] > 0) {
          ray.lit = true;
          ray.hue.set(fitHue(rgb[0], rgb[1], rgb[2]));
          arrivals.push({ dist: len[n]!, px: ray.px, rgb });
        }
        byPx[ray.px] = ray;
      } else {
        ray.hue = new Float32Array(3 * Math.max(1, n));
        for (let k = 1; k <= n; k++) ray.hue.set(unit(...vs[k]!.beta), 3 * (k - 1));
        for (const c of sink.items) {
          const u = c.unweighted;
          if (u.r + u.g + u.b <= 0) continue;
          const px = Math.min(RES - 1, Math.max(0, Math.floor(c.raster[1]))) * RES + Math.min(RES - 1, Math.max(0, Math.floor(c.raster[0])));
          const rgb = [u.r, u.g, u.b] as const;
          if (c.t === 1) {
            const at = c.s - 1; // the light path's point the eye is joined to
            if (at > n) continue;
            ray.seen.push({ at, px, hue: unit(u.r, u.g, u.b) });
            arrivals.push({ dist: len[at]!, px, rgb });
          } else {
            arrivals.push({ dist: 0, px, rgb });
          }
        }
      }
      far = Math.max(far, len[m]!);
      if (n > 0) first = Math.min(first, len[1]!);
      rays.push(ray);
    }
  }
  arrivals.sort((a, b) => a.dist - b.dist);
  return { rays, byPx, arrivals, shown: 0, first, far, committed: false };
}

// --- State ------------------------------------------------------------------------
let mode: Mode = q.get('from') === 'lamp' ? 'lamp' : 'camera';
/** The page throws the next pass itself. */
let auto = !q.has('paused');
/** Time is running: a pass is in flight, or the next one is due. */
let go = auto;
/** Passes the page has thrown itself since it was last set going. */
let reps = 0;
let capAt = CAP_PASSES;
let cur: Pass | null = null;
/** How far every ray of the current pass has travelled. */
let dist = 0;
let wait = 0.5;
/** Seconds since the pass ended. */
let rest = 0;
/** The lamp's glow: set when a ray reaches it, then it dies away. */
let glow = 0;
/** Only what the pass recorded is drawn, not where the rays are. */
let summary = false;
/** Rays still going. */
let live = 0;
let passes = 0;
/** Rays that reached the lamp / landings the camera saw, this pass so far. */
let found = 0;
const passImg = new Float32Array(N * 3);
const sumImg = new Float64Array(N * 3);
/** In how many passes each pixel received light. */
const litIn = new Uint16Array(N);
let filmsDirty = true;
/** The pixel pointed at: pinned by a click, or under the mouse. */
let pinned = -1;
let hover = -1;
const pointed = () => (hover >= 0 ? hover : pinned);

// --- The rays, drawn ------------------------------------------------------------------
const CAP = N * (MAX_HITS + 1);
const dark = segments({ width: 1.5, opacity: TRAIL, toneMapped: false }); // the streaks of the rays still going
const bright = segments({ width: 2.0, opacity: 0.8, toneMapped: false }); // rays that reached the lamp
const joins = segments({ width: 1.1, opacity: 0.4, toneMapped: false });
const pick = segments({ width: 3.6, opacity: 1, toneMapped: false }); // the pointed-at pixel's ray
for (const l of [dark, bright, joins, pick]) {
  l.material.transparent = true;
  l.material.depthWrite = false;
  page.paths.add(l);
}
pick.renderOrder = 5;
const buf = (cap = CAP) => ({ pos: new Float32Array(cap * 6), col: new Float32Array(cap * 6), n: 0, cap });
const A = buf();
const B = buf();
const J = buf();
const P = buf(4096);
type Buf = ReturnType<typeof buf>;
function push(b: Buf, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, g: number, bl: number): void {
  const o = b.n * 6;
  if (b.n >= b.cap) return;
  b.pos[o] = ax; b.pos[o + 1] = ay; b.pos[o + 2] = az;
  b.pos[o + 3] = bx; b.pos[o + 4] = by; b.pos[o + 5] = bz;
  b.col[o] = b.col[o + 3] = r;
  b.col[o + 1] = b.col[o + 4] = g;
  b.col[o + 2] = b.col[o + 5] = bl;
  b.n++;
}
/**
 * The stretch of a ray between two distances along it. `c` is one colour, or
 * with `perSeg` a colour for each segment.
 */
function span(b: Buf, r: Ray, d0: number, d1: number, c: ArrayLike<number>, perSeg = false): void {
  const L = r.len, p = r.p;
  if (d0 < 0) d0 = 0;
  if (d1 > L[r.m]!) d1 = L[r.m]!;
  if (d1 <= d0) return;
  for (let k = 1; k <= r.m; k++) {
    const l0 = L[k - 1]!, l1 = L[k]!;
    if (l1 <= d0 || l1 <= l0) continue;
    if (l0 >= d1) break;
    const s0 = (Math.max(d0, l0) - l0) / (l1 - l0);
    const s1 = (Math.min(d1, l1) - l0) / (l1 - l0);
    const o = 3 * (k - 1);
    const ax = p[o]!, ay = p[o + 1]!, az = p[o + 2]!;
    const dx = p[o + 3]! - ax, dy = p[o + 4]! - ay, dz = p[o + 5]! - az;
    const ci = perSeg ? 3 * Math.min(k - 1, Math.max(0, r.n - 1)) : 0;
    push(b, ax + dx * s0, ay + dy * s0, az + dz * s0, ax + dx * s1, ay + dy * s1, az + dz * s1, c[ci]!, c[ci + 1]!, c[ci + 2]!);
  }
}
const flush = (lines: typeof dark, b: Buf) => setSegments(lines, b.pos.subarray(0, b.n * 6), b.col.subarray(0, b.n * 6));
const join = (b: Buf, r: Ray, s: Ray['seen'][number]) => push(b, r.p[3 * s.at]!, r.p[3 * s.at + 1]!, r.p[3 * s.at + 2]!, eye.x, eye.y, eye.z, s.hue[0], s.hue[1], s.hue[2]);

/**
 * The pass as it is now. Rays still going are streaks; a ray that has reached
 * the lamp is its whole path, heavy for a moment. In `summary`, only what the
 * pass recorded.
 */
function drawRays(): void {
  A.n = B.n = J.n = 0;
  live = 0;
  // From the lamp, `joins` is the lines from lit points to the eye; from the
  // camera, the rays that have just reached the lamp, drawn heavy.
  joins.material.linewidth = mode === 'camera' ? 4 : 1.1;
  if (cur) {
    for (const r of cur.rays) {
      const end = r.len[r.n]!;
      if (!summary && dist < end) live++;
      if (mode === 'camera') {
        if (r.lit && (summary || dist >= end)) span(!summary && dist - end < FLASH * SPEED ? J : B, r, 0, end, r.hue);
        else if (!summary) span(A, r, dist - TAIL, dist, DARK);
      } else if (summary) {
        for (const s of r.seen) join(J, r, s);
      } else {
        span(A, r, dist - TAIL, dist, r.hue, true);
        for (const s of r.seen) {
          const d = dist - r.len[s.at]!;
          if (d >= 0 && d < JOIN * SPEED) join(J, r, s);
        }
      }
    }
  }
  flush(dark, A);
  flush(bright, B);
  flush(joins, J);
}

/**
 * The pointed-at pixel's part of the pass, drawn over the rest. From the
 * camera: its one ray, everything of it so far. From the lamp: every lit
 * point seen through it, with the light's path there and the line to the eye.
 */
function drawPick(): void {
  P.n = 0;
  const px = pointed();
  if (cur && px >= 0) {
    if (mode === 'camera') {
      const r = cur.byPx[px];
      if (r) {
        const end = r.len[r.n]!;
        if (r.lit && dist >= end) span(P, r, 0, end, r.hue);
        else span(P, r, 0, dist, PALE);
      }
    } else {
      for (const r of cur.rays) {
        let reach = -1;
        for (const s of r.seen) {
          if (s.px !== px || r.len[s.at]! > dist) continue;
          reach = Math.max(reach, s.at);
          join(P, r, s);
        }
        if (reach > 0) span(P, r, 0, r.len[reach]!, r.hue, true);
      }
    }
  }
  flush(pick, P);
}

// --- Throwing a pass --------------------------------------------------------------------
/** Record everything that has happened by now. */
function reveal(): void {
  if (!cur) return;
  const a = cur.arrivals;
  const from = cur.shown;
  while (cur.shown < a.length && a[cur.shown]!.dist <= dist) {
    const it = a[cur.shown++]!;
    const o = it.px * 3;
    passImg[o]! += it.rgb[0];
    passImg[o + 1]! += it.rgb[1];
    passImg[o + 2]! += it.rgb[2];
    found++;
  }
  if (cur.shown > from) {
    filmsDirty = true;
    if (mode === 'camera' && dist > 0) glow = 1;
  }
}

function startPass(): void {
  cur = tracePass(mode, passes);
  dist = 0;
  found = 0;
  summary = false;
  passImg.fill(0);
  reveal();
}

function commit(): void {
  if (!cur || cur.committed) return;
  cur.committed = true;
  for (let i = 0; i < N; i++) {
    const j = 3 * i;
    const r = passImg[j]!, g = passImg[j + 1]!, b = passImg[j + 2]!;
    sumImg[j]! += r;
    sumImg[j + 1]! += g;
    sumImg[j + 2]! += b;
    if (r + g + b > 0) litIn[i]!++;
  }
  passes++;
  rest = 0;
  filmsDirty = true;
}

/** The rest of the current pass, at once. */
function finishPass(): void {
  if (!cur || cur.committed) return;
  dist = cur.far + TAIL + 1;
  reveal();
  commit();
}

/** What happens when no pass is in flight and the wait is over. */
function next(): void {
  if (!auto) {
    go = false; // a pass thrown by hand is over: the page waits for the next throw
  } else if (passes >= capAt) {
    stop();
  } else {
    startPass();
    if (reps >= ANIMATED) {
      finishPass();
      summary = true;
      reps++;
      wait = Math.max(1 / 30, 0.25 * Math.pow(0.9, reps - ANIMATED));
    }
  }
}

/** One pass, thrown by hand. A pass still in flight is finished first. */
function throwOne(): void {
  auto = false;
  play.set(false);
  finishPass();
  startPass();
  go = true;
}

function stop(): void {
  auto = false;
  go = false;
  play.set(false);
}

function reset(): void {
  cur = null;
  dist = 0;
  found = 0;
  glow = 0;
  summary = false;
  passes = 0;
  reps = 0;
  capAt = CAP_PASSES;
  wait = 0.4;
  passImg.fill(0);
  sumImg.fill(0);
  litIn.fill(0);
  filmsDirty = true;
}

// --- Controls ------------------------------------------------------------------------------
const play = playButton(bar, auto, (p) => {
  auto = go = p;
  if (!p) return;
  reps = passes > 0 ? 1 : 0;
  capAt = passes + CAP_PASSES;
});
textButton(bar, `throw ${N} rays`, throwOne);
sep(bar);
barLabel(bar, 'rays start at');
chips<Mode>(bar, [{ value: 'camera', label: 'the camera' }, { value: 'lamp', label: 'the lamp' }], mode, (m) => {
  mode = m;
  reset();
});
sep(bar);
textButton(bar, 'start over', reset);

// --- The two images ---------------------------------------------------------------------------
const passFilm = new FilmView(RES, page);
const avgFilm = new FilmView(RES, page);
const passLabel = sideLabel(page);
const avgLabel = sideLabel(page);
const onPlane = page.showOnPlane(passFilm.image);

function point(): void {
  const px = pointed();
  const cell = px >= 0 ? ([px % RES, Math.floor(px / RES)] as const) : null;
  passFilm.mark(cell ? [cell] : []);
  avgFilm.mark(cell ? [cell] : []);
  page.setCell(cell);
}
for (const film of [passFilm, avgFilm]) {
  const at = (e: PointerEvent) => {
    const r = film.canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * RES);
    const y = Math.floor(((e.clientY - r.top) / r.height) * RES);
    return x >= 0 && y >= 0 && x < RES && y < RES ? y * RES + x : -1;
  };
  film.canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    hover = at(e);
    point();
  });
  film.canvas.addEventListener('pointerleave', () => {
    hover = -1;
    point();
  });
  // A click pins the pixel, so it stays pointed at through later passes; again lets go.
  film.onPick((x, y) => {
    const px = y * RES + x;
    pinned = pinned === px ? -1 : px;
    if (pinned < 0) hover = -1;
    point();
  });
}

page.onLayout((s, narrow, dpr) => {
  const lh = narrow ? 17 : 20;
  if (!narrow) {
    const f = Math.min(s.w, (s.h - 2 * lh - 20) / 2);
    const y0 = Math.max(0, (s.h - (2 * f + 2 * lh + 20)) / 2);
    const x0 = (s.w - f) / 2;
    place(passLabel, x0, y0);
    passFilm.place(x0, y0 + lh, f, dpr);
    place(avgLabel, x0, y0 + lh + f + 20);
    avgFilm.place(x0, y0 + 2 * lh + f + 20, f, dpr);
  } else {
    const f = Math.min((s.w - 12) / 2, s.h - lh);
    const x0 = (s.w - (2 * f + 12)) / 2;
    place(passLabel, x0, 0);
    passFilm.place(x0, lh, f, dpr);
    place(avgLabel, x0 + f + 12, 0);
    avgFilm.place(x0 + f + 12, lh, f, dpr);
  }
  filmsDirty = true;
});

const rgbaA = new Uint8ClampedArray(N * 4);
const rgbaB = new Uint8ClampedArray(N * 4);
function drawFilms(): void {
  if (!filmsDirty) return;
  filmsDirty = false;
  let litNow = 0;
  let litEver = 0;
  for (let i = 0; i < N; i++) {
    const j = i * 3;
    const pr = passImg[j]!, pg = passImg[j + 1]!, pb = passImg[j + 2]!;
    const sr = sumImg[j]!, sg = sumImg[j + 1]!, sb = sumImg[j + 2]!;
    if (pr + pg + pb > 0) litNow++;
    if (sr + sg + sb > 0) litEver++;
    const [hr, hg, hb] = fitHue(pr, pg, pb);
    const o = i * 4;
    rgbaA[o] = srgbEncode(hr); rgbaA[o + 1] = srgbEncode(hg); rgbaA[o + 2] = srgbEncode(hb); rgbaA[o + 3] = 255;
    const k = passes > 0 ? 1 / passes : 0;
    rgbaB[o] = srgbEncode(sr * k); rgbaB[o + 1] = srgbEncode(sg * k); rgbaB[o + 2] = srgbEncode(sb * k); rgbaB[o + 3] = 255;
  }
  passFilm.put(rgbaA);
  avgFilm.put(rgbaB);
  onPlane();
  const dot = ' <span class="dim">·</span> ';
  passLabel.innerHTML = cur ? `<b>${litNow}</b> pixels` : '';
  avgLabel.innerHTML = passes > 0 ? `<b>${passes}</b> pass${passes === 1 ? '' : 'es'}${dot}<b>${litEver}</b> pixels` : '';
}

const DOT = ' <span class="dim">·</span> ';
const times = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;

function describePass(): string {
  const cam = mode === 'camera';
  if (!cur) return '';
  if (auto && summary && reps > ANIMATED) return `<b>${passes}</b> passes`;
  const pass = `pass ${cur.committed ? passes : passes + 1}`;
  const got = cam ? 'reached the lamp' : 'lit points seen';
  if (cur.committed) return cam ? `${pass}${DOT}<b>${found}</b> of ${N} ${got}` : `${pass}${DOT}<b>${found}</b> ${got}`;
  if (dist < cur.first) return `${pass}${DOT}${N} rays`;
  return `${pass}${DOT}<b>${live}</b> bouncing${DOT}<b>${found}</b> ${got}`;
}

/** What became of the pointed-at pixel in this pass, and how often it has had light. */
function describePixel(): string {
  const px = pointed();
  if (px < 0 || !cur) return '';
  const tally = passes > 0 ? `${DOT}lit in <b>${litIn[px]}</b> of ${times(passes, 'pass')}` : '';
  let what: string;
  if (mode === 'camera') {
    const r = cur.byPx[px];
    if (!r) {
      what = 'met nothing';
    } else if (dist < r.len[r.n]!) {
      let landed = 0;
      while (landed < r.n && r.len[landed + 1]! <= dist) landed++;
      what = landed === 0 ? 'on its way' : `still going${DOT}${times(landed, 'bounce')}`;
    } else if (r.lit) what = r.n === 1 ? 'sees the lamp directly' : `reached the lamp${DOT}${times(r.n - 1, 'bounce')}`;
    else if (r.escaped) what = `left the box${DOT}${times(r.n, 'bounce')}`;
    else if (r.n >= MAX_HITS) what = `never reached the lamp${DOT}${MAX_HITS} bounces`;
    else what = `stopped${DOT}${times(r.n, 'bounce')}`;
  } else {
    let n = 0;
    for (const a of cur.arrivals) if (a.px === px && a.dist <= dist) n++;
    what = n > 0 ? `<b>${n}</b> lit ${n === 1 ? 'point' : 'points'} seen` : cur.committed ? 'nothing seen' : 'nothing seen yet';
  }
  return `${what}${tally}`;
}

// --- Loop ------------------------------------------------------------------------------------
/** Passes the page throws itself run faster and faster; one thrown by hand keeps a steady pace. */
const rate = () => (auto ? Math.min(8, 2 ** reps) : MANUAL);

let said = '';
page.start((dt) => {
  if (go && cur && !cur.committed) {
    dist += dt * rate() * SPEED;
    reveal();
    if (dist >= cur.far + TAIL) {
      commit();
      if (auto) reps++;
      wait = HOLD;
    }
  } else if (go) {
    wait -= dt * rate();
    if (wait <= 0) next();
  }
  rest += dt;
  glow *= Math.exp(-dt / 0.3);
  // When a pass is over, only what it recorded stays.
  if (cur && cur.committed && !summary && rest > 0.5) summary = true;
  drawRays();
  drawPick();
  // Everything dims behind a pointed-at ray.
  const dim = pointed() >= 0 ? 0.22 : 1;
  dark.material.opacity = TRAIL * dim;
  bright.material.opacity = 0.8 * dim;
  joins.material.opacity = (mode === 'camera' ? 1 : summary ? 0.1 : 0.4) * dim;
  page.pulseLamp(glow > 0.02 ? glow : 0);
  drawFilms();
  passFilm.draw();
  avgFilm.draw();
  const say = [describePixel(), describePass()].filter(Boolean).join('<br>');
  if (say !== said) page.caption.innerHTML = said = say;
});

// --- Opening state ---------------------------------------------------------------------------
const pre = Math.min(2000, Math.max(0, Number(q.get('passes')) || 0));
for (let i = 0; i < pre; i++) {
  startPass();
  finishPass();
}
if (pre > 0) {
  summary = true;
  reps = ANIMATED;
}
const px0 = (q.get('px') ?? '').split(',').map(Number);
if (px0.length === 2 && px0.every((v) => Number.isInteger(v) && v >= 0 && v < RES)) pinned = px0[1]! * RES + px0[0]!;
point();

(window as unknown as { __demo: unknown }).__demo = {
  get mode() { return mode; },
  get passes() { return passes; },
  get dist() { return dist; },
  get live() { return live; },
  get found() { return found; },
  get auto() { return auto; },
  get go() { return go; },
  get pointed() { return pointed(); },
  get rays() { return cur?.rays.length ?? 0; },
};
