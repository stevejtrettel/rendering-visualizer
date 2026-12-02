// Worker: build the scene from its description, spend the passes it is sent
// (a batch at a time), and send back a snapshot of its accumulated film.
import { buildScene, type SceneDescription } from '@/core/scene/scene';
import { makeRunner, type EstimatorSpec, type Runner } from './estimators';

export type ToWorker =
  | { type: 'init'; epoch: number; description: SceneDescription; width: number; height: number; seed: number; spec: EstimatorSpec }
  | { type: 'run'; epoch: number; indices: number[] };
export interface FromWorker {
  epoch: number;
  film: Float64Array<ArrayBuffer>;
  passesDone: number;
  batch: number;
  millis: number;
  splatNorm: number;
}

let runner: Runner | null = null;
let epoch = -1;
let passesDone = 0;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') {
    epoch = m.epoch;
    passesDone = 0;
    runner = makeRunner(m.spec, buildScene(m.description, m.width, m.height), m.width, m.height, m.seed);
    return;
  }
  if (!runner || m.epoch !== epoch) return;
  const t0 = performance.now();
  for (const i of m.indices) runner.pass(i);
  passesDone += m.indices.length;
  const millis = performance.now() - t0;
  const film = new Float64Array(runner.film.data);
  const reply: FromWorker = { epoch, film, passesDone, batch: m.indices.length, millis, splatNorm: runner.splatNorm() };
  (self as unknown as Worker).postMessage(reply, [film.buffer]);
};
