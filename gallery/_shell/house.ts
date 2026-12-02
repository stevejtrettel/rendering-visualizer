/**
 * House style for the stevejtrettel.site gallery, adapted from
 * elliptic-curve-viz/demos/_gallery/house.ts: the site's paper, ink and type,
 * a title block, one pill bar of controls.
 *
 * Copied from rendering-talk-visuals/gallery-solving/_shell/house.ts (the
 * series' shell), plus a pill-styled select and the dark plate.
 *
 * These pages draw light, so each picture sits on a dark plate (where there is
 * no light the room is black: that is the mathematics, not a theme); the page
 * around it is the site's paper. `?look=dark` puts the page in the dark too.
 */

export type Look = 'paper' | 'dark';
export const lookFromUrl = (): Look => (new URLSearchParams(location.search).get('look') === 'dark' ? 'dark' : 'paper');

const PALETTE = {
  paper: { bg: '#f7f5f0', ink: '#2c2c2c', secondary: '#6b6b6b', accent: '#3d5a80', border: '#ddd9d2', card: 'rgba(247,245,240,0.86)', onAccent: '#fff' },
  dark: { bg: '#1e1d1b', ink: '#d5d3cf', secondary: '#9a9894', accent: '#7a9abb', border: '#383735', card: 'rgba(30,29,27,0.78)', onAccent: '#1e1d1b' },
};
export const palette = (look: Look) => PALETTE[look];

export function installHouseStyle(look: Look): void {
  const p = palette(look);
  const fonts = document.createElement('link');
  fonts.rel = 'stylesheet';
  fonts.href = 'https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;0,500;1,400&family=IBM+Plex+Sans:wght@400;500&display=swap';
  document.head.appendChild(fonts);
  const css = document.createElement('style');
  css.textContent = `
    html, body { margin: 0; height: 100%; overflow: hidden; background: ${p.bg}; }
    canvas#stage { position: absolute; display: block; border-radius: 10px; box-shadow: 0 1px 2px rgba(0,0,0,0.06), 0 8px 28px rgba(40,36,30,0.10); touch-action: none; }
    .g-title { position: fixed; left: 28px; top: 22px; color: ${p.ink}; pointer-events: none; z-index: 5; }
    .g-title h1 { margin: 0; font: 500 22px/1.2 'EB Garamond', Georgia, serif; letter-spacing: 0.01em; }
    .g-title p { margin: 4px 0 0; font: italic 16px/1.35 'EB Garamond', Georgia, serif; color: ${p.secondary}; max-width: 60ch; }
    .g-card { background: ${p.card}; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); border: 1px solid ${p.border}; }
    .g-bar { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 5;
      display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-radius: 999px; white-space: nowrap; width: max-content; max-width: calc(100% - 32px); box-sizing: border-box;
      font: 400 13px/1 'IBM Plex Sans', 'Helvetica Neue', sans-serif; color: ${p.ink}; }
    .g-group { display: flex; align-items: center; gap: 2px; }
    .g-chip { white-space: nowrap; border: 0; background: none; font: inherit; color: ${p.secondary}; padding: 6px 10px; border-radius: 999px; cursor: pointer; }
    .g-chip:hover { color: ${p.ink}; }
    .g-chip.on { color: ${p.onAccent}; background: ${p.accent}; }
    .g-chip:disabled { opacity: 0.35; cursor: default; }
    .g-sep { width: 1px; height: 18px; background: ${p.border}; }
    .g-step { width: 28px; height: 28px; border-radius: 50%; border: 1px solid ${p.border}; background: none; color: ${p.ink}; cursor: pointer; font: 400 15px/1 'IBM Plex Sans', sans-serif; padding: 0; }
    .g-step:disabled { opacity: 0.3; cursor: default; }
    .g-play { width: 28px; height: 28px; border-radius: 50%; border: 1px solid ${p.border}; background: none; color: ${p.ink}; cursor: pointer; font-size: 10px; padding: 0; }
    .g-range { -webkit-appearance: none; appearance: none; width: 140px; height: 2px; background: ${p.border}; outline: none; }
    .g-range::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; border-radius: 50%; background: ${p.accent}; cursor: pointer; }
    .g-range::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: ${p.accent}; cursor: pointer; }
    .g-label { color: ${p.secondary}; font-size: 12px; }
    .g-readout { font: italic 17px/1 'EB Garamond', Georgia, serif; color: ${p.ink}; min-width: 2.4em; text-align: center; }
    .g-select { -webkit-appearance: none; appearance: none; border: 1px solid ${p.border}; background: none; color: ${p.ink}; font: inherit; padding: 5px 24px 5px 11px; border-radius: 999px; cursor: pointer;
      background-image: linear-gradient(45deg, transparent 50%, ${p.secondary} 50%), linear-gradient(135deg, ${p.secondary} 50%, transparent 50%);
      background-position: calc(100% - 13px) 52%, calc(100% - 9px) 52%; background-size: 4px 4px; background-repeat: no-repeat; }
    .g-select:focus-visible { outline: 2px solid ${p.accent}; outline-offset: 1px; }
    .g-plate { position: absolute; background: #000; border-radius: 10px; overflow: hidden; box-shadow: 0 1px 2px rgba(0,0,0,0.06), 0 8px 28px rgba(40,36,30,0.10); }
    .g-plate-text { font: 400 16px/1.3 'EB Garamond', Georgia, serif; color: #d9d1c2; }
    .g-plate-dim { color: #9a9287; }
    .g-note { position: fixed; left: 50%; transform: translateX(-50%); z-index: 4; text-align: center; pointer-events: none;
      font: italic 16px/1.35 'EB Garamond', Georgia, serif; color: ${p.secondary}; width: min(92vw, 70ch); }
    @media (max-width: 720px) {
      .g-bar { flex-wrap: wrap; justify-content: center; border-radius: 16px; width: calc(100% - 32px); max-width: none; box-sizing: border-box; bottom: 14px; white-space: normal; row-gap: 6px; }
      .g-title { left: 16px; top: 14px; right: 16px; }
      .g-title h1 { font-size: 20px; }
      .g-title p { font-size: 15px; }
      .g-sep { display: none; }
    }
  `;
  document.head.appendChild(css);
}

export function addTitle(title: string, caption: string): { el: HTMLDivElement; caption: (s: string) => void } {
  const el = document.createElement('div');
  el.className = 'g-title';
  const h = document.createElement('h1');
  h.textContent = title;
  const c = document.createElement('p');
  c.textContent = caption;
  el.append(h, c);
  document.body.appendChild(el);
  document.title = title;
  return { el, caption: (s) => (c.textContent = s) };
}

export function addBar(): HTMLDivElement {
  const bar = document.createElement('div');
  bar.className = 'g-bar g-card';
  document.body.appendChild(bar);
  return bar;
}

export const sep = (bar: HTMLElement) => {
  const s = document.createElement('div');
  s.className = 'g-sep';
  bar.append(s);
  return s;
};

/** A row of chips, one of which is on. */
export function chips<T extends string>(bar: HTMLElement, options: readonly { value: T; label: string }[], initial: T, onChange: (v: T) => void) {
  const g = document.createElement('div');
  g.className = 'g-group';
  bar.append(g);
  let value = initial;
  const buttons = options.map((o) => {
    const b = document.createElement('button');
    b.className = 'g-chip';
    b.type = 'button';
    b.textContent = o.label;
    b.addEventListener('click', () => set(o.value, true));
    g.append(b);
    return b;
  });
  const paint = () => options.forEach((o, i) => buttons[i]!.classList.toggle('on', o.value === value));
  function set(v: T, fire = false) {
    value = v;
    paint();
    if (fire) onChange(v);
  }
  paint();
  return { el: g, get value() { return value; }, set, buttons };
}

/** A single on/off chip. */
export function toggle(bar: HTMLElement, label: string, initial: boolean, onChange: (on: boolean) => void) {
  const b = document.createElement('button');
  b.className = 'g-chip';
  b.type = 'button';
  b.textContent = label;
  let on = initial;
  const paint = () => b.classList.toggle('on', on);
  b.addEventListener('click', () => {
    on = !on;
    paint();
    onChange(on);
  });
  paint();
  bar.append(b);
  return { el: b, get on() { return on; }, set(v: boolean) { on = v; paint(); } };
}

/** − readout + : a stepper over 0..max (an integer), with a formatter for the readout. */
export function stepper(bar: HTMLElement, opts: { label?: string; min: number; max: number; value: number; format?: (n: number) => string; onChange: (n: number) => void }) {
  const g = document.createElement('div');
  g.className = 'g-group';
  g.style.gap = '6px';
  if (opts.label) {
    const l = document.createElement('span');
    l.className = 'g-label';
    l.textContent = opts.label;
    g.append(l);
  }
  const minus = document.createElement('button');
  minus.className = 'g-step';
  minus.type = 'button';
  minus.textContent = '−';
  minus.setAttribute('aria-label', 'previous');
  const out = document.createElement('span');
  out.className = 'g-readout';
  const plus = document.createElement('button');
  plus.className = 'g-step';
  plus.type = 'button';
  plus.textContent = '+';
  plus.setAttribute('aria-label', 'next');
  g.append(minus, out, plus);
  bar.append(g);
  let value = opts.value;
  let max = opts.max;
  const fmt = opts.format ?? String;
  const paint = () => {
    out.innerHTML = fmt(value);
    minus.disabled = value <= opts.min;
    plus.disabled = value >= max;
  };
  const set = (n: number, fire = false) => {
    value = Math.max(opts.min, Math.min(max, n));
    paint();
    if (fire) opts.onChange(value);
  };
  minus.addEventListener('click', () => set(value - 1, true));
  plus.addEventListener('click', () => set(value + 1, true));
  paint();
  return { el: g, get value() { return value; }, set, setMax(m: number) { max = m; set(value); } };
}

/** A dropdown, styled as a pill. */
export function select<T extends string>(bar: HTMLElement, options: readonly { value: T; label: string }[], initial: T, onChange: (v: T) => void, aria?: string) {
  const s = document.createElement('select');
  s.className = 'g-select';
  if (aria) s.setAttribute('aria-label', aria);
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    s.append(opt);
  }
  s.value = initial;
  s.addEventListener('change', () => onChange(s.value as T));
  bar.append(s);
  return { el: s, get value() { return s.value as T; }, set(v: T) { s.value = v; } };
}

/** A small text label in the bar. */
export function barLabel(bar: HTMLElement, text: string) {
  const l = document.createElement('span');
  l.className = 'g-label';
  l.textContent = text;
  bar.append(l);
  return l;
}

/** A play/pause button. */
export function playButton(bar: HTMLElement, initial: boolean, onChange: (playing: boolean) => void) {
  const b = document.createElement('button');
  b.className = 'g-play';
  b.type = 'button';
  let playing = initial;
  const paint = () => {
    b.textContent = playing ? '❚❚' : '▶';
    b.setAttribute('aria-label', playing ? 'pause' : 'play');
  };
  b.addEventListener('click', () => {
    playing = !playing;
    paint();
    onChange(playing);
  });
  paint();
  bar.append(b);
  return { el: b, get playing() { return playing; }, set(p: boolean) { playing = p; paint(); } };
}

/** A slider. */
export function slider(bar: HTMLElement, opts: { label?: string; min: number; max: number; step: number; value: number; width?: number; onInput: (x: number) => void }) {
  const g = document.createElement('div');
  g.className = 'g-group';
  g.style.gap = '8px';
  if (opts.label) {
    const l = document.createElement('span');
    l.className = 'g-label';
    l.textContent = opts.label;
    g.append(l);
  }
  const r = document.createElement('input');
  r.type = 'range';
  r.className = 'g-range';
  r.min = String(opts.min);
  r.max = String(opts.max);
  r.step = String(opts.step);
  r.value = String(opts.value);
  if (opts.width) r.style.width = `${opts.width}px`;
  r.addEventListener('input', () => opts.onInput(Number(r.value)));
  g.append(r);
  bar.append(g);
  return { el: g, input: r, set(x: number) { r.value = String(x); } };
}
