/**
 * A paced, sample-parallel worker pool. Like src/render/pool.ts (each worker
 * keeps its own film; the merged film is their sum), but the caller decides
 * how many passes may have been started at any moment (`cap`), so a page can
 * let an image build up at a watchable pace, or hold two pools level.
 *
 * Passes go out in batches sized to take about BATCH_MS, so a fast estimator
 * on a small film does not drown the main thread in messages.
 */
import type { SceneDescription } from '@/core/scene/scene';
import { Film } from '@/render/film';
import { exchangeable, type EstimatorSpec } from './estimators';
import type { FromWorker, ToWorker } from './worker';

const BATCH_MS = 70;

export interface PoolOptions {
  size: number;
  width: number;
  height: number;
  seed?: number;
}

export class PacedPool {
  private workers: Worker[] = [];
  private films: (Float64Array | null)[] = [];
  private counts: number[] = [];
  private busy: boolean[] = [];
  private epoch = 0;
  private next = 0;
  private splat = 1;
  private msPerPass = 0;
  private started = 0;
  private dirty = false;
  private spec: EstimatorSpec | null = null;
  readonly merged: Film;
  /** Total passes merged so far. */
  spp = 0;
  /** Wall time from restart to the latest merged pass. */
  wallMillis = 0;
  /** Summed worker time spent in passes (all workers). */
  workMillis = 0;
  /** Passes may be started while their index is below this. */
  cap = Infinity;
  onUpdate: (() => void) | null = null;

  constructor(private readonly opts: PoolOptions) {
    this.merged = new Film(opts.width, opts.height);
    for (let k = 0; k < opts.size; k++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<FromWorker>) => this.receive(k, e.data);
      this.workers.push(w);
      this.films.push(null);
      this.counts.push(0);
      this.busy.push(false);
    }
  }

  get name() {
    return this.spec?.name ?? null;
  }
  /** Passes handed out but not yet merged, plus merged. */
  get dispatched() {
    return this.next;
  }
  get millisPerPass() {
    return this.msPerPass;
  }

  restart(description: SceneDescription, spec: EstimatorSpec): void {
    this.epoch++;
    this.spec = spec;
    this.next = 0;
    this.spp = 0;
    this.wallMillis = 0;
    this.workMillis = 0;
    this.msPerPass = 0;
    this.splat = 1;
    this.films.fill(null);
    this.counts.fill(0);
    this.busy.fill(false);
    this.merged.data.fill(0);
    this.started = performance.now();
    const msg: ToWorker = { type: 'init', epoch: this.epoch, description, width: this.opts.width, height: this.opts.height, seed: this.opts.seed ?? 0, spec };
    for (const w of this.workers) w.postMessage(msg);
    this.dirty = true;
    this.pump();
  }

  private get active(): number {
    return this.spec && !exchangeable(this.spec.name) ? 1 : this.workers.length;
  }

  /** Hand idle workers new passes, up to the cap. Call whenever the cap rises. */
  pump(): void {
    if (!this.spec) return;
    for (let k = 0; k < this.active; k++) {
      if (this.busy[k]) continue;
      const room = Math.floor(Math.min(this.cap, 1e9)) - this.next;
      if (room <= 0) return;
      // Batch size: about BATCH_MS of work, once a pass has been timed.
      const want = this.msPerPass > 0 ? Math.max(1, Math.floor(BATCH_MS / this.msPerPass)) : 1;
      const n = Math.min(room, want);
      const indices = Array.from({ length: n }, (_, i) => this.next + i);
      this.next += n;
      this.busy[k] = true;
      this.workers[k]!.postMessage({ type: 'run', epoch: this.epoch, indices } satisfies ToWorker);
    }
  }

  private receive(k: number, m: FromWorker): void {
    if (m.epoch !== this.epoch) return;
    this.busy[k] = false;
    this.films[k] = m.film;
    this.counts[k] = m.passesDone;
    this.splat = m.splatNorm;
    this.workMillis += m.millis;
    const per = m.millis / Math.max(1, m.batch);
    this.msPerPass = this.msPerPass ? 0.7 * this.msPerPass + 0.3 * per : per;
    this.spp = this.counts.reduce((a, b) => a + b, 0);
    this.wallMillis = performance.now() - this.started;
    this.dirty = true;
    this.pump();
    this.onUpdate?.();
  }

  /** The merged film as sRGB RGBA8, or null if nothing changed since the last call. */
  develop(): Uint8ClampedArray | null {
    if (!this.dirty) return null;
    this.dirty = false;
    const dst = this.merged.data;
    dst.fill(0);
    for (const f of this.films) {
      if (!f) continue;
      for (let i = 0; i < dst.length; i++) dst[i]! += f[i]!;
    }
    return this.merged.develop({ splatScale: this.splat / Math.max(1, this.spp) });
  }

  /** Is anything still out? */
  get idle(): boolean {
    return this.busy.every((b) => !b);
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
  }
}
