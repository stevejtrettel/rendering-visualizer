/**
 * The estimators the gallery pages name, as data, and the one place each
 * becomes objects. Shared by the worker that renders the films and by the
 * main thread that re-traces a single pixel's samples, so the paths drawn in
 * the room are exactly the paths averaged into the image (same integrator,
 * same options, same seed keys: pixelSeedKey(x, y, s), seed 0).
 *
 * Roulette is off and every walk is capped at the same depth, so every
 * estimator here estimates the same truncated transport integral (as in
 * demos/path-strategies and demos/variance).
 */
import type { Scene } from '@/core/scene/scene';
import type { Integrator } from '@/core/integrators/types';
import { UnidirectionalPT } from '@/core/integrators/pt';
import { AimAtLightPT } from '@/core/integrators/pt-aim';
import { NEEPathTracer } from '@/core/integrators/pt-nee';
import { BDPT } from '@/core/integrators/bdpt';
import { IndependentSampler } from '@/core/sampler/independent';
import { Film } from '@/render/film';
import { renderPass } from '@/render/driver';
import { createRenderer, passesAreExchangeable } from '@/render/renderer';

export type EstimatorName = 'plain' | 'aim' | 'nee' | 'bdpt' | 'sms' | 'mmlt' | 'restir';
export interface EstimatorSpec {
  name: EstimatorName;
  maxBounces: number;
}

export const ESTIMATOR_LABEL: Record<EstimatorName, string> = {
  plain: 'path tracing',
  aim: 'aim at light',
  nee: 'NEE',
  bdpt: 'BDPT',
  sms: 'SMS',
  mmlt: 'MMLT',
  restir: 'ReSTIR',
};

const NO_RR = 999;

/** The per-pixel estimators, as Integrators (null for the driver-backed ones). */
export function makeIntegrator(spec: EstimatorSpec): Integrator | null {
  const { maxBounces } = spec;
  switch (spec.name) {
    case 'plain':
      return new UnidirectionalPT({ maxBounces, rrStartDepth: NO_RR, sampleNEE: false });
    case 'aim':
      return new AimAtLightPT({ maxBounces });
    case 'nee':
      return new NEEPathTracer({ maxBounces, rrStartDepth: NO_RR, sampleNEE: true });
    case 'bdpt':
      return new BDPT({ maxBounces, rrStartDepth: NO_RR });
    default:
      return null;
  }
}

/** Whether pass k may run independently of pass k - 1 (false only for ReSTIR). */
export const exchangeable = (name: EstimatorName) => passesAreExchangeable(name === 'restir' ? 'restir' : 'pt');

/** A film and a way to spend a pass on it. */
export interface Runner {
  film: Film;
  pass(index: number): void;
  splatNorm(): number;
}

export function makeRunner(spec: EstimatorSpec, scene: Scene, width: number, height: number, seed: number): Runner {
  const film = new Film(width, height);
  const integrator = makeIntegrator(spec);
  if (integrator) {
    const sampler = new IndependentSampler(seed);
    return { film, pass: (i) => renderPass(scene, integrator, sampler, film, i), splatNorm: () => 1 };
  }
  // SMS, MMLT and ReSTIR through the repo's own renderer facade.
  const desc =
    spec.name === 'sms'
      ? ({ name: 'pt-sms', maxBounces: spec.maxBounces, rrStartDepth: NO_RR } as const)
      : spec.name === 'mmlt'
        ? ({ name: 'mmlt', maxBounces: spec.maxBounces } as const)
        : ({ name: 'restir', maxBounces: spec.maxBounces } as const);
  const r = createRenderer(desc, scene, film, { seed });
  return { film, pass: (i) => r.pass(i), splatNorm: () => r.splatNorm() };
}
