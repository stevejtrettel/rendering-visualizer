/**
 * The shared page for the path-tracing gallery demos (tracing-one-path,
 * tracing-every-pixel, small-lamp): the short box in three.js with the
 * camera's eye, image plane and frustum drawn in front of it, filling the
 * whole window on black; a side area for the image(s) the page computes; one
 * bar of controls at the bottom.
 *
 * No framed plate: the 3D canvas is the whole window and the picture is moved
 * into the free region by shifting the camera's view offset, so nothing is
 * clipped at a region edge and the scene runs on under the side area.
 *
 * Layout: on a wide window the side area is a column at the left and the box
 * takes the rest; on a narrow one (a phone) the side area is a band across
 * the top and the box sits under it.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SCENES, emissiveNames } from '@/scenes/registry';
import type { SceneDescription } from '@/core/scene/scene';
import { sceneToThree } from '@/viz/three-scene';
import { vizViewFor } from '@/viz/views';
import { styleShortBox, lampOutline, lampColor } from '@/viz/short-box';
import { imagePlaneFrame, type PlaneFrame } from '@/viz/image-plane';
import { cellOnPlane } from '@/viz/film-cell';
import { polyline, segments, setPolyline, setSegments, setLineResolution } from '@/viz/lines';
import { C, css } from '@/viz/style';
import { installHouseStyle, addBar, addTitle } from './house';

export const SCENE = 'cornell-short' as const;
export const PLANE_DISTANCE = 3;
const FAR = 9.5;
const NARROW = 720;
/** Height kept clear at the top for a title block. */
const TITLE_ROOM = 84;
const TITLE_ROOM_NARROW = 48;
/** The film colour of a pixel nothing has been computed for. */
export const BLANK = 20;
export const INK = '#d9d1c2';
export const DIM = '#8f887c';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoxPageOptions {
  /** Film resolution: the image plane's grid is drawn for it. */
  res: number;
  /** Share of the window's width the side column takes when wide. */
  sideFrac?: number;
  /** Widest the side column gets, px. */
  sideMax?: number;
  /** Share of the height above the bar the side band takes when narrow. */
  sideFracNarrow?: number;
}

export interface BoxPage {
  readonly desc: SceneDescription;
  readonly emissive: Set<string>;
  /** The lamp's radiance, and its brightest channel. */
  readonly Le: THREE.Color;
  readonly LeMax: number;
  readonly bar: HTMLDivElement;
  readonly side: HTMLDivElement;
  readonly caption: HTMLDivElement;
  readonly world: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** Everything a page draws in the box goes here. */
  readonly paths: THREE.Group;
  readonly frame: PlaneFrame;
  /** Resolution for Line2 materials made after layout (PathStyle.resolution). */
  readonly lineRes: THREE.Vector2;
  /** Outline one cell of the image plane (null hides it). */
  setCell(cell: readonly [number, number] | null): void;
  /** Swell the lamp's outline: 0 at rest, 1 at the peak of a hit. */
  pulseLamp(k: number): void;
  /** Show a lamp of another size (the scene with its lamp shrunk). */
  setLamp(desc: SceneDescription): void;
  /** Called on every layout with the side area's size (its own coordinates start at 0, 0). */
  onLayout(cb: (side: Rect, narrow: boolean, dpr: number) => void): void;
  /** Start the loop. `tick` runs before each frame is drawn. */
  start(tick: (dt: number, now: number) => void): void;
  /** Point new line materials under `paths` at the current resolution. */
  refreshLines(): void;
  /** Show a small canvas on the image plane (black adds nothing). Call the result after the canvas changes. */
  showOnPlane(source: HTMLCanvasElement): () => void;
}

export function createBoxPage(opts: BoxPageOptions): BoxPage {
  const { res, sideFrac = 0.36, sideMax = 520, sideFracNarrow = 0.36 } = opts;
  installHouseStyle('dark');
  const style = document.createElement('style');
  style.textContent = `
    html, body { background: #000; }
    canvas.b-stage { position: fixed; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; }
    .b-side { position: fixed; pointer-events: none; z-index: 3; }
    .b-side canvas { position: absolute; pointer-events: auto; image-rendering: pixelated; touch-action: manipulation; }
    .b-label { position: absolute; font: 400 12px/1.3 'IBM Plex Sans', 'Helvetica Neue', sans-serif; color: ${DIM};
      white-space: nowrap; font-variant-numeric: tabular-nums; letter-spacing: 0.01em; }
    .b-label b { font-weight: 500; color: ${INK}; }
    .b-caption { position: fixed; z-index: 3; pointer-events: none; text-align: center; padding: 0 12px; box-sizing: border-box;
      font: 400 13px/1.35 'IBM Plex Sans', 'Helvetica Neue', sans-serif; color: ${INK}; font-variant-numeric: tabular-nums;
      text-shadow: 0 0 6px #000, 0 0 2px #000; }
    .b-caption .dim { color: ${DIM}; }
    .g-bar .g-text { border: 1px solid #383735; background: none; color: ${INK}; font: inherit; padding: 6px 12px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
    .g-bar .g-text:hover { border-color: #5a5852; }
    .g-bar .g-text:disabled { opacity: 0.35; cursor: default; }
    .g-bar .g-value { color: ${INK}; font-size: 12px; font-variant-numeric: tabular-nums; min-width: 5.2em; }
    @media (max-width: ${NARROW}px) { .b-label { font-size: 11px; } .b-caption { font-size: 12px; } }
  `;
  document.head.appendChild(style);

  const canvas = document.createElement('canvas');
  canvas.className = 'b-stage';
  document.body.append(canvas);
  const side = document.createElement('div');
  side.className = 'b-side';
  const caption = document.createElement('div');
  caption.className = 'b-caption';
  document.body.append(side, caption);
  const bar = addBar();
  // For checking the fit: ?title=…&subtitle=… shows a title block as a host page would.
  const query = new URLSearchParams(location.search);
  if (query.has('title')) addTitle(query.get('title')!, query.get('subtitle') ?? '');

  // --- Three -----------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor(0x000000, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const world = new THREE.Scene();
  world.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(36, 1.5, 0.05, 200);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.enableZoom = false; // an embedded page must not take the wheel
  // Keep the view through the open front of the box.
  controls.minAzimuthAngle = -1.0;
  controls.maxAzimuthAngle = 1.0;
  controls.minPolarAngle = Math.PI * 0.2;
  controls.maxPolarAngle = Math.PI * 0.62;

  const desc = SCENES[SCENE];
  const emissive = emissiveNames(desc);
  const { Le } = lampColor(desc);
  const LeMax = Math.max(Le.r, Le.g, Le.b);
  const view = vizViewFor(SCENE);
  const target = new THREE.Vector3(0, 2.0, 3.0);
  const eye0 = new THREE.Vector3(...view.eye);
  controls.target.copy(target);
  camera.position.copy(eye0);

  const sceneGroup = sceneToThree(desc);
  world.add(sceneGroup);
  styleShortBox(renderer, world, sceneGroup, desc);
  let lamp = lampOutline(desc, 3);
  world.add(lamp);
  const lampIndex = desc.primitives.findIndex((p) => p.emission);

  // The camera: eye, image plane, frustum.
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
  const beyond = segments({ width: 1.2, opacity: 0.2 });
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
  const planeGrid = segments({ width: 1, opacity: 0.22 });
  {
    const pos: number[] = [];
    for (let i = 0; i <= res; i += 4) {
      const f = -1 + (2 * i) / res;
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
  cellLine.visible = false;
  world.add(eyeDot, planeOutline, toPlane, beyond, planeGrid, cellLine);
  const paths = new THREE.Group();
  world.add(paths);

  // --- Layout ----------------------------------------------------------------
  const lineRes = new THREE.Vector2(1920, 1080);
  const layoutCbs: ((side: Rect, narrow: boolean, dpr: number) => void)[] = [];
  const radius0 = eye0.distanceTo(target) * 0.9;
  let roomAspect = 1.5;

  function refreshLines(): void {
    paths.traverse((o) => {
      const m = (o as THREE.Mesh).material as { resolution?: THREE.Vector2 } | undefined;
      m?.resolution?.copy(lineRes);
    });
  }

  function layout(): void {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const narrow = W <= NARROW;
    const barTop = bar.getBoundingClientRect().top;
    const bottom = (barTop > 0 ? barTop : H - 70) - (narrow ? 6 : 12);
    const pad = narrow ? 12 : 26;
    // The top is left free for a title block (title, subtitle, info) that a
    // host page, or ?title=, lays over the demo at the top left.
    const top = narrow ? TITLE_ROOM_NARROW : TITLE_ROOM;
    let s: Rect;
    let room: Rect;
    if (!narrow) {
      const sw = Math.round(Math.min(sideMax, Math.max(250, W * sideFrac)));
      s = { x: pad, y: top, w: sw, h: bottom - top };
      room = { x: pad + sw, y: 0, w: W - pad - sw, h: bottom };
    } else {
      const sh = Math.round((bottom - top) * sideFracNarrow);
      s = { x: pad, y: top, w: W - 2 * pad, h: sh };
      room = { x: 0, y: top + sh, w: W, h: bottom - top - sh };
    }
    side.style.left = `${s.x}px`;
    side.style.top = `${s.y}px`;
    side.style.width = `${s.w}px`;
    side.style.height = `${s.h}px`;
    caption.style.left = `${room.x}px`;
    caption.style.width = `${room.w}px`;
    // Anchored by its foot, so a caption of two lines grows upward.
    caption.style.bottom = `${H - (room.y + room.h) + (narrow ? 16 : 22)}px`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    // The picture is framed for the room region: its height spans the lens's
    // 36 degrees, and the view offset slides its centre onto the region's.
    roomAspect = room.w / room.h;
    camera.aspect = W / H;
    camera.fov = (2 * Math.atan(Math.tan((36 * Math.PI) / 360) * (H / room.h)) * 180) / Math.PI;
    const dx = room.x + room.w / 2 - W / 2;
    const dy = room.y + room.h / 2 - H / 2 - (narrow ? 6 : 10);
    camera.setViewOffset(W, H, -dx, -dy, W, H);
    camera.updateProjectionMatrix();
    // A narrow region needs the camera further back to keep the box in frame.
    const back = Math.max(1, 1.2 / roomAspect);
    const off = camera.position.clone().sub(target).setLength(radius0 * back);
    camera.position.copy(target).add(off);
    // Line widths are authored for a 1080-high picture; they keep that weight
    // against the room's height, but never thin below 0.62 of it.
    const k = Math.min(1, Math.max(0.62, room.h / 1080));
    lineRes.set((H / k) * (W / H), H / k);
    setLineResolution(lineRes.x, lineRes.y);
    refreshLines();
    for (const cb of layoutCbs) cb({ x: 0, y: 0, w: s.w, h: s.h }, narrow, dpr);
  }

  // --- Camera drift, until the visitor takes the camera ------------------------
  let grabbed = false;
  controls.addEventListener('start', () => {
    grabbed = true;
    canvas.style.cursor = 'grabbing';
  });
  controls.addEventListener('end', () => (canvas.style.cursor = 'grab'));
  const sph0 = new THREE.Spherical().setFromVector3(eye0.clone().sub(target));
  function drift(t: number): void {
    if (grabbed) return;
    const r = camera.position.distanceTo(target);
    const s = new THREE.Spherical(r, sph0.phi + 0.03 * Math.sin(t * 0.13), sph0.theta + 0.12 * Math.sin(t * 0.09));
    camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(s));
  }

  return {
    desc,
    emissive,
    Le,
    LeMax,
    bar,
    side,
    caption,
    world,
    camera,
    renderer,
    paths,
    frame,
    lineRes,
    setCell(cell) {
      cellLine.visible = cell !== null;
      if (cell) setPolyline(cellLine, cellOnPlane(desc.camera, PLANE_DISTANCE, res, cell[0], cell[1]));
    },
    pulseLamp(k) {
      lamp.material.linewidth = 3 + 7 * k;
    },
    setLamp(d) {
      world.remove(lamp);
      lamp.geometry.dispose();
      lamp = lampOutline(d, 3);
      world.add(lamp);
      const p = d.primitives[lampIndex]!;
      if (p.shape.kind !== 'quad') return;
      const { q, e1, e2 } = p.shape;
      const mesh = sceneGroup.children[lampIndex] as THREE.Mesh;
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const cs = [
        [q[0], q[1], q[2]],
        [q[0] + e1[0], q[1] + e1[1], q[2] + e1[2]],
        [q[0] + e1[0] + e2[0], q[1] + e1[1] + e2[1], q[2] + e1[2] + e2[2]],
        [q[0] + e2[0], q[1] + e2[1], q[2] + e2[2]],
      ];
      cs.forEach((c, i) => pos.setXYZ(i, c[0]!, c[1]!, c[2]!));
      pos.needsUpdate = true;
      mesh.geometry.computeBoundingSphere();
    },
    onLayout(cb) {
      layoutCbs.push(cb);
    },
    showOnPlane(source) {
      const tex = new THREE.CanvasTexture(source);
      tex.magFilter = tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(2 * frame.halfW, 2 * frame.halfH),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      );
      mesh.position.copy(frame.center);
      mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(frame.right, frame.up, frame.right.clone().cross(frame.up)));
      world.add(mesh);
      return () => (tex.needsUpdate = true);
    },
    refreshLines,
    start(tick) {
      window.addEventListener('resize', layout);
      new ResizeObserver(layout).observe(bar);
      document.fonts?.ready.then(layout);
      layout();
      let last = performance.now();
      const t0 = last;
      const frameFn = () => {
        requestAnimationFrame(frameFn);
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        tick(dt, now);
        drift((now - t0) / 1000);
        controls.update();
        renderer.render(world, camera);
      };
      frameFn();
    },
  };
}

// --- Side-area pieces ------------------------------------------------------------

/** A small text label in the side area. */
export function sideLabel(page: BoxPage, html = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'b-label';
  d.innerHTML = html;
  page.side.append(d);
  return d;
}

export function place(el: HTMLElement, x: number, y: number, w?: number): void {
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  if (w !== undefined) el.style.width = `${Math.round(w)}px`;
}

/**
 * A film: a res x res image shown as square pixels, with outlined cells and
 * a click that names the pixel under it.
 */
export class FilmView {
  readonly canvas = document.createElement('canvas');
  /** The image itself, one canvas pixel per film pixel. */
  readonly image = document.createElement('canvas');
  private readonly ictx: CanvasRenderingContext2D;
  marks: (readonly [number, number])[] = [];
  private dirty = true;

  constructor(
    readonly res: number,
    page: BoxPage,
    pickable = true,
  ) {
    this.image.width = this.image.height = res;
    this.ictx = this.image.getContext('2d')!;
    this.ictx.fillStyle = `rgb(${BLANK},${BLANK},${BLANK})`;
    this.ictx.fillRect(0, 0, res, res);
    this.canvas.style.cursor = pickable ? 'crosshair' : 'default';
    page.side.append(this.canvas);
  }

  place(x: number, y: number, size: number, dpr: number): void {
    const s = Math.max(8, Math.floor(size));
    this.canvas.style.left = `${Math.round(x)}px`;
    this.canvas.style.top = `${Math.round(y)}px`;
    this.canvas.style.width = this.canvas.style.height = `${s}px`;
    this.canvas.width = this.canvas.height = Math.round(s * dpr);
    this.dirty = true;
  }

  /** Replace the image: RGBA8, res x res. */
  put(rgba: Uint8ClampedArray): void {
    this.ictx.putImageData(new ImageData(new Uint8ClampedArray(rgba), this.res, this.res), 0, 0);
    this.dirty = true;
  }

  mark(marks: (readonly [number, number])[]): void {
    this.marks = marks;
    this.dirty = true;
  }

  draw(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const ctx = this.canvas.getContext('2d')!;
    const W = this.canvas.width;
    const cs = W / this.res;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.image, 0, 0, W, W);
    if (cs >= 7) {
      // Pixel lines, faint: the image is a grid of cells.
      ctx.strokeStyle = 'rgba(124,139,150,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < this.res; i++) {
        const p = Math.round(i * cs) + 0.5;
        ctx.moveTo(p, 0);
        ctx.lineTo(p, W);
        ctx.moveTo(0, p);
        ctx.lineTo(W, p);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(124,139,150,0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, W - 1);
    const lw = Math.max(2, cs * 0.28);
    for (const [x, y] of this.marks) {
      ctx.strokeStyle = '#000';
      ctx.lineWidth = lw + 2;
      ctx.strokeRect(x * cs - lw / 2 - 1, y * cs - lw / 2 - 1, cs + lw + 2, cs + lw + 2);
      ctx.strokeStyle = css(C.ochre);
      ctx.lineWidth = lw;
      ctx.strokeRect(x * cs - lw / 2, y * cs - lw / 2, cs + lw, cs + lw);
    }
  }

  onPick(cb: (x: number, y: number) => void): void {
    this.canvas.addEventListener('click', (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = Math.floor(((e.clientX - r.left) / r.width) * this.res);
      const y = Math.floor(((e.clientY - r.top) / r.height) * this.res);
      if (x >= 0 && y >= 0 && x < this.res && y < this.res) cb(x, y);
    });
  }
}

/** A plain text button in the bar. */
export function textButton(bar: HTMLElement, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'g-text';
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', onClick);
  bar.append(b);
  return b;
}

/** Scale a colour so its largest channel is at most 1, keeping its hue. */
export function fitHue(r: number, g: number, b: number): [number, number, number] {
  const m = Math.max(r, g, b, 1);
  return [r / m, g / m, b / m];
}
