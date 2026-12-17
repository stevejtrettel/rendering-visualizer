/**
 * Small lamps, and aiming at the lamp: one point, 100 rays.
 *
 * A path tracer's whole difficulty with a small lamp lives at a single
 * bounce, so this page shows a single bounce. One point on a surface is
 * marked in the box (the point a pixel sees). To find how brightly the lamp
 * lights it, 100 rays leave that point, chosen in one of two ways:
 *
 *   random directions  the way plain path tracing leaves a surface: the
 *                      surface's own scattering picks the direction
 *                      (bsdf.sample). A ray counts only if it happens to
 *                      land on the lamp.
 *   aimed at the lamp  a random point of the lamp is chosen and the ray is
 *                      sent straight at it (light.sampleLi). It counts
 *                      unless something is in the way.
 *
 * Both sets are thrown together; the switch chooses which is drawn. The two
 * counts are always shown, with three squares: the point's brightness as
 * each set of 100 rays estimates it, and its true value (the aimed
 * estimator with 4096 rays). "throw 100 new rays" throws a fresh 100 of each:
 * the random estimate jumps, the aimed one hardly moves.
 *
 * The slider shrinks the lamp at fixed total light output (side / k,
 * radiance x k^2: withLampShrunk). The random count falls with the lamp's
 * area; the aimed count does not change.
 *
 * At the side, the consequence: the whole image by plain path tracing and by
 * path tracing that also aims at the lamp from every bounce (next-event
 * estimation with multiple importance sampling), given the same 64 paths per
 * pixel. Click a pixel in either to move the point to what that pixel sees.
 *
 * Each ray's value is the standard one: f * cos / pdf * Le for a random
 * direction that lands on the lamp, f * cos * Le / pdf(light point) for an
 * aimed ray that arrives. The estimate is the mean of the 100 values: the
 * light this point sends to the camera after exactly one bounce.
 *
 * Built from demos/lamp-shrink and lamp-grid.
 *
 * Query: ?size=0.25 opens with the lamp at a quarter width;
 * ?px=x,y opens on that pixel's point; ?aimed opens on the aimed rays.
 */
import * as THREE from 'three';
import { buildScene } from '@/core/scene/scene';
import type { ScenePrimitive } from '@/core/scene/scene';
import { withLampShrunk } from '@/scenes/registry';
import { Ray } from '@/core/math/ray';
import type { Vec3 } from '@/core/math/vec3';
import { SurfaceBSDF } from '@/core/materials/surface';
import { TransportMode } from '@/core/materials/bsdf';
import { occlusionPoint } from '@/core/geometry/visibility';
import { offsetRayOrigin } from '@/core/geometry/offset';
import { polyline, setPolyline, segments, setSegments } from '@/viz/lines';
import { srgbEncode } from '@/render/film';
import { C } from '@/viz/style';
import { sep, slider, chips } from '../_shell/house';
import { PacedPool } from '../_shell/pool';
import type { EstimatorName } from '../_shell/estimators';
import { createBoxPage, FilmView, sideLabel, place, textButton, fitHue } from '../_shell/box';

// --- Figure spec -------------------------------------------------------------
const RES = 64;
const MAX_HITS = 8;
const BUDGET = 64; // paths per pixel, each image
const RAYS = 100; // rays thrown from the point, each way
const TRUTH = 4096; // aimed rays behind the "true" square
const GROW = 0.45; // seconds the rays take to fly out
const MISS: [number, number, number] = [0.5, 0.56, 0.62];
const BLOCKED: [number, number, number] = [0.6, 0.32, 0.25];
const q = new URLSearchParams(location.search);

type Way = 'random' | 'aimed';
type Method = 'plain' | 'nee';
const METHODS: Method[] = ['plain', 'nee'];
// Standard names, the same on every page: the two renders are by path tracing
// and by NEE; the two ways of sending a ray are BSDF sampling and light sampling.
const NAME: Record<Method, string> = { plain: 'path tracing', nee: 'NEE' };

const page = createBoxPage({ res: RES, sideFrac: 0.26, sideMax: 330, sideFracNarrow: 0.27 });
const { bar } = page;
const lampHue = fitHue(page.Le.r / page.LeMax, page.Le.g / page.LeMax, page.Le.b / page.LeMax);

const css = document.createElement('style');
css.textContent = `
  .l-rows { display: inline-grid; grid-template-columns: auto auto; column-gap: 10px; row-gap: 5px; align-items: center; text-align: left; }
  .l-rows i { width: 17px; height: 17px; border-radius: 2px; box-shadow: inset 0 0 0 1px rgba(124,139,150,0.5); }
  .l-rows span { color: #8f887c; }
  .l-rows span.on { color: #d9d1c2; }
  .l-rows b { font-weight: 500; }
`;
document.head.append(css);

// --- State ------------------------------------------------------------------------
let size = Math.min(1, Math.max(0.125, Number(q.get('size')) || 1)); // lamp width, as a share of full
let desc = withLampShrunk(page.desc, 1 / size);
let scene = buildScene(desc, RES, RES);
let way: Way = q.has('aimed') ? 'aimed' : 'random';
let pixel: [number, number] = q.has('px') ? (q.get('px')!.split(',').map(Number) as [number, number]) : [30, 59]; // open floor, in front of the balls
let seed = 1;
let grow = 1;

// A small generator for the rays' random numbers (mulberry32).
function rng(s: number): () => number {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- The point, and rays from it ----------------------------------------------------------
interface Point {
  p: Vec3;
  ng: Vec3;
  ns: Vec3;
  wo: Vec3;
  bsdf: SurfaceBSDF;
}
/** What the pixel's centre sees, unless that is the lamp or nothing. */
function pointAt(x: number, y: number): Point | null {
  const ray = scene.camera.generateRay([x + 0.5, y + 0.5]);
  const hit = scene.aggregate.intersect(ray);
  if (!hit) return null;
  const prim = hit.primitive as ScenePrimitive;
  if (prim.light) return null;
  return { p: hit.p, ng: hit.ng, ns: hit.ns, wo: ray.d.neg(), bsdf: new SurfaceBSDF(prim.bxdf, hit.ns, hit.ng) };
}

interface Thrown {
  /** Where each ray ends, 3 numbers each. */
  ends: Float32Array;
  /** 0 found nothing, 1 reached the lamp, 2 aimed but blocked. */
  kind: Uint8Array;
  n: number;
  reached: number;
  blocked: number;
  /** Mean of the rays' values: the brightness estimate. */
  est: [number, number, number];
}

function throwRandom(pt: Point, n: number, rand: () => number): Thrown {
  const out: Thrown = { ends: new Float32Array(3 * n), kind: new Uint8Array(n), n, reached: 0, blocked: 0, est: [0, 0, 0] };
  for (let i = 0; i < n; i++) {
    const bs = pt.bsdf.sample(pt.wo, rand(), [rand(), rand()], TransportMode.Radiance);
    if (!bs) {
      out.ends.set([pt.p.x, pt.p.y, pt.p.z], 3 * i);
      continue;
    }
    const hit = scene.aggregate.intersect(new Ray(offsetRayOrigin(pt.p, pt.ng, bs.wi), bs.wi));
    const end = hit ? hit.p : pt.p.add(bs.wi.scale(4)); // out through the open front
    out.ends.set([end.x, end.y, end.z], 3 * i);
    const light = hit ? (hit.primitive as ScenePrimitive).light : null;
    if (!hit || !light) continue;
    const Le = light.le(hit.p, hit.ng, hit.uv, bs.wi.neg());
    if (Le.isBlack()) continue;
    const k = Math.abs(bs.wi.dot(pt.ns)) / bs.pdf;
    out.kind[i] = 1;
    out.reached++;
    out.est[0] += bs.f.r * Le.r * k;
    out.est[1] += bs.f.g * Le.g * k;
    out.est[2] += bs.f.b * Le.b * k;
  }
  for (let j = 0; j < 3; j++) out.est[j]! /= n;
  return out;
}

function throwAimed(pt: Point, n: number, rand: () => number, keep = true): Thrown {
  const out: Thrown = { ends: new Float32Array(keep ? 3 * n : 0), kind: new Uint8Array(keep ? n : 0), n, reached: 0, blocked: 0, est: [0, 0, 0] };
  for (let i = 0; i < n; i++) {
    const sel = scene.lightDistribution.sample(rand());
    const li = sel?.light.sampleLi({ p: pt.p, ng: pt.ng, ns: pt.ns }, [rand(), rand()]);
    if (!sel || !li) {
      if (keep) out.ends.set([pt.p.x, pt.p.y, pt.p.z], 3 * i);
      continue;
    }
    const blockedAt = occlusionPoint(scene.aggregate, { p: pt.p, ng: pt.ng }, li.pLight);
    const end = blockedAt ?? li.pLight.p;
    if (keep) out.ends.set([end.x, end.y, end.z], 3 * i);
    if (blockedAt) {
      if (keep) out.kind[i] = 2;
      out.blocked++;
      continue;
    }
    if (keep) out.kind[i] = 1;
    out.reached++;
    const f = pt.bsdf.eval(pt.wo, li.wi, TransportMode.Radiance);
    const k = Math.abs(li.wi.dot(pt.ns)) / (sel.pmf * li.pdf);
    out.est[0] += f.r * li.L.r * k;
    out.est[1] += f.g * li.L.g * k;
    out.est[2] += f.b * li.L.b * k;
  }
  for (let j = 0; j < 3; j++) out.est[j]! /= n;
  return out;
}

let point: Point | null = null;
let thrown: Record<Way, Thrown> | null = null;
let truth: [number, number, number] = [0, 0, 0];

// --- In the box ----------------------------------------------------------------------------
const hits = segments({ width: 2.6, opacity: 0.95, toneMapped: false });
const misses = segments({ width: 1.3, opacity: 0.38, toneMapped: false });
for (const l of [hits, misses]) {
  l.material.transparent = true;
  l.material.depthWrite = false;
  page.paths.add(l);
}
const sight = polyline([[0, 0, 0], [0, 0, 0]], { color: C.bone, width: 2, opacity: 0.55 });
const dot = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 12), new THREE.MeshBasicMaterial({ color: C.ochre, toneMapped: false }));
page.paths.add(sight, dot);
page.refreshLines();

function drawRays(): void {
  const t = thrown?.[way];
  const hp: number[] = [];
  const hc: number[] = [];
  const mp: number[] = [];
  const mc: number[] = [];
  if (t && point) {
    const { x, y, z } = point.p;
    const e = grow * grow * (3 - 2 * grow);
    for (let i = 0; i < t.n; i++) {
      const k = t.kind[i]!;
      const ex = x + (t.ends[3 * i]! - x) * e, ey = y + (t.ends[3 * i + 1]! - y) * e, ez = z + (t.ends[3 * i + 2]! - z) * e;
      // A ray is only known to have reached the lamp once it gets there.
      const c = k === 1 && grow >= 1 ? lampHue : k === 2 ? BLOCKED : MISS;
      const lit = k === 1 && grow >= 1;
      (lit ? hp : mp).push(x, y, z, ex, ey, ez);
      (lit ? hc : mc).push(...c, ...c);
    }
  }
  setSegments(hits, new Float32Array(hp), new Float32Array(hc));
  setSegments(misses, new Float32Array(mp), new Float32Array(mc));
}

const sw = (c: readonly [number, number, number]) => `<i style="background: rgb(${srgbEncode(c[0])},${srgbEncode(c[1])},${srgbEncode(c[2])})"></i>`;
function describe(): string {
  if (!point || !thrown) return '';
  const r = thrown.random;
  const a = thrown.aimed;
  const blocked = a.blocked > 0 ? ` <span class="dim">·</span> ${a.blocked} blocked` : '';
  return (
    `<div class="l-rows">` +
    `${sw(r.est)}<span class="${way === 'random' ? 'on' : ''}">BSDF sampling <span class="dim">·</span> <b>${r.reached}</b> of ${RAYS}</span>` +
    `${sw(a.est)}<span class="${way === 'aimed' ? 'on' : ''}">light sampling <span class="dim">·</span> <b>${a.reached}</b> of ${RAYS}${blocked}</span>` +
    `${sw(truth)}<span>true</span>` +
    `</div>`
  );
}

/** A fresh 100 rays of each kind from the point. */
function again(): void {
  if (!point) return;
  seed++;
  thrown = { random: throwRandom(point, RAYS, rng(seed * 2 + 1)), aimed: throwAimed(point, RAYS, rng(seed * 2)) };
  grow = 0;
  page.caption.innerHTML = describe();
}

/** Move the point to what a pixel sees (the lamp itself, or nothing, is refused). */
function moveTo(x: number, y: number): boolean {
  const pt = pointAt(x, y);
  if (!pt) return false;
  pixel = [x, y];
  point = pt;
  truth = throwAimed(pt, TRUTH, rng(7), false).est;
  page.setCell(pixel);
  for (const m of METHODS) films[m].mark([pixel]);
  dot.position.set(pt.p.x, pt.p.y, pt.p.z);
  setPolyline(sight, [page.frame.eye, [pt.p.x, pt.p.y, pt.p.z]]);
  again();
  return true;
}

// --- The two renders -------------------------------------------------------------------
const cores = navigator.hardwareConcurrency || 4;
const per = Math.max(1, Math.min(3, Math.floor((cores - 1) / 2)));
const pools: Record<Method, PacedPool> = {
  plain: new PacedPool({ size: per, width: RES, height: RES }),
  nee: new PacedPool({ size: per, width: RES, height: RES }),
};
const films: Record<Method, FilmView> = { plain: new FilmView(RES, page), nee: new FilmView(RES, page) };
const titles: Record<Method, HTMLDivElement> = { plain: sideLabel(page, NAME.plain), nee: sideLabel(page, NAME.nee) };
const budgetLabel = sideLabel(page);
for (const m of METHODS) films[m].onPick((x, y) => moveTo(x, y));

function restartRenders(): void {
  for (const m of METHODS) {
    pools[m].cap = 1;
    pools[m].restart(desc, { name: m as EstimatorName, maxBounces: MAX_HITS });
  }
}

page.onLayout((s, narrow, dpr) => {
  const lh = narrow ? 17 : 20;
  if (!narrow) {
    // One above the other.
    const gap = 14;
    const f = Math.min(s.w, (s.h - 3 * lh - gap - 6) / 2);
    const x0 = (s.w - f) / 2;
    const y0 = Math.max(0, (s.h - (2 * f + 3 * lh + gap + 6)) / 2);
    METHODS.forEach((m, i) => {
      const y = y0 + i * (f + lh + gap);
      place(titles[m], x0, y);
      films[m].place(x0, y + lh, f, dpr);
    });
    place(budgetLabel, x0, y0 + 2 * (f + lh) + gap + 6);
  } else {
    // Side by side across the top.
    const gap = 10;
    const f = Math.min((s.w - gap) / 2, s.h - 2 * lh - 6);
    const x0 = (s.w - (2 * f + gap)) / 2;
    METHODS.forEach((m, i) => {
      const x = x0 + i * (f + gap);
      place(titles[m], x, 0);
      films[m].place(x, lh, f, dpr);
    });
    place(budgetLabel, x0, lh + f + 5);
  }
});

// --- Controls ----------------------------------------------------------------------------------
textButton(bar, `throw ${RAYS} rays`, again);
sep(bar);
chips<Way>(bar, [{ value: 'random', label: 'BSDF sampling' }, { value: 'aimed', label: 'light sampling' }], way, (w) => {
  way = w;
  grow = 0;
  page.caption.innerHTML = describe();
});
sep(bar);
let pending = 0;
const range = slider(bar, {
  label: 'lamp',
  min: 0.125,
  max: 1,
  step: 0.005,
  value: size,
  width: 150,
  onInput: (v) => {
    size = v;
    desc = withLampShrunk(page.desc, 1 / size);
    page.setLamp(desc);
    // The rays follow the lamp at once; the renders restart when it stops.
    scene = buildScene(desc, RES, RES);
    if (!moveTo(pixel[0], pixel[1])) again();
    grow = 1;
    window.clearTimeout(pending);
    pending = window.setTimeout(restartRenders, 160);
  },
});
const readout = document.createElement('span');
readout.className = 'g-value';
range.el.append(readout);

// --- Loop -----------------------------------------------------------------------------------------
page.start((dt) => {
  // The two images are held level: neither may run more than two passes ahead.
  const level = Math.min(pools.plain.spp, pools.nee.spp);
  for (const m of METHODS) {
    pools[m].cap = Math.min(BUDGET, level + 2);
    pools[m].pump();
    const img = pools[m].develop();
    if (img) films[m].put(img);
    films[m].draw();
  }
  budgetLabel.innerHTML = `<b>${Math.min(BUDGET, level)}</b> of ${BUDGET} paths`;
  readout.textContent = `${Math.round(100 * size)}%`;
  if (grow < 1) grow = Math.min(1, grow + dt / GROW);
  drawRays();
});

page.setLamp(desc);
restartRenders();
if (!moveTo(pixel[0], pixel[1])) moveTo(30, 59);

(window as unknown as { __demo: unknown }).__demo = {
  get size() { return size; },
  get spp() { return [pools.plain.spp, pools.nee.spp]; },
  get pixel() { return pixel; },
  get way() { return way; },
  get thrown() { return thrown && { random: [thrown.random.reached, thrown.random.est], aimed: [thrown.aimed.reached, thrown.aimed.blocked, thrown.aimed.est], truth }; },
};
