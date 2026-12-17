/**
 * Tracing one path. The image is a 32 x 32 grid of pixels at the left; the
 * short box is at the right with the camera drawn in front of it. Click a
 * pixel and a path tracer's samples for that pixel are thrown one at a time:
 *
 *   - a ray leaves the eye through the pixel and bounces, segment by
 *     segment, until it lands on the lamp, leaves the box through its open
 *     front, or has hit eight surfaces;
 *   - if it reached the lamp, light comes back down the same path: it leaves
 *     the lamp in the lamp's colour and at each bounce is multiplied by
 *     exactly the factor the path tracer applied there. A row of squares
 *     above the caption keeps the colour the light had on each segment, from
 *     the lamp to the pixel, so the change at each bounce can be read even
 *     where the line in the box has gone dark;
 *   - what arrives is that path's value for the pixel. It goes into the
 *     grid of this pixel's paths (black if the path found no light), and the
 *     pixel shows the average of the paths so far.
 *
 * Nothing is drawn by hand. Every path is a real sample of plain
 * unidirectional path tracing (BSDF sampling only, no aiming at the lamp),
 * seeded pixelSeedKey(x, y, s) for s = 0, 1, 2, ...; most find nothing. The
 * colour on returning segment k is Le * beta_n / beta_k, shown relative to
 * the lamp's brightest channel (as demos/one-path). A path's square in the
 * grid is its value Le * beta_n scaled only when it would clip, so its hue
 * survives; the pixel is the true average of the values.
 *
 * Behind the pixels that have not been clicked, the finished image is shown
 * dimmed (256 paths per pixel aiming at the lamp, rendered in workers when
 * the page opens), so there is something to choose a pixel by.
 *
 * Built from demos/one-path (the path out and the light back) and
 * demos/pixel-samples (one pixel's paths as squares, and their average).
 *
 * Query: ?px=x,y opens on that pixel; ?paused starts paused.
 */
import * as THREE from 'three';
import { buildScene } from '@/core/scene/scene';
import { UnidirectionalPT } from '@/core/integrators/pt';
import { IndependentSampler } from '@/core/sampler/independent';
import { pixelSeedKey } from '@/core/sampler/sampler';
import { ArrayRecorder } from '@/trace/records';
import { polyline, setPolyline } from '@/viz/lines';
import { srgbEncode } from '@/render/film';
import { playButton, sep } from '../_shell/house';
import { PacedPool } from '../_shell/pool';
import { createBoxPage, FilmView, sideLabel, place, textButton, fitHue, BLANK } from '../_shell/box';

// --- Figure spec -------------------------------------------------------------
const RES = 32;
const MAX_HITS = 8; // surfaces a path may hit before it is given up
const SIDE = 10; // this pixel's paths are shown SIDE x SIDE
const COUNT = SIDE * SIDE;
const UNDERLAY = 0.3; // brightness of the finished image behind unclicked pixels
const REF_SPP = 256;
const ROUTE = 0x66727d; // a path before light travels it
// Seconds, at the pace of the first paths.
const GROW = 0.5;
const AT_VERTEX = 0.1;
const AT_LIGHT = 0.55;
const BACK = 0.55;
const TINT = 0.22;
const AT_PIXEL = 0.45;
const MISS_HOLD = 0.35;
const GAP = 0.4;
const KEEP = 2; // finished paths left in the box, dimmed
const q = new URLSearchParams(location.search);

const page = createBoxPage({ res: RES, sideFrac: 0.34, sideMax: 470, sideFracNarrow: 0.34 });
const { desc, emissive, Le, LeMax, bar } = page;

const css = document.createElement('style');
css.textContent = `
  .p-strip { display: flex; justify-content: center; align-items: center; gap: 5px; margin-bottom: 8px; font-size: 11px; }
  .p-strip i { width: 15px; height: 15px; border-radius: 2px; box-shadow: inset 0 0 0 1px rgba(124,139,150,0.5); }
  .p-strip span { margin: 0 3px; }
`;
document.head.append(css);

// --- Controls ------------------------------------------------------------------
let playing = !q.has('paused');
let stepOnce = false;
const play = playButton(bar, playing, (p) => {
  playing = p;
  if (p && shown >= COUNT && !current) restart(pixel);
});
const nextBtn = textButton(bar, 'next path', () => {
  playing = false;
  play.set(false);
  if (current) finish(current);
  if (shown >= COUNT) return;
  stepOnce = true;
});
sep(bar);
const allBtn = textButton(bar, 'all 100', () => {
  if (current) finish(current);
  while (shown < COUNT) record(trace(pixel[0], pixel[1], shown));
  current = null;
});

// --- Side area: the image, this pixel's paths, their average ---------------------
const film = new FilmView(RES, page);
const filmLabel = sideLabel(page);
const gridCanvas = document.createElement('canvas');
gridCanvas.style.cursor = 'default';
const avgCanvas = document.createElement('canvas');
avgCanvas.style.cursor = 'default';
page.side.append(gridCanvas, avgCanvas);
const gridLabel = sideLabel(page);
const avgLabel = sideLabel(page);
let gridDirty = true;
let filmDirty = true;

page.onLayout((s, narrow, dpr) => {
  const lh = narrow ? 17 : 20;
  let gx: number, gy: number, m: number, a: number;
  if (!narrow) {
    m = Math.min(s.w * 0.44, 178);
    const f = Math.min(s.w, s.h - 2 * lh - 22 - m - lh);
    const y0 = Math.max(0, (s.h - (lh + f + 22 + lh + m + lh)) / 2);
    const fx = (s.w - f) / 2;
    place(filmLabel, fx, y0);
    film.place(fx, y0 + lh, f, dpr);
    gx = fx;
    gy = y0 + lh + f + 22 + lh;
    a = Math.min(m * 0.56, f - m - 22);
    place(gridLabel, gx, gy - lh);
    place(avgLabel, gx + m + 22, gy + (m + a) / 2 + 6);
  } else {
    const f = Math.min(s.h - lh, s.w * 0.56);
    place(filmLabel, 0, 0);
    film.place(0, lh, f, dpr);
    const rw = s.w - f - 14;
    m = Math.min(rw * 0.64, f - lh - 2);
    a = Math.min(rw - m - 10, m * 0.62);
    gx = f + 14;
    gy = lh;
    place(gridLabel, gx, gy + m + 5);
    place(avgLabel, gx + m + 10, gy + (m + a) / 2 + 4);
  }
  for (const [c, x, y, size] of [[gridCanvas, gx, gy, m], [avgCanvas, gx + m + (narrow ? 10 : 22), gy + (m - a) / 2, a]] as const) {
    c.style.left = `${Math.round(x)}px`;
    c.style.top = `${Math.round(y)}px`;
    c.style.width = c.style.height = `${Math.floor(size)}px`;
    c.width = c.height = Math.round(Math.floor(size) * dpr);
  }
  gridDirty = filmDirty = true;
});

// --- The finished image, for the underlay ---------------------------------------
const cores = navigator.hardwareConcurrency || 4;
const pool = new PacedPool({ size: Math.max(1, Math.min(4, cores - 2)), width: RES, height: RES });
pool.cap = REF_SPP;
pool.onUpdate = () => (filmDirty = true);
pool.restart(desc, { name: 'nee', maxBounces: MAX_HITS });

// --- One pixel's paths -------------------------------------------------------------
const scene = buildScene(desc, RES, RES);
const sampler = new IndependentSampler(0);
const integrator = new UnidirectionalPT({ maxBounces: MAX_HITS, rrStartDepth: 999, sampleNEE: false });

interface Traced {
  index: number;
  /** Eye, then each surface hit; ends on the lamp if `lit`. */
  pts: THREE.Vector3[];
  betas: (readonly [number, number, number])[];
  lit: boolean;
  /** Where the stub of a ray that left the box ends, if it did. */
  escape: THREE.Vector3 | null;
  rgb: [number, number, number];
}

function trace(x: number, y: number, s: number): Traced {
  const key = pixelSeedKey(x, y, s);
  sampler.startPixelSample(key);
  const recorder = new ArrayRecorder();
  recorder.beginPath(key);
  const contributions = integrator.sampleContributions([x, y], sampler, scene, recorder);
  recorder.endPath();
  const rgb: [number, number, number] = [0, 0, 0];
  for (const c of contributions) {
    rgb[0] += c.value.r;
    rgb[1] += c.value.g;
    rgb[2] += c.value.b;
  }
  let vs = recorder.records[0]!.vertices;
  const hit = vs.findIndex((v, i) => i > 0 && v.primitiveName !== null && emissive.has(v.primitiveName));
  if (hit > 0) vs = vs.slice(0, hit + 1);
  const last = vs[vs.length - 1]!;
  const escaped = hit < 0 && vs.length - 1 < MAX_HITS && last.wiSampled !== null;
  return {
    index: s,
    pts: vs.map((v) => new THREE.Vector3(...v.p)),
    betas: vs.map((v) => v.beta),
    lit: hit > 0,
    escape: escaped ? new THREE.Vector3(...last.p).addScaledVector(new THREE.Vector3(...last.wiSampled!), 2.6) : null,
    rgb,
  };
}

/** Opening pixel: one whose first path reaches the lamp after two or three bounces, brightly. */
function openingPixel(): [number, number] {
  let best: [number, number] = [16, 22];
  let bestScore = 0;
  for (let y = 4; y < RES - 3; y += 2) {
    for (let x = 4; x < RES - 4; x += 2) {
      const t = trace(x, y, 0);
      if (!t.lit || t.pts.length < 4 || t.pts.length > 5) continue;
      const score = t.rgb[0] + t.rgb[1] + t.rgb[2];
      if (score > bestScore) [bestScore, best] = [score, [x, y]];
    }
  }
  return best;
}

// --- State ------------------------------------------------------------------------
let pixel: [number, number] = [16, 22];
/** Paths of the current pixel recorded so far (their squares are in the grid). */
let shown = 0;
const values: ([number, number, number] | null)[] = Array(COUNT).fill(null);
let litCount = 0;
/** Every pixel clicked so far: the sum of its paths' values and how many. */
const done = new Map<number, { sum: [number, number, number]; n: number }>();

function record(t: Traced): void {
  values[t.index] = t.rgb;
  if (t.lit) litCount++;
  shown = Math.max(shown, t.index + 1);
  const k = pixel[1] * RES + pixel[0];
  const d = done.get(k) ?? { sum: [0, 0, 0], n: 0 };
  for (let j = 0; j < 3; j++) d.sum[j]! += t.rgb[j]!;
  d.n++;
  done.set(k, d);
  gridDirty = filmDirty = true;
}

// --- A path in the box ---------------------------------------------------------------
interface Throw {
  traced: Traced;
  group: THREE.Group;
  n: number;
  segColor: THREE.Color[];
  out: ReturnType<typeof polyline>[];
  back: ReturnType<typeof polyline>[];
  dots: THREE.Mesh[];
  stub: ReturnType<typeof polyline> | null;
  outStart: number[];
  hitAt: number;
  backStart: number[];
  pixelAt: number;
  end: number;
  t: number;
  recorded: boolean;
}
let current: Throw | null = null;
let past: Throw[] = [];
let gap = 0;

function makeThrow(traced: Traced): Throw {
  const { pts, betas, lit } = traced;
  const n = pts.length - 1;
  const group = new THREE.Group();
  page.paths.add(group);
  const betaN = lit ? betas[n]! : ([0, 0, 0] as const);
  const segColor: THREE.Color[] = [new THREE.Color()];
  for (let k = 1; k <= n; k++) {
    const bk = betas[k]!;
    const ch = (i: 0 | 1 | 2) => (bk[i] > 0 ? betaN[i] / bk[i] : 0);
    segColor.push(new THREE.Color(Math.min(1, (Le.r / LeMax) * ch(0)), Math.min(1, (Le.g / LeMax) * ch(1)), Math.min(1, (Le.b / LeMax) * ch(2))));
  }
  const out: Throw['out'] = [];
  const back: Throw['back'] = [];
  const dots: THREE.Mesh[] = [];
  for (let k = 1; k <= n; k++) {
    const o = polyline([pts[k - 1]!, pts[k - 1]!], { color: ROUTE, width: 3.5 });
    const b = polyline([pts[k]!, pts[k]!], { color: 0xffffff, width: 8 });
    (b.material as THREE.Material & { color: THREE.Color }).color.copy(segColor[k]!);
    b.material.toneMapped = false;
    o.material.toneMapped = false;
    o.visible = b.visible = false;
    out.push(o);
    back.push(b);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 10), new THREE.MeshBasicMaterial({ color: ROUTE, toneMapped: false }));
    dot.position.copy(pts[k]!);
    dot.visible = false;
    dots.push(dot);
    group.add(o, b, dot);
  }
  let stub: Throw['stub'] = null;
  if (traced.escape) {
    stub = polyline([pts[n]!, pts[n]!], { color: ROUTE, width: 3.5, opacity: 0.99 });
    stub.material.toneMapped = false;
    stub.visible = false;
    group.add(stub);
  }
  const outStart: number[] = [0];
  let t = 0;
  for (let k = 1; k <= n; k++) {
    outStart[k] = t;
    t += GROW + (k < n ? AT_VERTEX : 0);
  }
  const hitAt = t;
  const backStart: number[] = [];
  if (lit) {
    t += AT_LIGHT;
    for (let k = n; k >= 1; k--) {
      backStart[k] = t;
      t += BACK + (k > 1 ? TINT : 0);
    }
  } else {
    for (let k = 1; k <= n; k++) backStart[k] = Infinity;
    t += (traced.escape ? GROW : 0) + MISS_HOLD;
  }
  const pixelAt = t;
  const end = pixelAt + (lit ? AT_PIXEL : 0);
  page.refreshLines();
  return { traced, group, n, segColor, out, back, dots, stub, outStart, hitAt, backStart, pixelAt, end, t: 0, recorded: false };
}

const ease = (u: number) => u * u * (3 - 2 * u);
const clamp01 = (u: number) => Math.min(1, Math.max(0, u));

function drawThrow(th: Throw): void {
  const { traced, out, back, dots, n, outStart, hitAt, backStart, t } = th;
  const { pts } = traced;
  for (let k = 1; k <= n; k++) {
    const u = ease(clamp01((t - outStart[k]!) / GROW));
    out[k - 1]!.visible = u > 0;
    if (u > 0) setPolyline(out[k - 1]!, [pts[k - 1]!, pts[k - 1]!.clone().lerp(pts[k]!, u)]);
    dots[k - 1]!.visible = u >= 1;
  }
  if (th.stub && traced.escape) {
    const u = ease(clamp01((t - hitAt) / GROW));
    th.stub.visible = u > 0;
    if (u > 0) setPolyline(th.stub, [pts[n]!, pts[n]!.clone().lerp(traced.escape, u)]);
    th.stub.material.opacity = 1 - 0.75 * u;
    th.stub.material.transparent = true;
  }
  page.pulseLamp(traced.lit && t >= hitAt && t < hitAt + AT_LIGHT ? Math.sin((Math.PI * (t - hitAt)) / AT_LIGHT) : 0);
  for (let k = n; k >= 1; k--) {
    const u = ease(clamp01((t - backStart[k]!) / BACK));
    back[k - 1]!.visible = u > 0;
    if (u > 0) {
      const front = pts[k]!.clone().lerp(pts[k - 1]!, u);
      setPolyline(back[k - 1]!, [pts[k]!, front]);
      out[k - 1]!.visible = u < 1;
      if (u < 1) setPolyline(out[k - 1]!, [pts[k - 1]!, front]);
    }
    if (k > 1) (dots[k - 2]!.material as THREE.MeshBasicMaterial).color.copy(u >= 1 ? th.segColor[k - 1]! : new THREE.Color(ROUTE));
  }
  if (n > 0) (dots[n - 1]!.material as THREE.MeshBasicMaterial).color.copy(traced.lit && t >= hitAt ? th.segColor[n]! : new THREE.Color(ROUTE));
}

function dim(th: Throw, k: number): void {
  th.group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (!m) return;
    m.transparent = true;
    m.opacity = k;
  });
}

function dispose(th: Throw): void {
  th.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    (mesh.material as THREE.Material | undefined)?.dispose();
  });
  page.paths.remove(th.group);
}

/** Jump a path to its end: drawn whole, recorded, moved to the dimmed past. */
function finish(th: Throw): void {
  th.t = th.end;
  drawThrow(th);
  if (!th.recorded) {
    th.recorded = true;
    record(th.traced);
  }
  page.pulseLamp(0);
  dim(th, 0.22);
  past.push(th);
  while (past.length > KEEP) dispose(past.shift()!);
  current = null;
  gap = GAP;
}

function restart(p: [number, number]): void {
  if (current) dispose(current);
  for (const th of past) dispose(th);
  past = [];
  current = null;
  pixel = p;
  shown = 0;
  litCount = 0;
  values.fill(null);
  done.delete(p[1] * RES + p[0]);
  gap = 0;
  page.setCell(p);
  film.mark([p]);
  gridDirty = filmDirty = true;
}

film.onPick((x, y) => {
  restart([x, y]);
  if (!playing) stepOnce = true;
});

/** Later paths run faster: the first few are for reading. */
const rate = (i: number) => Math.min(5, 1 + 0.3 * Math.max(0, i - 2));

/** The colour the light had on each segment, lamp first: filled in as it comes back. */
function strip(th: Throw): string {
  if (!th.traced.lit || (th === current && th.t < th.hitAt)) return '';
  let cells = '';
  for (let k = th.n; k >= 1; k--) {
    const c = th.segColor[k]!;
    const there = th !== current || th.t >= th.backStart[k]! + BACK * 0.5;
    cells += `<i${there ? ` style="background: rgb(${srgbEncode(c.r)},${srgbEncode(c.g)},${srgbEncode(c.b)})"` : ''}></i>`;
  }
  return `<div class="p-strip">${cells}</div>`;
}

function describe(): string {
  const th = current ?? past[past.length - 1];
  if (!th) return shown >= COUNT ? `${COUNT} paths` : '';
  const { traced } = th;
  const head = `path ${traced.index + 1} of ${COUNT}`;
  if (th === current && th.t < th.hitAt) return head;
  const b = traced.lit ? th.n - 1 : th.n;
  const bounces = `${b} bounce${b === 1 ? '' : 's'}`;
  if (traced.lit) return `${strip(th)}${head} <span class="dim">·</span> ${bounces} <span class="dim">·</span> reached the lamp`;
  if (traced.escape) return `${head} <span class="dim">·</span> ${bounces} <span class="dim">·</span> left the box`;
  return `${head} <span class="dim">·</span> ${MAX_HITS} bounces <span class="dim">·</span> never reached the lamp`;
}

// --- Drawing the image, the grid, the average ---------------------------------------
const rgba = new Uint8ClampedArray(RES * RES * 4);
function drawFilm(): void {
  if (!filmDirty) return;
  filmDirty = false;
  const have = pool.spp > 0;
  for (let y = 0; y < RES; y++) {
    for (let x = 0; x < RES; x++) {
      const o = (y * RES + x) * 4;
      const d = done.get(y * RES + x);
      let c: [number, number, number] | null = null;
      if (d) c = [d.sum[0] / d.n, d.sum[1] / d.n, d.sum[2] / d.n];
      else if (have) c = pool.merged.pixel(x, y).map((v) => v * UNDERLAY) as [number, number, number];
      rgba[o] = c ? srgbEncode(c[0]) : BLANK;
      rgba[o + 1] = c ? srgbEncode(c[1]) : BLANK;
      rgba[o + 2] = c ? srgbEncode(c[2]) : BLANK;
      rgba[o + 3] = 255;
    }
  }
  film.put(rgba);
}

function drawGrid(): void {
  if (!gridDirty) return;
  gridDirty = false;
  const g = gridCanvas.getContext('2d')!;
  const W = gridCanvas.width;
  const cs = W / SIDE;
  const inset = Math.max(1, Math.round(cs * 0.07));
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, W);
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < COUNT; i++) {
    const v = values[i];
    const x = Math.round((i % SIDE) * cs);
    const y = Math.round(Math.floor(i / SIDE) * cs);
    if (v) {
      const [r, gg, b] = fitHue(v[0], v[1], v[2]);
      g.fillStyle = `rgb(${srgbEncode(r)},${srgbEncode(gg)},${srgbEncode(b)})`;
      for (let j = 0; j < 3; j++) sum[j]! += v[j]!;
      n++;
    } else {
      g.fillStyle = `rgb(${BLANK},${BLANK},${BLANK})`;
    }
    g.fillRect(x + inset, y + inset, Math.round(cs) - 2 * inset, Math.round(cs) - 2 * inset);
    if (v && v[0] + v[1] + v[2] === 0) {
      // A path that found no light: black, but visibly a result.
      g.strokeStyle = 'rgba(124,139,150,0.35)';
      g.lineWidth = 1;
      g.strokeRect(x + inset + 0.5, y + inset + 0.5, Math.round(cs) - 2 * inset - 1, Math.round(cs) - 2 * inset - 1);
    }
  }
  const a = avgCanvas.getContext('2d')!;
  a.fillStyle = n ? `rgb(${srgbEncode(sum[0]! / n)},${srgbEncode(sum[1]! / n)},${srgbEncode(sum[2]! / n)})` : `rgb(${BLANK},${BLANK},${BLANK})`;
  a.fillRect(0, 0, avgCanvas.width, avgCanvas.height);
  gridLabel.innerHTML = n ? `<b>${n}</b> path${n === 1 ? '' : 's'} <span class="dim">·</span> <b>${litCount}</b> lit` : '';
}

// --- Loop ---------------------------------------------------------------------------
let said = '';
page.start((dt) => {
  pool.pump();
  if (pool.develop()) filmDirty = true;
  if (current) {
    current.t += dt * rate(current.traced.index);
    drawThrow(current);
    if (!current.recorded && current.t >= current.pixelAt) {
      current.recorded = true;
      record(current.traced);
    }
    if (current.t >= current.end) finish(current);
  } else if (shown < COUNT && (playing || stepOnce)) {
    gap -= dt * rate(shown);
    if (gap <= 0 || stepOnce) {
      stepOnce = false;
      current = makeThrow(trace(pixel[0], pixel[1], shown));
    }
  }
  nextBtn.disabled = allBtn.disabled = shown >= COUNT && !current;
  drawFilm();
  drawGrid();
  film.draw();
  const say = describe();
  if (say !== said) page.caption.innerHTML = said = say;
});

restart(q.has('px') ? (q.get('px')!.split(',').map(Number) as [number, number]) : openingPixel());

(window as unknown as { __demo: unknown }).__demo = {
  get pixel() { return pixel; },
  get shown() { return shown; },
  get lit() { return litCount; },
  get refSpp() { return pool.spp; },
};
