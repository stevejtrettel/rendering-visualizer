/**
 * One sample in each algorithm.
 *
 *   The question     What is one sample made of in each tracer, and what does
 *                    the extra work buy?
 *   What you change  The algorithm (path tracing; NEE, which also sends a shadow
 *                    ray at the lamp from every bounce; BDPT, which also walks
 *                    from the lamp and connects the two walks), the pixel (click the
 *                    image), and the sample: "next sample" traces one more.
 *   What you read    The sample's rays in the room, counted in the caption in
 *                    the rays' own colors; the color that sample gave (the
 *                    outlined square of the grid) beside the average of the
 *                    samples so far; and the image, in which every pixel has
 *                    had the same number of samples by the same tracer.
 *
 * Nothing replays by itself: a sample is drawn when it is asked for, and then
 * stays. Changing the tracer or the pixel keeps the sample count, so the same
 * pixel at the same count can be compared across the three.
 *
 * Nothing is drawn by hand. The rays are re-traced on the main thread with
 * the integrator the workers use, at the same seed keys (pixelSeedKey(x, y,
 * s), seed 0): square s of the grid is sample s of that pixel in the image.
 * For path tracing and NEE the grid's average is exactly the image's pixel.
 * BDPT also lands light-tracing paths on whatever pixel they reach, so its
 * image pixel also holds light from other pixels' samples.
 *
 * No legend: the caption's counts are written in the colors of the rays they
 * count (eye walk ochre, lamp walk blue, rays that got through green, blocked
 * ones rust).
 *
 * Rebuilt from gallery/rays-made-visible (which replayed samples on a loop on
 * a black plate, with a sentence caption and a legend) on the shared box page
 * of tracing-one-path. Roulette off, every walk capped at 8 bounces.
 *
 * Query: ?tracer=plain|nee|bdpt; ?px=x,y; ?sample=n (how many samples).
 */
import * as THREE from 'three';
import { buildScene } from '@/core/scene/scene';
import { IndependentSampler } from '@/core/sampler/independent';
import { pixelSeedKey } from '@/core/sampler/sampler';
import { ArrayRecorder, type PathRecord } from '@/trace/records';
import { buildSchedule, type PathSchedule, type ScheduleConfig } from '@/viz/path-schedule';
import { ConnectionFlash, pathElements, PATH_COLORS, type PathStyle } from '@/viz/path-elements';
import type { TimelineElement } from '@/viz/timeline';
import { srgbEncode } from '@/render/film';
import { css as hex } from '@/viz/style';
import { chips, sep } from '../_shell/house';
import { PacedPool } from '../_shell/pool';
import { makeIntegrator, ESTIMATOR_LABEL } from '../_shell/estimators';
import { createBoxPage, FilmView, sideLabel, place, textButton, fitHue, BLANK } from '../_shell/box';

// --- Figure spec -------------------------------------------------------------
const RES = 32;
const MAX_BOUNCES = 8;
const SIDE = 8; // this pixel's samples are shown SIDE x SIDE
const COUNT = SIDE * SIDE;
const JOIN_SPACING = 0.12; // seconds between one join and the next
const q = new URLSearchParams(location.search);

// The algorithms, under their standard names, the same on every page (Steve,
// 2026-12-05): path tracing, NEE (next event estimation), BDPT (bidirectional
// path tracing). The rays are "shadow rays" and "connections".
type Tracer = 'plain' | 'nee' | 'bdpt';
const TRACERS: Tracer[] = ['plain', 'nee', 'bdpt'];
const fromQuery = (v: string | null): Tracer => (TRACERS.includes(v as Tracer) ? (v as Tracer) : 'plain');

const page = createBoxPage({ res: RES, sideFrac: 0.34, sideMax: 470, sideFracNarrow: 0.34 });
const { desc, emissive, bar } = page;

// --- State ---------------------------------------------------------------------
let tracer: Tracer = fromQuery(q.get('tracer'));
let pixel: [number, number] = [16, 22];
/** How many samples this pixel (and every pixel of the image) has had. */
let count = Math.min(COUNT, Math.max(1, Number(q.get('sample')) || 1));

// --- Controls ------------------------------------------------------------------
chips(
  bar,
  TRACERS.map((t) => ({ value: t, label: ESTIMATOR_LABEL[t] })),
  tracer,
  (v) => {
    tracer = v;
    restartImage();
    show(false);
  },
);
sep(bar);
const nextBtn = textButton(bar, 'next sample', () => {
  if (count >= COUNT) return;
  count++;
  show(true);
});
const againBtn = textButton(bar, 'start over', () => {
  count = 1;
  restartImage();
  show(true);
});

// --- Side area: the image, this pixel's samples, their average -----------------
const film = new FilmView(RES, page);
const filmLabel = sideLabel(page);
const gridCanvas = document.createElement('canvas');
gridCanvas.style.cursor = 'default';
const avgCanvas = document.createElement('canvas');
avgCanvas.style.cursor = 'default';
page.side.append(gridCanvas, avgCanvas);
let gridDirty = true;

page.onLayout((s, narrow, dpr) => {
  const lh = narrow ? 17 : 20;
  let gx: number, gy: number, m: number, a: number;
  if (!narrow) {
    m = Math.min(s.w * 0.44, 178);
    const f = Math.min(s.w, s.h - lh - 22 - m);
    const y0 = Math.max(0, (s.h - (f + lh + 22 + m)) / 2);
    const fx = (s.w - f) / 2;
    film.place(fx, y0, f, dpr);
    place(filmLabel, fx, y0 + f + 5);
    gx = fx;
    gy = y0 + f + lh + 22;
    a = Math.min(m * 0.56, f - m - 22);
  } else {
    const f = Math.min(s.h - lh, s.w * 0.56);
    film.place(0, 0, f, dpr);
    place(filmLabel, 0, f + 4);
    const rw = s.w - f - 14;
    m = Math.min(rw * 0.64, f);
    a = Math.min(rw - m - 10, m * 0.62);
    gx = f + 14;
    gy = 0;
  }
  for (const [c, x, y, size] of [[gridCanvas, gx, gy, m], [avgCanvas, gx + m + (narrow ? 10 : 22), gy + (m - a) / 2, a]] as const) {
    c.style.left = `${Math.round(x)}px`;
    c.style.top = `${Math.round(y)}px`;
    c.style.width = c.style.height = `${Math.floor(size)}px`;
    c.width = c.height = Math.round(Math.floor(size) * dpr);
  }
  gridDirty = true;
});

// --- The image: every pixel, `count` samples, by this tracer ---------------------
const cores = navigator.hardwareConcurrency || 4;
const pool = new PacedPool({ size: Math.max(1, Math.min(4, cores - 2)), width: RES, height: RES });
function restartImage(): void {
  pool.cap = count;
  pool.restart(desc, { name: tracer, maxBounces: MAX_BOUNCES });
}

// --- One pixel's samples ---------------------------------------------------------
const scene = buildScene(desc, RES, RES);
const sampler = new IndependentSampler(0);
interface Traced {
  record: PathRecord;
  rgb: [number, number, number];
}
function trace(t: Tracer, x: number, y: number, s: number): Traced {
  const integrator = makeIntegrator({ name: t, maxBounces: MAX_BOUNCES })!;
  const key = pixelSeedKey(x, y, s);
  sampler.startPixelSample(key);
  const recorder = new ArrayRecorder();
  recorder.beginPath(key);
  const contributions = integrator.sampleContributions([x, y], sampler, scene, recorder);
  recorder.endPath();
  const rgb: [number, number, number] = [0, 0, 0];
  for (const c of contributions) {
    if (c.kind !== 'sample') continue;
    rgb[0] += c.value.r;
    rgb[1] += c.value.g;
    rgb[2] += c.value.b;
  }
  return { record: recorder.records[0]!, rgb };
}

/** Opening pixel: one whose first plain sample reaches the lamp after two or three bounces, brightly. */
function openingPixel(): [number, number] {
  let best: [number, number] = [16, 22];
  let bestScore = 0;
  for (let y = 4; y < RES - 3; y += 2) {
    for (let x = 4; x < RES - 4; x += 2) {
      const t = trace('plain', x, y, 0);
      const n = t.record.vertices.length;
      const score = t.rgb[0] + t.rgb[1] + t.rgb[2];
      if (score > bestScore && n >= 4 && n <= 5) [bestScore, best] = [score, [x, y]];
    }
  }
  return best;
}

// --- The sample in the room --------------------------------------------------------
interface Drawn {
  traced: Traced;
  group: THREE.Group;
  elements: TimelineElement[];
  duration: number;
}
const schedule: ScheduleConfig = { speed: 12, momentSeconds: 0.3, startTime: 0, escapeLength: 3 };
const style: PathStyle = { tier: 'lines', lineWidth: 4.5, tubeRadius: 0.02, resolution: page.lineRes };
let drawn: Drawn | null = null;
let clock = 0;
const values: ([number, number, number] | null)[] = Array(COUNT).fill(null);

function arrival(sch: PathSchedule, vertices: PathRecord['vertices'], p: readonly [number, number, number]): number {
  const idx = vertices.findIndex((v) => Math.abs(v.p[0] - p[0]) < 1e-9 && Math.abs(v.p[1] - p[1]) < 1e-9 && Math.abs(v.p[2] - p[2]) < 1e-9);
  if (idx <= 0) return 0;
  return sch.moments.find((m) => m.vertexIndex === idx)?.start ?? 0;
}

function draw(index: number): Drawn {
  const traced = trace(tracer, pixel[0], pixel[1], index);
  const { record } = traced;
  const group = new THREE.Group();
  page.paths.add(group);
  const elements: TimelineElement[] = [];
  const eye = buildSchedule(record, emissive, schedule, { vertices: record.vertices, role: 'camera' });
  elements.push(...pathElements(eye, record.vertices.map((v) => v.delta), style, group));
  let duration = eye.duration;
  if (tracer === 'bdpt') {
    let lamp: PathSchedule | null = null;
    if (record.lightVertices.length > 0) {
      lamp = buildSchedule(record, emissive, schedule, { vertices: record.lightVertices, role: 'light' });
      elements.push(...pathElements(lamp, record.lightVertices.map((v) => v.delta), { ...style, palette: 'light' }, group));
      duration = Math.max(duration, lamp.duration);
    }
    const timed = record.connections
      .map((c) => ({ c, time: Math.max(arrival(eye, record.vertices, c.from), lamp ? arrival(lamp, record.lightVertices, c.to) : 0) }))
      .sort((a, b) => a.time - b.time);
    let prev = -Infinity;
    for (const e of timed) {
      const at = Math.max(e.time, prev + JOIN_SPACING);
      prev = at;
      elements.push(new ConnectionFlash(e.c, at, style, group));
      duration = Math.max(duration, at + 0.5);
    }
  } else if (tracer === 'nee') duration += 0.5;
  page.refreshLines();
  return { traced, group, elements, duration };
}

function clear(): void {
  if (!drawn) return;
  for (const el of drawn.elements) el.dispose();
  page.paths.remove(drawn.group);
  drawn = null;
}

/** Show sample `count` of this pixel in the room (grown if `animate`), and fill the grid up to it. */
function show(animate: boolean): void {
  clear();
  values.fill(null);
  for (let s = 0; s < count - 1; s++) values[s] = trace(tracer, pixel[0], pixel[1], s).rgb;
  drawn = draw(count - 1);
  values[count - 1] = drawn.traced.rgb;
  clock = animate ? 0 : drawn.duration;
  pool.cap = count;
  pool.pump();
  page.setCell(pixel);
  film.mark([pixel]);
  gridDirty = true;
}

film.onPick((x, y) => {
  pixel = [x, y];
  show(true);
});

// --- The counts, in the rays' colors -------------------------------------------------
const ink = (c: number, s: string) => `<span style="color:${hex(c)}">${s}</span>`;
const DOT = ' <span class="dim">·</span> ';
const times = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
function describe(): string {
  if (!drawn) return '';
  const r = drawn.traced.record;
  const head = `sample ${count}`;
  const vs = r.vertices;
  const last = vs[vs.length - 1]!;
  const onLamp = vs.length > 1 && last.primitiveName !== null && emissive.has(last.primitiveName);
  const bounces = Math.max(0, vs.length - 1 - (onLamp ? 1 : 0));
  const eye = ink(PATH_COLORS.camera, times(bounces, 'bounce'));
  if (tracer === 'plain') {
    const end = onLamp ? 'reached the lamp' : last.wiSampled !== null && vs.length - 1 < MAX_BOUNCES ? 'left the box' : 'never reached the lamp';
    return `${head}${DOT}${eye}${DOT}${end}`;
  }
  if (tracer === 'nee') {
    const n = r.shadowRays.length;
    const blocked = r.shadowRays.filter((s) => s.occluded).length;
    return `${head}${DOT}${eye}${DOT}${ink(PATH_COLORS.connectionOk, times(n - blocked, 'shadow ray'))}${DOT}${ink(PATH_COLORS.connectionBlocked, `${blocked} blocked`)}`;
  }
  const lampBounces = Math.max(0, r.lightVertices.length - 1);
  const n = r.connections.length;
  const blocked = r.connections.filter((c) => c.occluded).length;
  return `${head}${DOT}${eye}${DOT}${ink(PATH_COLORS.light, times(lampBounces, 'bounce'))}${DOT}${ink(PATH_COLORS.connectionOk, times(n - blocked, 'connection'))}${DOT}${ink(PATH_COLORS.connectionBlocked, `${blocked} blocked`)}`;
}

// --- Drawing the grid and the average ----------------------------------------------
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
    const w = Math.round(cs) - 2 * inset;
    if (v) {
      const [r, gg, b] = fitHue(v[0], v[1], v[2]);
      g.fillStyle = `rgb(${srgbEncode(r)},${srgbEncode(gg)},${srgbEncode(b)})`;
      for (let j = 0; j < 3; j++) sum[j]! += v[j]!;
      n++;
    } else g.fillStyle = `rgb(${BLANK},${BLANK},${BLANK})`;
    g.fillRect(x + inset, y + inset, w, w);
    if (v && v[0] + v[1] + v[2] === 0) {
      // A sample that found no light: black, but visibly a result.
      g.strokeStyle = 'rgba(124,139,150,0.35)';
      g.lineWidth = 1;
      g.strokeRect(x + inset + 0.5, y + inset + 0.5, w - 1, w - 1);
    }
    if (i === count - 1) {
      // The sample in the room.
      g.strokeStyle = hex(PATH_COLORS.camera);
      g.lineWidth = Math.max(2, cs * 0.12);
      g.strokeRect(x + inset, y + inset, w, w);
    }
  }
  const a = avgCanvas.getContext('2d')!;
  a.fillStyle = n ? `rgb(${srgbEncode(sum[0]! / n)},${srgbEncode(sum[1]! / n)},${srgbEncode(sum[2]! / n)})` : `rgb(${BLANK},${BLANK},${BLANK})`;
  a.fillRect(0, 0, avgCanvas.width, avgCanvas.height);
}

// --- Loop ---------------------------------------------------------------------------
let said = '';
let label = '';
page.start((dt) => {
  pool.pump();
  const rgba = pool.develop();
  if (rgba) film.put(rgba);
  if (drawn) {
    clock = Math.min(drawn.duration, clock + dt);
    for (const el of drawn.elements) el.drawAt(clock);
  }
  nextBtn.disabled = count >= COUNT;
  againBtn.disabled = count <= 1;
  drawGrid();
  film.draw();
  const say = describe();
  if (say !== said) page.caption.innerHTML = said = say;
  const l = `<b>${pool.spp}</b> sample${pool.spp === 1 ? '' : 's'}`;
  if (l !== label) filmLabel.innerHTML = label = l;
});

pixel = q.has('px') ? (q.get('px')!.split(',').map(Number) as [number, number]) : openingPixel();
restartImage();
show(!q.has('sample'));

(window as unknown as { __demo: unknown }).__demo = {
  get tracer() { return tracer; },
  get pixel() { return pixel; },
  get count() { return count; },
  get spp() { return pool.spp; },
  get record() { return drawn?.traced.record; },
  get rgb() { return drawn?.traced.rgb; },
  get caption() { return page.caption.textContent; },
};
