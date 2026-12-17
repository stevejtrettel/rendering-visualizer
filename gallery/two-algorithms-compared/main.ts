/**
 * Two algorithms compared.
 *
 *   The question     For the same work, which algorithm gives the cleaner
 *                    picture, and in which room?
 *   What you change  The two algorithms, the room, whether they are held level
 *                    by samples per pixel or run for the same time, and the
 *                    divider between them.
 *   What you read    The two halves of one picture, live, and each side's
 *                    count of samples per pixel.
 *
 * Words on the page: each side's algorithm name with its count; the algorithm and
 * room names and "same samples" / "same time" on the bar.
 *
 * A restyle of gallery/estimators-compared (2026-12-05): the picture sits on
 * the dark page with no plate round it, the "vs" and the italic status line
 * are gone, "aim at light" (a device from the talk, not a standard method) is
 * out of the menus, the labels are the algorithm's name and a bare count, and the
 * divider no longer sways by itself before it is touched.
 *
 * Each side gets half the machine's spare cores. "same samples" holds the two
 * sides level by samples per pixel (the faster waits, so the slower paces
 * both; they may differ by a few percent between updates, and the counts say
 * exactly how many each has). "same time" lets both run free on equal cores,
 * so the counts show how far each got in the same seconds.
 *
 * Every algorithm: depth cap 8, no roulette, seed 0. MMLT's count is mutations
 * per pixel. Built from demos/convergence-wipe and demos/variance.
 */
import { SCENES, type SceneName } from '@/scenes/registry';
import { installHouseStyle, addBar, chips, select, sep } from '../_shell/house';
import { PacedPool } from '../_shell/pool';
import { ESTIMATOR_LABEL, type EstimatorName } from '../_shell/estimators';

const RES = 160;
const MAX_SPP = 1024;
const MAX_BOUNCES = 8;
const q = new URLSearchParams(location.search);

// The renders are light in a dark room: the page is dark whatever the address says.
installHouseStyle('dark');
document.title = 'Two algorithms compared';
const bar = addBar();

// --- Controls ---------------------------------------------------------------
const ESTIMATORS: EstimatorName[] = ['plain', 'nee', 'bdpt', 'mmlt', 'restir'];
const SCENE_CHOICES: { value: SceneName; label: string }[] = [
  { value: 'cornell', label: 'box' },
  { value: 'cornell-lamp', label: 'uplight' },
  { value: 'door-ajar', label: 'door ajar' },
  { value: 'cornell-caustic', label: 'glass ball' },
  { value: 'chandelier', label: 'many lamps' },
];
const pick = <T extends string>(v: string | null, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);
const state = {
  left: pick(q.get('left'), ESTIMATORS, 'plain'),
  right: pick(q.get('right'), ESTIMATORS, 'nee'),
  scene: pick(q.get('scene'), SCENE_CHOICES.map((s) => s.value), 'cornell'),
  sync: pick(q.get('sync'), ['samples', 'time'] as const, 'samples'),
};
const estOptions = ESTIMATORS.map((e) => ({ value: e, label: ESTIMATOR_LABEL[e] }));
select(bar, estOptions, state.left, (v) => ((state.left = v), restart()), 'left of divider');
select(bar, estOptions, state.right, (v) => ((state.right = v), restart()), 'right of divider');
sep(bar);
chips(bar, SCENE_CHOICES, state.scene, (v) => ((state.scene = v), restart()));
sep(bar);
chips(
  bar,
  [
    { value: 'samples', label: 'same samples' },
    { value: 'time', label: 'same time' },
  ] as const,
  state.sync,
  (v) => ((state.sync = v), restart()),
);

// --- The picture ------------------------------------------------------------
// No plate: the picture sits straight on the dark page.
const plate = document.createElement('div');
plate.style.cssText = 'position:absolute;';
document.body.append(plate);
const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:absolute; touch-action:none; cursor:ew-resize;';
plate.append(canvas);
const ctx = canvas.getContext('2d')!;
const mkLabel = (align: 'left' | 'right') => {
  const d = document.createElement('div');
  d.className = 'g-plate-text';
  d.style.cssText = `position:absolute; text-align:${align}; pointer-events:none; white-space:nowrap; text-shadow:0 0 6px #000, 0 0 2px #000;`;
  plate.append(d);
  return d;
};
const labelA = mkLabel('left');
const labelB = mkLabel('right');
const status = document.createElement('div');
status.className = 'g-plate-text g-plate-dim';
status.style.cssText = 'position:absolute; left:0; right:0; text-align:center; pointer-events:none;';
plate.append(status);
const handle = document.createElement('div');
handle.style.cssText = 'position:absolute; width:2px; margin-left:-1px; background:#d9d1c2; pointer-events:none; box-shadow:0 0 4px rgba(0,0,0,0.6);';
const knob = document.createElement('div');
knob.style.cssText = 'position:absolute; left:50%; top:50%; width:26px; height:26px; margin:-13px 0 0 -13px; border-radius:50%; background:#d9d1c2; box-shadow:0 1px 6px rgba(0,0,0,0.5); display:flex; align-items:center; justify-content:center; font:600 12px/1 "IBM Plex Sans",sans-serif; color:#2c2c2c;';
knob.textContent = '⇔';
handle.append(knob);
plate.append(handle);

let box = { x: 0, y: 0, s: 100 }; // the image square, in plate px
function layout(): void {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const narrow = W <= 720;
  // Room at the top for the page's title.
  const top = narrow ? 58 : 64;
  const barTop = bar.getBoundingClientRect().top;
  const bottom = (barTop > 0 ? barTop : H - 70) - (narrow ? 12 : 18);
  const side = narrow ? 12 : 28;
  const availH = Math.max(160, bottom - top);
  const availW = W - 2 * side;
  // The image square, plus room under it for the status line.
  const pad = 0;
  const statusH = 0;
  const s = Math.floor(Math.max(120, Math.min(availW, availH)));
  const pw = Math.min(availW, s + 2 * pad);
  const ph = s + 2 * pad + statusH;
  plate.style.width = `${pw}px`;
  plate.style.height = `${ph}px`;
  plate.style.left = `${(W - pw) / 2}px`;
  plate.style.top = `${top + Math.max(0, (availH - ph) / 2)}px`;
  box = { x: (pw - s) / 2, y: pad, s };
  canvas.style.left = `${box.x}px`;
  canvas.style.top = `${box.y}px`;
  canvas.style.width = `${s}px`;
  canvas.style.height = `${s}px`;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(s * dpr);
  canvas.height = Math.round(s * dpr);
  const fs = narrow ? 14 : 17;
  for (const l of [labelA, labelB]) {
    l.style.top = `${box.y + 8}px`;
    l.style.fontSize = `${fs}px`;
  }
  labelA.style.left = `${box.x + 10}px`;
  labelB.style.right = `${pw - box.x - s + 10}px`;
  status.style.top = `${box.y + s + 8}px`;
  status.style.fontSize = `${narrow ? 14 : 16}px`;
  handle.style.top = `${box.y}px`;
  handle.style.height = `${s}px`;
  drawn = '';
}
window.addEventListener('resize', layout);
new ResizeObserver(layout).observe(bar);
document.fonts?.ready.then(layout);

// --- The two renders --------------------------------------------------------
const cores = navigator.hardwareConcurrency || 4;
const perSide = Math.max(1, Math.min(6, Math.floor((cores - 1) / 2)));
const pools = [0, 1].map(() => new PacedPool({ size: perSide, width: RES, height: RES }));
const images = [0, 1].map(() => {
  const c = document.createElement('canvas');
  c.width = RES;
  c.height = RES;
  return { canvas: c, ctx: c.getContext('2d')!, has: false };
});
let names: [EstimatorName, EstimatorName] = [state.left, state.right];
let stopped = false;
let refusal = '';

function restart(): void {
  names = [state.left, state.right];
  stopped = false;
  refusal = '';
  const desc = SCENES[state.scene];
  // ReSTIR has no delta-light support (design-cleanup §7); none of these
  // scenes has a point light, but say so rather than show black if one ever does.
  if ((desc.pointLights?.length ?? 0) > 0 && names.includes('restir')) refusal = 'ReSTIR cannot render a point light';
  for (const im of images) {
    im.ctx.fillStyle = '#000';
    im.ctx.fillRect(0, 0, RES, RES);
    im.has = false;
  }
  pools.forEach((p, i) => {
    p.cap = state.sync === 'samples' ? 1 : MAX_SPP;
    p.restart(desc, { name: names[i]!, maxBounces: MAX_BOUNCES });
  });
  drawn = '';
}

// Held level by samples: neither side may start a pass more than a little
// past where the slower side has got to.
function pace(): void {
  const [a, b] = pools as [PacedPool, PacedPool];
  if (state.sync === 'samples') {
    const lo = Math.min(a.spp, b.spp);
    const cap = Math.min(MAX_SPP, Math.max(lo + Math.max(perSide, 1), Math.ceil(lo * 1.08)));
    a.cap = b.cap = cap;
  } else {
    // Same time: free running until the faster side reaches the end; then
    // both stop, so the two stay at the same elapsed time.
    const done = a.spp >= MAX_SPP || b.spp >= MAX_SPP;
    if (done && !stopped) {
      stopped = true;
      a.cap = a.dispatched;
      b.cap = b.dispatched;
    }
  }
  a.pump();
  b.pump();
}

// --- Divider ----------------------------------------------------------------
let split = 0.5;
let touched = false;
const splitAt = (clientX: number) => {
  const r = canvas.getBoundingClientRect();
  return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
};
let dragging = false;
canvas.addEventListener('pointerdown', (e) => {
  dragging = touched = true;
  canvas.setPointerCapture(e.pointerId);
  split = splitAt(e.clientX);
});
canvas.addEventListener('pointermove', (e) => {
  if (dragging) split = splitAt(e.clientX);
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  canvas.releasePointerCapture(e.pointerId);
});

// --- Frame ------------------------------------------------------------------
const count = (spp: number) => (spp === 0 ? '' : ` · ${spp}`);
let drawn = '';
function frame(): void {
  requestAnimationFrame(frame);
  pace();

  pools.forEach((p, i) => {
    const rgba = p.develop();
    if (!rgba) return;
    const im = images[i]!;
    im.ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), RES, RES), 0, 0);
    im.has = true;
    drawn = '';
  });
  const key = `${split.toFixed(4)}`;
  if (key !== drawn) {
    drawn = key;
    const W = canvas.width;
    const H = canvas.height;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(images[0]!.canvas, 0, 0, W, H);
    const xs = Math.round(split * W);
    ctx.save();
    ctx.beginPath();
    ctx.rect(xs, 0, W - xs, H);
    ctx.clip();
    ctx.drawImage(images[1]!.canvas, 0, 0, W, H);
    ctx.restore();
    handle.style.left = `${box.x + split * box.s}px`;
  }

  const [a, b] = pools as [PacedPool, PacedPool];
  labelA.textContent = `${ESTIMATOR_LABEL[names[0]]}${count(a.spp)}`;
  labelB.textContent = `${ESTIMATOR_LABEL[names[1]]}${count(b.spp)}`;
  labelA.style.opacity = split < 0.12 ? '0.25' : '1';
  labelB.style.opacity = split > 0.88 ? '0.25' : '1';
  status.textContent = refusal;
}

// For measurement from the console / harness.
(window as unknown as { __est: unknown }).__est = { pools, perSide, state };

layout();
restart();
frame();
