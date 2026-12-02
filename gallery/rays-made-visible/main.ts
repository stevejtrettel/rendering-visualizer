/**
 * Rays made visible. A path tracer renders the short box, one sample per
 * pixel per pass, so the image builds up sample by sample. Click a pixel of
 * the image and its samples are replayed in the room, one after another:
 * the walk from the eye, every shadow ray (NEE), the light subpath and every
 * connection (BDPT). Each finished sample drops its colour into the grid
 * beside the image, and the big square is their average.
 *
 * Nothing is drawn by hand. The replayed paths are re-traced on the main
 * thread with the integrator the workers use, at the same seed keys
 * (pixelSeedKey(x, y, s), seed 0): sample s in the grid is sample s of that
 * pixel in the image. For plain PT and NEE the grid's average is exactly
 * the image's pixel over the same samples. BDPT also splats light-tracing
 * paths (t = 1) onto whatever pixel they land in, so its image pixel also
 * gets light from other pixels' samples that the grid does not show.
 *
 * Built from demos/one-path (the box, the eye, the image plane, click a
 * pixel), demos/pixel-samples (the grid and its average) and
 * demos/path-strategies (the PT / NEE / BDPT replay and its colour language).
 * Roulette off and every walk capped at 8 bounces, as there.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SCENES, emissiveNames } from '@/scenes/registry';
import { buildScene } from '@/core/scene/scene';
import { IndependentSampler } from '@/core/sampler/independent';
import { pixelSeedKey } from '@/core/sampler/sampler';
import { ArrayRecorder, type PathRecord } from '@/trace/records';
import { sceneToThree } from '@/viz/three-scene';
import { vizViewFor } from '@/viz/views';
import { styleShortBox, lampOutline } from '@/viz/short-box';
import { imagePlaneFrame } from '@/viz/image-plane';
import { cellOnPlane } from '@/viz/film-cell';
import { polyline, segments, setPolyline, setSegments, setLineResolution } from '@/viz/lines';
import { buildSchedule, type PathSchedule, type ScheduleConfig } from '@/viz/path-schedule';
import { ConnectionFlash, pathElements, PATH_COLORS, type PathStyle } from '@/viz/path-elements';
import type { TimelineElement } from '@/viz/timeline';
import { srgbEncode } from '@/render/film';
import { C, css } from '@/viz/style';
import { installHouseStyle, lookFromUrl, addBar, chips } from '../_shell/house';
import { PacedPool } from '../_shell/pool';
import { makeIntegrator, ESTIMATOR_LABEL, type EstimatorName } from '../_shell/estimators';

// --- Figure spec -------------------------------------------------------------
const SCENE = 'cornell-short' as const;
const RES = 48;
const MAX_BOUNCES = 8;
const MAX_SPP = 2048;
const SIDE = 8; // the grid of one pixel's samples is SIDE x SIDE
const GRID_N = SIDE * SIDE;
const PLANE_DISTANCE = 3;
const FAR = 9.5;
const KEEP = 4; // finished samples left in the room, dimmed
const PAST_DIM = 0.28;
const GAP = 0.45; // seconds between samples
const LOOP_HOLD = 3;
const CONNECTION_SPACING = 0.12;
const BLANK = 22;
const q = new URLSearchParams(location.search);
type Strategy = Extract<EstimatorName, 'plain' | 'nee' | 'bdpt'>;
const STRATEGIES: Strategy[] = ['plain', 'nee', 'bdpt'];
const STRATEGY_CAPTION: Record<Strategy, string> = {
  plain: 'Plain path tracing: bounce until the lamp is hit by luck.',
  nee: 'NEE: at every bounce, also aim a shadow ray at the lamp.',
  bdpt: 'BDPT: a second walk starts at the lamp, and the two are joined.',
};

// --- Page ----------------------------------------------------------------------
const look = lookFromUrl();
installHouseStyle(look);
const bar = addBar();
let strategy: Strategy = STRATEGIES.includes(q.get('strategy') as Strategy) ? (q.get('strategy') as Strategy) : 'plain';
chips(
  bar,
  STRATEGIES.map((s) => ({ value: s, label: s === 'plain' ? 'plain PT' : ESTIMATOR_LABEL[s] })),
  strategy,
  (v) => {
    strategy = v;
    restartFilm();
    restartReplay();
  },
);

const plate = document.createElement('div');
plate.className = 'g-plate';
document.body.append(plate);
const roomCanvas = document.createElement('canvas');
roomCanvas.style.cssText = 'position:absolute; display:block; touch-action:none; cursor:grab;';
plate.append(roomCanvas);
const text = (cls = '', style = '') => {
  const d = document.createElement('div');
  d.className = `g-plate-text ${cls}`;
  d.style.cssText = `position:absolute; pointer-events:none; ${style}`;
  plate.append(d);
  return d;
};
const roomCaption = text('', 'text-align:center; font-style:italic;');
const legend = text('g-plate-dim', 'font: 400 12px/1.4 "IBM Plex Sans", sans-serif; white-space:nowrap;');
const strategyLine = text('g-plate-dim', 'font-style:italic;');
const filmCanvas = document.createElement('canvas');
filmCanvas.style.cssText = 'position:absolute; cursor:crosshair; touch-action:manipulation;';
plate.append(filmCanvas);
const filmLabel = text('g-plate-dim');
const gridCanvas = document.createElement('canvas');
gridCanvas.style.cssText = 'position:absolute;';
plate.append(gridCanvas);
const gridLabel = text('g-plate-dim');
const avgCanvas = document.createElement('canvas');
avgCanvas.style.cssText = 'position:absolute; outline:2px solid ' + css(C.ochre) + '; outline-offset:2px;';
plate.append(avgCanvas);
const avgLabel = text('g-plate-dim');

// --- Three ---------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas: roomCanvas, antialias: true });
renderer.setClearColor(0x000000, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const world = new THREE.Scene();
world.background = new THREE.Color(0x000000);
const camera = new THREE.PerspectiveCamera(36, 1.5, 0.05, 200);
const controls = new OrbitControls(camera, roomCanvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 6;
controls.maxDistance = 30;
// Keep the view through the open front of the box.
controls.minAzimuthAngle = -1.0;
controls.maxAzimuthAngle = 1.0;
controls.maxPolarAngle = Math.PI * 0.62;
const desc = SCENES[SCENE];
const emissive = emissiveNames(desc);
const view = vizViewFor(SCENE);
const target = new THREE.Vector3(0, 2.0, 3.0);
const eye0 = new THREE.Vector3(...view.eye);
controls.target.copy(target);

const sceneGroup = sceneToThree(desc);
world.add(sceneGroup);
styleShortBox(renderer, world, sceneGroup, desc);
world.add(lampOutline(desc, 3));

// The camera's eye, image plane and frustum (as one-path).
const frame = imagePlaneFrame(desc.camera, PLANE_DISTANCE);
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) =>
  frame.center.clone().addScaledVector(frame.right, x! * frame.halfW).addScaledVector(frame.up, y! * frame.halfH),
);
const eyeDot = new THREE.Mesh(new THREE.SphereGeometry(0.07, 20, 12), new THREE.MeshBasicMaterial({ color: C.bone, toneMapped: false }));
eyeDot.position.copy(frame.eye);
const planeOutline = polyline([...corners, corners[0]!], { color: C.bone, width: 2.5 });
const solid = (n: number, hex: number) => {
  const c = new THREE.Color(hex);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 3) c.toArray(out, i);
  return out;
};
const toPlane = segments({ width: 1.5, opacity: 0.7 });
const beyond = segments({ width: 1.2, opacity: 0.22 });
{
  const near: number[] = [];
  const far: number[] = [];
  for (const c of corners) {
    const f = frame.eye.clone().add(c.clone().sub(frame.eye).multiplyScalar(FAR / PLANE_DISTANCE));
    near.push(frame.eye.x, frame.eye.y, frame.eye.z, c.x, c.y, c.z);
    far.push(c.x, c.y, c.z, f.x, f.y, f.z);
  }
  setSegments(toPlane, new Float32Array(near), solid(near.length, C.bone));
  setSegments(beyond, new Float32Array(far), solid(far.length, C.bone));
}
// The plane's pixel grid, faint, every fourth line.
const planeGrid = segments({ width: 1, opacity: 0.25 });
{
  const pos: number[] = [];
  for (let i = 0; i <= RES; i += 4) {
    const f = -1 + (2 * i) / RES;
    const a = frame.center.clone().addScaledVector(frame.right, f * frame.halfW);
    const b = frame.center.clone().addScaledVector(frame.up, f * frame.halfH);
    const a0 = a.clone().addScaledVector(frame.up, -frame.halfH);
    const a1 = a.clone().addScaledVector(frame.up, frame.halfH);
    const b0 = b.clone().addScaledVector(frame.right, -frame.halfW);
    const b1 = b.clone().addScaledVector(frame.right, frame.halfW);
    pos.push(a0.x, a0.y, a0.z, a1.x, a1.y, a1.z, b0.x, b0.y, b0.z, b1.x, b1.y, b1.z);
  }
  setSegments(planeGrid, new Float32Array(pos), solid(pos.length, C.slate));
}
const cellLine = polyline(Array.from({ length: 5 }, () => [0, 0, 0] as [number, number, number]), { color: C.ochre, width: 4 });
world.add(eyeDot, planeOutline, toPlane, beyond, planeGrid, cellLine);
const pathsRoot = new THREE.Group();
world.add(pathsRoot);

// --- Layout --------------------------------------------------------------------
let roomAspect = 1.5;
let filmBox = { x: 0, y: 0, s: 100 };
let filmDirty = true;
let gridDirty = true;
const lineRes = new THREE.Vector2(1920, 1080);
function refreshLineResolution(): void {
  pathsRoot.traverse((o) => {
    const m = (o as THREE.Mesh).material as { resolution?: THREE.Vector2 } | undefined;
    m?.resolution?.copy(lineRes);
  });
}

function layout(): void {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const narrow = W <= 720;
  const top = narrow ? 14 : 22;
  const barTop = bar.getBoundingClientRect().top;
  const bottom = (barTop > 0 ? barTop : H - 70) - (narrow ? 10 : 16);
  const side = narrow ? 12 : 28;
  const pw = W - 2 * side;
  const ph = Math.max(240, bottom - top);
  plate.style.left = `${side}px`;
  plate.style.top = `${top}px`;
  plate.style.width = `${pw}px`;
  plate.style.height = `${ph}px`;
  const pad = narrow ? 12 : 22;
  const place = (el: HTMLElement, x: number, y: number, w?: number, h?: number) => {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    if (w !== undefined) el.style.width = `${w}px`;
    if (h !== undefined) el.style.height = `${h}px`;
  };
  const labelH = narrow ? 20 : 24;
  const fs = narrow ? '14px' : '16px';
  for (const el of [filmLabel, gridLabel, avgLabel, roomCaption, strategyLine]) el.style.fontSize = fs;

  let room: { x: number; y: number; w: number; h: number };
  if (!narrow) {
    // Room at the left; image, grid and average in a column at the right.
    const colW = Math.min(340, Math.max(200, pw * 0.27));
    const fsz = Math.min(colW, (ph - 2 * pad - 2 * labelH - 28) * 0.58);
    const gsz = Math.min(fsz * 0.7, colW * 0.6);
    const asz = Math.min(gsz * 0.62, colW - gsz - 16);
    const cx = pw - pad - colW;
    let y = pad + Math.max(0, (ph - 2 * pad - (fsz + gsz + 2 * labelH + 28 + labelH)) / 2);
    place(filmLabel, cx, y);
    y += labelH;
    filmBox = { x: cx + (colW - fsz) / 2, y, s: fsz };
    y += fsz + 28;
    place(gridLabel, cx, y);
    y += labelH;
    place(gridCanvas, cx, y, gsz, gsz);
    place(avgCanvas, cx + gsz + 16 + Math.max(0, (colW - gsz - 16 - asz) / 2), y + (gsz - asz) / 2, asz, asz);
    place(avgLabel, cx + gsz + 16, y + (gsz + asz) / 2 + 8);
    avgLabel.style.width = `${colW - gsz - 16}px`;
    avgLabel.style.textAlign = 'center';
    filmLabel.style.width = gridLabel.style.width = `${colW}px`;
    room = { x: 0, y: 0, w: cx - pad, h: ph };
  } else {
    // Phone: image and grid in a row on top, the room below.
    const colW = (pw - 3 * pad) / 2;
    const fsz = Math.min(colW, ph * 0.3);
    place(filmLabel, pad, pad);
    filmLabel.style.width = `${colW}px`;
    filmBox = { x: pad + (colW - fsz) / 2, y: pad + labelH, s: fsz };
    const gsz = fsz * 0.68;
    const asz = fsz - gsz - 8;
    const gx = 2 * pad + colW;
    place(gridLabel, gx, pad);
    gridLabel.style.width = `${colW}px`;
    place(gridCanvas, gx, pad + labelH, gsz, gsz);
    place(avgCanvas, gx + gsz + 8, pad + labelH + (gsz - asz) / 2, asz, asz);
    place(avgLabel, gx, pad + labelH + gsz + 4);
    avgLabel.style.width = `${colW}px`;
    avgLabel.style.textAlign = 'right';
    const ry = pad + labelH + fsz + 10;
    room = { x: 0, y: ry, w: pw, h: ph - ry };
  }
  place(filmCanvas, filmBox.x, filmBox.y, filmBox.s, filmBox.s);
  place(roomCanvas, room.x, room.y, room.w, room.h);
  place(strategyLine, room.x + pad, room.y + (narrow ? 4 : pad - 4));
  strategyLine.style.width = `${room.w - 2 * pad}px`;
  place(roomCaption, room.x, room.y + room.h - (narrow ? 50 : 62));
  roomCaption.style.width = `${room.w}px`;
  place(legend, room.x + pad, room.y + room.h - (narrow ? 24 : 30));
  legend.style.width = `${room.w - 2 * pad}px`;
  legend.style.textAlign = 'center';
  legend.style.whiteSpace = narrow ? 'normal' : 'nowrap';

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(room.w, room.h, false);
  roomAspect = room.w / room.h;
  camera.aspect = roomAspect;
  camera.updateProjectionMatrix();
  // Line widths are authored for a 1080-high frame: keep their weight
  // against the picture's height.
  lineRes.set(1080 * roomAspect, 1080);
  setLineResolution(lineRes.x, lineRes.y);
  refreshLineResolution();
  for (const c of [filmCanvas, gridCanvas, avgCanvas]) {
    const r = parseFloat(c.style.width);
    c.width = Math.round(r * dpr);
    c.height = Math.round(r * dpr);
  }
  filmDirty = gridDirty = true;
}

// --- The image ------------------------------------------------------------------
const cores = navigator.hardwareConcurrency || 4;
const pool = new PacedPool({ size: Math.max(1, Math.min(4, cores - 2)), width: RES, height: RES });
const filmImage = document.createElement('canvas');
filmImage.width = filmImage.height = RES;
const filmCtx = filmImage.getContext('2d')!;
let filmClock = 0;
function restartFilm(): void {
  filmClock = 0;
  filmCtx.fillStyle = `rgb(${BLANK},${BLANK},${BLANK})`;
  filmCtx.fillRect(0, 0, RES, RES);
  pool.cap = 1;
  pool.restart(desc, { name: strategy, maxBounces: MAX_BOUNCES });
  filmDirty = true;
}
/** Samples per pixel allowed by now: slowly at first, then doubling. */
function filmCap(t: number): number {
  if (t < 4) return 1 + Math.floor(t * 2); // 1 .. 8, two a second
  return Math.min(MAX_SPP, Math.floor(8 * Math.pow(2, (t - 4) / 1.6)));
}

// --- One pixel's samples -----------------------------------------------------------
let pixel: [number, number] = [24, 30];
const traceScene = buildScene(desc, RES, RES);
const sampler = new IndependentSampler(0);
interface Traced {
  record: PathRecord;
  rgb: [number, number, number];
}
function trace(strat: Strategy, x: number, y: number, s: number): Traced {
  const integrator = makeIntegrator({ name: strat, maxBounces: MAX_BOUNCES })!;
  const key = pixelSeedKey(x, y, s);
  sampler.startPixelSample(key);
  const recorder = new ArrayRecorder();
  recorder.beginPath(key);
  const contributions = integrator.sampleContributions([x, y], sampler, traceScene, recorder);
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

/** Opening pixel: one where plain PT's first samples find the lamp after a bounce or two. */
function openingPixel(): [number, number] {
  let best: [number, number] = [24, 30];
  let bestScore = -1;
  for (let y = 6; y < RES - 4; y += 3) {
    for (let x = 6; x < RES - 6; x += 3) {
      let score = 0;
      for (let s = 0; s < 6; s++) {
        const t = trace('plain', x, y, s);
        const vs = t.record.vertices;
        if (vs[1]?.primitiveName && emissive.has(vs[1].primitiveName)) {
          score = -99; // looking straight at the lamp
          break;
        }
        const lit = t.rgb[0] + t.rgb[1] + t.rgb[2] > 0;
        if (lit) score += s === 0 && vs.length >= 4 ? 3 : 1;
      }
      if (score > bestScore) [bestScore, best] = [score, [x, y]];
    }
  }
  return best;
}

// --- The replay -------------------------------------------------------------------
interface Attempt {
  index: number;
  traced: Traced;
  group: THREE.Group;
  elements: TimelineElement[];
  duration: number;
  base: { material: THREE.Material; opacity: number; transparent: boolean }[];
  done: boolean;
}
const schedule: ScheduleConfig = { speed: 12, momentSeconds: 0.3, startTime: 0, escapeLength: 3 };
const style: PathStyle = { tier: 'lines', lineWidth: 4.5, tubeRadius: 0.02, resolution: lineRes };
let attempts: Attempt[] = [];
let current: Attempt | null = null;
let localT = 0;
let nextIndex = 0;
let holdUntil = 0;
const values: ([number, number, number] | null)[] = Array(GRID_N).fill(null);

function arrivalTime(sch: PathSchedule, vertices: PathRecord['vertices'], p: readonly [number, number, number]): number {
  const idx = vertices.findIndex((v) => Math.abs(v.p[0] - p[0]) < 1e-9 && Math.abs(v.p[1] - p[1]) < 1e-9 && Math.abs(v.p[2] - p[2]) < 1e-9);
  if (idx <= 0) return 0;
  return sch.moments.find((m) => m.vertexIndex === idx)?.start ?? 0;
}

function makeAttempt(index: number): Attempt {
  const traced = trace(strategy, pixel[0], pixel[1], index);
  const { record } = traced;
  const group = new THREE.Group();
  pathsRoot.add(group);
  const elements: TimelineElement[] = [];
  const cam = buildSchedule(record, emissive, schedule, { vertices: record.vertices, role: 'camera' });
  elements.push(...pathElements(cam, record.vertices.map((v) => v.delta), style, group));
  let duration = cam.duration;
  if (strategy === 'bdpt') {
    let light: PathSchedule | null = null;
    if (record.lightVertices.length > 0) {
      light = buildSchedule(record, emissive, schedule, { vertices: record.lightVertices, role: 'light' });
      elements.push(...pathElements(light, record.lightVertices.map((v) => v.delta), { ...style, palette: 'light' }, group));
      duration = Math.max(duration, light.duration);
    }
    const timed = record.connections
      .map((c) => ({ c, time: Math.max(arrivalTime(cam, record.vertices, c.from), light ? arrivalTime(light, record.lightVertices, c.to) : 0) }))
      .sort((a, b) => a.time - b.time);
    let prev = -Infinity;
    for (const e of timed) {
      const at = Math.max(e.time, prev + CONNECTION_SPACING);
      prev = at;
      elements.push(new ConnectionFlash(e.c, at, style, group));
      duration = Math.max(duration, at + 1.2);
    }
  }
  const base: Attempt['base'] = [];
  const seen = new Set<THREE.Material>();
  group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
      if (seen.has(mat)) continue;
      seen.add(mat);
      base.push({ material: mat, opacity: mat.opacity, transparent: mat.transparent });
    }
  });
  refreshLineResolution();
  return { index, traced, group, elements, duration, base, done: false };
}

function dispose(a: Attempt): void {
  for (const el of a.elements) el.dispose();
  pathsRoot.remove(a.group);
}

function restartReplay(): void {
  for (const a of attempts) dispose(a);
  attempts = [];
  values.fill(null);
  nextIndex = 0;
  localT = 0;
  holdUntil = 0;
  current = makeAttempt(nextIndex++);
  attempts.push(current);
  setPolyline(cellLine, cellOnPlane(desc.camera, PLANE_DISTANCE, RES, pixel[0], pixel[1]));
  gridDirty = filmDirty = true;
  strategyLine.textContent = STRATEGY_CAPTION[strategy];
  legend.innerHTML = legendFor(strategy);
}

const swatch = (hex: number, label: string) =>
  `<span style="display:inline-block;white-space:nowrap"><span style="display:inline-block;width:16px;height:3px;border-radius:2px;background:${css(hex)};vertical-align:middle;margin:0 6px 2px 14px"></span>${label}</span>`;
function legendFor(s: Strategy): string {
  const parts = [swatch(PATH_COLORS.camera, 'path from the eye')];
  if (s === 'nee') parts.push(swatch(PATH_COLORS.connectionOk, 'shadow ray reaches the lamp'), swatch(PATH_COLORS.connectionBlocked, 'blocked'));
  if (s === 'bdpt') parts.push(swatch(PATH_COLORS.light, 'path from the lamp'), swatch(PATH_COLORS.connectionOk, 'connection'), swatch(PATH_COLORS.connectionBlocked, 'blocked'));
  return parts.join('');
}

/** Playback runs faster as the samples pile up: the first few are for reading. */
const rate = (i: number) => Math.min(5, 1 + 0.35 * Math.max(0, i - 2));

function describe(a: Attempt): string {
  const r = a.traced.record;
  const lit = a.traced.rgb.some((v) => v > 0);
  const b = r.vertices.length - 1;
  const bounces = (n: number) => `${n} bounce${n === 1 ? '' : 's'}`;
  const head = `sample ${a.index + 1}`;
  if (!a.done) return head;
  if (strategy === 'plain') return `${head} · ${bounces(b)} · ${lit ? 'found the lamp' : 'never found the lamp: black'}`;
  if (strategy === 'nee') {
    const n = r.shadowRays.length;
    const blocked = r.shadowRays.filter((s) => s.occluded).length;
    return `${head} · ${bounces(b)} · ${n} shadow ray${n === 1 ? '' : 's'}, ${blocked} blocked${lit ? '' : ' · black'}`;
  }
  const lb = Math.max(0, r.lightVertices.length - 1);
  const n = r.connections.length;
  const blocked = r.connections.filter((c) => c.occluded).length;
  return `${head} · ${bounces(b)} from the eye, ${lb} from the lamp · ${n} connection${n === 1 ? '' : 's'}, ${blocked} blocked${lit ? '' : ' · black'}`;
}

function setDim(a: Attempt, k: number): void {
  for (const b of a.base) {
    b.material.transparent = k < 1 ? true : b.transparent;
    b.material.opacity = b.opacity * k;
  }
}

function stepReplay(dt: number, now: number): void {
  if (!current) return;
  if (holdUntil) {
    if (now < holdUntil) return;
    restartReplay();
    return;
  }
  localT += dt * rate(current.index);
  for (const el of current.elements) el.drawAt(localT);
  if (!current.done && localT >= current.duration) {
    current.done = true;
    values[current.index] = current.traced.rgb;
    gridDirty = true;
  }
  if (localT >= current.duration + GAP * rate(current.index)) {
    for (const el of current.elements) el.drawAt(current.duration);
    setDim(current, PAST_DIM);
    while (attempts.length > KEEP) dispose(attempts.shift()!);
    if (nextIndex >= GRID_N) {
      holdUntil = now + LOOP_HOLD * 1000;
      return;
    }
    current = makeAttempt(nextIndex++);
    attempts.push(current);
    localT = 0;
  }
}

// --- Drawing the image, the grid and the average ---------------------------------
const show = (c: number) => srgbEncode(c);
function drawFilm(): void {
  const rgba = pool.develop();
  if (rgba) {
    filmCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba), RES, RES), 0, 0);
    filmDirty = true;
  }
  if (!filmDirty) return;
  filmDirty = false;
  const ctx = filmCanvas.getContext('2d')!;
  const W = filmCanvas.width;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(filmImage, 0, 0, W, W);
  const cs = W / RES;
  const lw = Math.max(2, cs * 0.3);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = lw + 2;
  ctx.strokeRect(pixel[0] * cs - lw / 2 - 1, pixel[1] * cs - lw / 2 - 1, cs + lw + 2, cs + lw + 2);
  ctx.strokeStyle = css(C.ochre);
  ctx.lineWidth = lw;
  ctx.strokeRect(pixel[0] * cs - lw / 2, pixel[1] * cs - lw / 2, cs + lw, cs + lw);
}
function drawGrid(): void {
  if (!gridDirty) return;
  gridDirty = false;
  const g = gridCanvas.getContext('2d')!;
  const W = gridCanvas.width;
  const cs = W / SIDE;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, W);
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < GRID_N; i++) {
    const v = values[i];
    const x = (i % SIDE) * cs;
    const y = Math.floor(i / SIDE) * cs;
    g.fillStyle = v ? `rgb(${show(v[0])},${show(v[1])},${show(v[2])})` : `rgb(${BLANK},${BLANK},${BLANK})`;
    g.fillRect(x + 1, y + 1, cs - 2, cs - 2);
    if (v) {
      for (let j = 0; j < 3; j++) sum[j]! += v[j]!;
      n++;
    }
  }
  const a = avgCanvas.getContext('2d')!;
  a.fillStyle = n ? `rgb(${show(sum[0]! / n)},${show(sum[1]! / n)},${show(sum[2]! / n)})` : `rgb(${BLANK},${BLANK},${BLANK})`;
  a.fillRect(0, 0, avgCanvas.width, avgCanvas.height);
  gridLabel.textContent = 'this pixel’s samples';
  avgLabel.textContent = n ? `average of ${n}` : 'average';
}

// --- Clicking the image ----------------------------------------------------------------
filmCanvas.addEventListener('click', (e) => {
  const r = filmCanvas.getBoundingClientRect();
  const x = Math.floor(((e.clientX - r.left) / r.width) * RES);
  const y = Math.floor(((e.clientY - r.top) / r.height) * RES);
  if (x < 0 || y < 0 || x >= RES || y >= RES) return;
  pixel = [x, y];
  restartReplay();
});

// --- Camera drift, until the visitor takes the camera ---------------------------
let grabbed = false;
controls.addEventListener('start', () => {
  grabbed = true;
  roomCanvas.style.cursor = 'grabbing';
});
controls.addEventListener('end', () => (roomCanvas.style.cursor = 'grab'));
const sph0 = new THREE.Spherical().setFromVector3(eye0.clone().sub(target));
function drift(t: number): void {
  if (grabbed) return;
  // Narrow pictures need the camera further back to keep the box in frame.
  const back = Math.max(1, 1.35 / roomAspect);
  const s = new THREE.Spherical(sph0.radius * back * 0.88, sph0.phi + 0.04 * Math.sin(t * 0.13), sph0.theta + 0.16 * Math.sin(t * 0.09));
  camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(s));
}

// --- Loop -------------------------------------------------------------------------
let last = performance.now();
const start = last;
let frames = 0;
let fpsT = start;
let fps = 0;
function tick(): void {
  requestAnimationFrame(tick);
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  filmClock += dt;
  pool.cap = filmCap(filmClock);
  pool.pump();
  stepReplay(dt, now);
  drift((now - start) / 1000);
  controls.update();
  renderer.render(world, camera);
  drawFilm();
  drawGrid();
  if (current) roomCaption.textContent = describe(current);
  filmLabel.textContent = window.innerWidth <= 720 ? `the image · ${pool.spp} per pixel` : `the image · ${pool.spp} sample${pool.spp === 1 ? '' : 's'} per pixel`;
  frames++;
  if (now - fpsT > 1000) {
    fps = (frames * 1000) / (now - fpsT);
    frames = 0;
    fpsT = now;
  }
}

(window as unknown as { __rays: unknown }).__rays = {
  pool,
  get fps() { return fps; },
  get pixel() { return pixel; },
  get sample() { return nextIndex; },
};

window.addEventListener('resize', layout);
new ResizeObserver(layout).observe(bar);
document.fonts?.ready.then(layout);
layout();
camera.position.copy(eye0);
pixel = q.has('px') ? (q.get('px')!.split(',').map(Number) as [number, number]) : openingPixel();
restartFilm();
restartReplay();
tick();
