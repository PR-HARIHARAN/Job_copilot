"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, HTMLAttributes } from "react";

/**
 * - `think`: every bar sways on its own blend of slow waves, tallest in the middle, like a voice speaking.
 * - `idle`: the bars breathe together, a little from the middle out, barely rising.
 * - `process`: a steady wave marches left to right through every bar.
 * - `load`: each bar bounces in turn, left to right, then the row rests.
 * - `read`: a small wave scans left to right, lighting bars more than growing them.
 * - `write`: bars are typed left to right in bursts of three, each leaving a short mark, then wiped in order.
 * - `upload`: bars rise from their floor up to `progress`, the leading bar pulsing; with no `progress` it loops.
 * - `edit`: a cursor jumps between spots; the bar there pops and its neighbors ripple.
 * - `plan`: the row is cut into `steps` runs; done steps hold grown and the `current` one sweeps.
 * - `reason`: two waves set off from either end, cross in the middle and carry on.
 * - `search`: a narrow head hunts across the row, running ahead and backing up, then hunts its way back.
 * - `ping`: a pulse leaves the middle for both ends, waits, and comes back, like a request and its response.
 */
export type WaveBarsAnimation = WaveAnimation;

export interface WaveBarsProps extends Omit<HTMLAttributes<HTMLDivElement>, "color"> {
  /** Which animation the row runs. Changing it morphs the bars from the old animation into the new one; every other prop keeps its value. */
  animation?: WaveBarsAnimation;
  /** Number of bars in the row (3–32). */
  bars?: number;
  /** Width of each bar in px. Width and gap shrink together if the row would overflow. */
  barWidth?: number;
  /** Space between bars in px. */
  gap?: number;
  /** Corner radius of each bar in px; half the width makes pills. */
  radius?: number;
  /** Height of a resting bar in px. */
  minHeight?: number;
  /** Height of a bar at the peak of the motion in px. */
  maxHeight?: number;
  /** Seconds for one bar's motion (think, idle and process: one loop). Left out, each animation uses its own. */
  duration?: number;
  /** Seconds between one bar starting and the next. Left out, each animation uses its own. */
  stagger?: number;
  /** upload: how much has uploaded (0–1); leave it out to loop. */
  progress?: number;
  /** plan: steps in the plan (2–8). */
  steps?: number;
  /** plan: the step running now, counting from 0. */
  current?: number;
  /** Where the bars grow from: `center` up and down from the middle, `bottom` up from a shared floor. */
  align?: WaveAlign;
  /** Canvas size in px (the loader is square). */
  size?: number;
  /** Bar color, any CSS color. */
  color?: string;
  /** Opacity of resting bars (0–1). Bars at the peak are always 1. */
  minOpacity?: number;
  /** Coast to a stop on the current frame. Turning it back off eases the animation back up to speed. */
  paused?: boolean;
  /** Accessible name; the wrapper is role="status". */
  label?: string;
}

type Settings = WaveSettings & { animation: WaveBarsAnimation };

/** Every number the drawing reads, plus how much of each animation is on screen. */
function targetsOf(s: Settings) {
  return { ...waveTargets(s), ...mixTargets(WAVE_ANIMATIONS, s.animation) };
}

function scene() {
  // Every animation lifts the same bars, so a switch glides each bar's lift from one animation into the next.
  // One weights object per loader, refilled each frame, so drawing allocates nothing.
  const mix: WaveMix = {};
  return waveScene<Settings, MixKey<WaveBarsAnimation>>((v) => {
    mix.think = v.mix_think;
    mix.idle = v.mix_idle;
    mix.process = v.mix_process;
    mix.load = v.mix_load;
    mix.read = v.mix_read;
    mix.write = v.mix_write;
    mix.upload = v.mix_upload;
    mix.edit = v.mix_edit;
    mix.plan = v.mix_plan;
    mix.reason = v.mix_reason;
    mix.search = v.mix_search;
    mix.ping = v.mix_ping;
    return mix;
  });
}

export function WaveBars({
  animation = "think",
  bars = 9,
  barWidth = 6,
  gap = 6,
  radius = 3,
  minHeight = 15,
  maxHeight = 60,
  duration,
  stagger,
  progress,
  steps = 3,
  current = 1,
  align = "center",
  size = 160,
  color = "#e4e4e7",
  minOpacity = 0.35,
  paused = false,
  label = "Loading",
  ...rest
}: WaveBarsProps) {
  const active = WAVE_ANIMATIONS.includes(animation) ? animation : "think";
  // Timing left out follows the animation, so each one moves at its own pace; a switch glides it across.
  const timing = WAVE_TIMING[active];
  const settings: Settings = {
    animation: active,
    bars,
    barWidth,
    gap,
    radius,
    minHeight,
    maxHeight,
    duration: duration ?? timing.duration,
    stagger: stagger ?? timing.stagger,
    progress,
    steps,
    current,
    align,
    size,
    color,
    minOpacity,
    paused,
  };
  // A switch moves each bar's lift on screen, so it takes the blend time. Built once and shared, not every render.
  return <LoaderCanvas settings={settings} targets={targetsOf} shape={waveShape} settle={waveBlendSettle(BLEND_SETTLE)} scene={scene} label={label} {...rest} />;
}

export default WaveBars;

let probe: CanvasRenderingContext2D | null = null;

/** Resolves any CSS color to sRGB [r, g, b, a] by painting it into one pixel, so it can be blended. */
function parseColor(color: string): [number, number, number, number] {
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!probe) return [228, 228, 231, 1];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000"; // An invalid color leaves fillStyle as it was, so start from a known one.
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

/** A CSS color as glide targets, so a color change blends instead of jumping. */
function colorTargets(color: string) {
  const [red, green, blue, alpha] = parseColor(color);
  return { red, green, blue, alpha };
}

/** The blended color as an opaque CSS color; its alpha is applied per dot through globalAlpha. */
function rgb(v: { red: number; green: number; blue: number }) {
  return `rgb(${v.red} ${v.green} ${v.blue})`;
}

/** A CSS `cubic-bezier(x1, y1, x2, y2)` as a function of progress 0..1. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const curveX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const curveY = (s: number) => ((ay * s + by) * s + cy) * s;
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // Newton's method finds the curve parameter whose x is `t`; bisection catches the flat spots.
    let s = t;
    for (let i = 0; i < 6; i++) {
      const dx = curveX(s) - t;
      const slope = slopeX(s);
      if (Math.abs(dx) < 1e-6) return curveY(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= dx / slope;
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 20; i++) {
      const x = curveX(s);
      if (Math.abs(x - t) < 1e-6) break;
      if (x < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return curveY(s);
  };
}

/** Strong ease-out, `cubic-bezier(0.23, 1, 0.32, 1)`: for things arriving or leaving. */
const easeOut = cubicBezier(0.23, 1, 0.32, 1);

/** Strong ease-in-out, `cubic-bezier(0.77, 0, 0.175, 1)`: for things moving or morphing on screen. */
const easeInOut = cubicBezier(0.77, 0, 0.175, 1);

/**
 * Glide times are a spring's time constant, not a duration: a glide is about 90% of the way to its target
 * after twice its time, so `SETTLE` reads as a ~240ms change.
 */

/** Seconds (roughly) a changed prop takes to glide to its new value: size, spacing, timing and the like. */
const SETTLE = 0.12;

/** Color and opacity: faster, since nothing moves (~150ms). */
const FADE_SETTLE = 0.075;

/** Changing animation: one motion blending into the next (~300ms). */
const BLEND_SETTLE = 0.15;

/** Pausing: seconds (roughly) the animation takes to coast to a stop (~300ms). */
const STOP_SETTLE = 0.15;

/** Resuming: seconds (roughly) the animation takes to get back up to speed (~400ms). */
const START_SETTLE = 0.2;

/** A value that glides toward its target on a critically damped spring: no jump, no overshoot. */
type Glide = { value: number; velocity: number; target: number };

function glide(value: number): Glide {
  return { value, velocity: 0, target: value };
}

function snap(g: Glide) {
  g.value = g.target;
  g.velocity = 0;
}

/** Moves `g` toward its target. Returns false once it has arrived and is at rest. */
function stepGlide(g: Glide, dt: number, time: number) {
  if (g.value === g.target && g.velocity === 0) return false;
  const omega = 2 / time;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = g.value - g.target;
  const temp = (g.velocity + omega * change) * dt;
  g.velocity = (g.velocity - omega * temp) * decay;
  g.value = g.target + (change + temp) * decay;
  if (Math.abs(g.value - g.target) < 1e-3 && Math.abs(g.velocity) < 1e-3) snap(g);
  return true;
}

/** The glided value of every target, plus the canvas `size` and the pause `rate` (0 paused, 1 running). */
type Values<K extends string> = Record<K | "size" | "rate", number>;

/** What a scene sees each frame. `layers` holds every shape on screen; more than one while a change cross-fades. */
interface Frame<S, K extends string, L> {
  settings: S;
  v: Values<K>;
  layers: { shape: L; fade: number }[];
  size: number;
  /** The viewer asked for reduced motion: the clock holds still, so a scene that ends somewhere should jump there. */
  reduced: boolean;
}

interface Scene<S, K extends string, L> {
  /** Moves the scene's own clock on by `dt` seconds. Scale by `v.rate` so pausing coasts to a stop. */
  advance?(dt: number, frame: Frame<S, K, L>): void;
  /** Paints one frame onto a cleared canvas, already scaled to `size` px. */
  draw(ctx: CanvasRenderingContext2D, frame: Frame<S, K, L>): void;
}

interface LoaderCanvasProps<S extends { size: number; paused: boolean }, K extends string, L>
  extends Omit<HTMLAttributes<HTMLDivElement>, "color"> {
  /** The latest props. Read by `targets` and `shape` on every render, and by the scene every frame. */
  settings: S;
  /** Every number the scene reads, as the latest settings want it. Each glides to its new value. */
  targets: (s: NoInfer<S>) => Record<K, number>;
  /**
   * Geometry rebuilt when its key changes. The old shape's fade glides to 0 while the new one's glides to 1:
   * a plain cross-fade, unless `morph` links the two so the scene can move one into the other.
   */
  shape?: {
    key: (s: NoInfer<S>) => string;
    build: (s: NoInfer<S>) => L;
    /** Called when `to` replaces `from`, whose fade is `fade` at that moment. */
    morph?: (from: L, to: L, fade: number) => void;
    /** Seconds (roughly) a shape change takes. Defaults to `BLEND_SETTLE`. */
    settle?: number;
  };
  /** Seconds (roughly) each target takes to glide to a new value, by key. Unlisted keys take `SETTLE`. */
  settle?: Partial<Record<NoInfer<K> | "size", number>>;
  /** Seconds (roughly) pausing takes to coast to a stop, and resuming to get back up to speed. */
  pause?: { stop: number; start: number };
  /** Called once on mount; the returned scene keeps its own clock between frames. */
  scene: () => Scene<NoInfer<S>, K, L>;
  label: string;
}

/**
 * A square canvas that runs a scene: props glide instead of jumping, pausing coasts, shape changes
 * cross-fade or morph, reduced motion holds still, and the loop sleeps once nothing is moving.
 */
function LoaderCanvas<S extends { size: number; paused: boolean }, K extends string, L>({
  settings,
  targets,
  shape,
  settle,
  pause,
  scene,
  label,
  className,
  style,
  ...rest
}: LoaderCanvasProps<S, K, L>) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Only the first size reaches the DOM through React; after that the loop glides it.
  const [initialSize] = useState(settings.size);
  const latest = useRef({ settings, targets, shape, settle, pause, scene });
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    latest.current = { settings, targets, shape, settle, pause, scene };
    wakeRef.current?.();
  });

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrapper || !canvas || !ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const { settings: first, shape: shapeOf, scene: makeScene } = latest.current;
    const sceneNow = makeScene();
    const glides = {} as Record<string, Glide>;
    const v = {} as Values<K>;
    let shapes = shapeOf ? [{ key: shapeOf.key(first), shape: shapeOf.build(first), fade: glide(1) }] : [];
    const frameInfo: Frame<S, K, L> = { settings: first, v, layers: [], size: 1, reduced: reduceMotion.matches };
    let shownSize = -1;
    let frame = 0;
    let last = 0;
    // Off screen or in a hidden tab, the loop sleeps; it picks up where it left off once seen again.
    // Starts asleep: the observer's first report wakes it, so a page of loaders only paints the ones in view.
    let onScreen = false;
    const visible = () => onScreen && document.visibilityState === "visible";

    const targetsNow = () => {
      const { settings: s, targets } = latest.current;
      return { ...targets(s), size: s.size, rate: s.paused ? 0 : 1 } as Record<string, number>;
    };
    for (const [k, value] of Object.entries(targetsNow())) glides[k] = glide(value);
    // Target keys stay the same while mounted, so the loop walks these lists instead of building new ones a frame.
    const glideKeys = Object.keys(glides);
    const glideList = glideKeys.map((k) => glides[k]);
    // The layers the scene sees, refilled in place each frame.
    const layers: { shape: L; fade: number }[] = [];
    frameInfo.layers = layers;

    /** Refreshes what the scene reads from the glides and shapes. */
    const read = () => {
      for (let i = 0; i < glideKeys.length; i++) (v as Record<string, number>)[glideKeys[i]] = glideList[i].value;
      frameInfo.settings = latest.current.settings;
      layers.length = shapes.length;
      for (let i = 0; i < shapes.length; i++) {
        const layer = (layers[i] ??= { shape: shapes[i].shape, fade: 0 });
        layer.shape = shapes[i].shape;
        layer.fade = shapes[i].fade.value;
      }
      frameInfo.size = Math.max(1, v.size);
      frameInfo.reduced = reduceMotion.matches;
    };

    const sync = () => {
      const { settings: s, shape: shapeOf } = latest.current;
      for (const [k, value] of Object.entries(targetsNow())) glides[k].target = value;
      if (shapeOf) {
        const key = shapeOf.key(s);
        if (key !== shapes[shapes.length - 1].key) {
          for (const shape of shapes) shape.fade.target = 0;
          const fade = glide(0);
          fade.target = 1;
          const prev = shapes[shapes.length - 1];
          const next = { key, shape: shapeOf.build(s), fade };
          shapeOf.morph?.(prev.shape, next.shape, prev.fade.value);
          shapes.push(next);
        }
      }
      // Reduced motion: hold still and apply changes at once.
      if (reduceMotion.matches) {
        glides.rate.target = 0;
        for (const g of Object.values(glides)) snap(g);
        for (const shape of shapes) snap(shape.fade);
      }
    };

    const draw = () => {
      read();
      const size = frameInfo.size;
      if (size !== shownSize) {
        shownSize = size;
        wrapper.style.width = wrapper.style.height = `${size}px`;
        canvas.style.width = canvas.style.height = `${size}px`;
        const px = Math.round(size * dpr);
        // Both sides: a fresh canvas is 300×150, so its width alone can already match (size 150 at 2x).
        if (canvas.width !== px || canvas.height !== px) canvas.width = canvas.height = px;
      }
      ctx.setTransform(canvas.width / size, 0, 0, canvas.width / size, 0, 0);
      ctx.clearRect(0, 0, size, size);
      sceneNow.draw(ctx, frameInfo);
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      let moving = false;
      const times: Partial<Record<string, number>> = latest.current.settle ?? {};
      const pauseTimes = latest.current.pause;
      for (let i = 0; i < glideKeys.length; i++) {
        const k = glideKeys[i];
        const g = glideList[i];
        // Stopping and starting take their own times; every other target its own, else `SETTLE`.
        const time =
          k === "rate"
            ? g.target > 0
              ? (pauseTimes?.start ?? START_SETTLE)
              : (pauseTimes?.stop ?? STOP_SETTLE)
            : (times[k] ?? SETTLE);
        if (stepGlide(g, dt, time)) moving = true;
      }
      const shapeSettle = latest.current.shape?.settle ?? BLEND_SETTLE;
      let gone = false;
      for (const shape of shapes) {
        if (stepGlide(shape.fade, dt, shapeSettle)) moving = true;
        if (shape.fade.target <= 0 && shape.fade.value <= 0) gone = true;
      }
      // Only rebuilt on the frame a faded-out shape finishes, not every frame.
      if (gone) shapes = shapes.filter((shape) => shape.fade.target > 0 || shape.fade.value > 0);

      if (sceneNow.advance) {
        read();
        sceneNow.advance(dt, frameInfo);
      }
      draw();
      // Sleep once everything has settled and the animation is paused, or nobody can see it.
      frame = visible() && (moving || glides.rate.value > 0) ? requestAnimationFrame(tick) : 0;
    };

    const wake = () => {
      sync();
      if (frame || !visible()) return;
      last = 0;
      frame = requestAnimationFrame(tick);
    };

    const sleepOrWake = () => {
      if (visible()) wake();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        onScreen = entries[entries.length - 1].isIntersecting;
        sleepOrWake();
      },
      { rootMargin: "64px" },
    );
    observer.observe(wrapper);

    wakeRef.current = wake;
    reduceMotion.addEventListener("change", wake);
    document.addEventListener("visibilitychange", sleepOrWake);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      wakeRef.current = null;
      observer.disconnect();
      reduceMotion.removeEventListener("change", wake);
      document.removeEventListener("visibilitychange", sleepOrWake);
    };
  }, []);

  const wrapperStyle: CSSProperties = { width: initialSize, height: initialSize, ...style };

  return (
    <div ref={wrapperRef} role="status" aria-label={label} className={className} style={wrapperStyle} {...rest}>
      <canvas ref={canvasRef} style={{ width: initialSize, height: initialSize, display: "block" }} />
    </div>
  );
}

/** Props every wave row takes. */
interface WaveSettings {
  bars: number;
  barWidth: number;
  gap: number;
  radius: number;
  minHeight: number;
  maxHeight: number;
  duration: number;
  stagger: number;
  size: number;
  color: string;
  minOpacity: number;
  paused: boolean;
  /** Where the bars grow from: their middle, like a voice meter, or a shared floor, like an equalizer. */
  align?: WaveAlign;
  /** How much has uploaded (0–1); left out, upload loops. Only upload reads it. */
  progress?: number;
  /** Steps in the plan, each a run of bars. Only plan reads it. */
  steps?: number;
  /** The step running now, counting from 0; earlier steps show as done. Only plan reads it. */
  current?: number;
}

/** `center` grows each bar up and down from the middle; `bottom` stands every bar on one floor. */
type WaveAlign = "center" | "bottom";

/**
 * - `think`: every bar sways on its own blend of slow waves, tallest in the middle, like a voice speaking.
 * - `idle`: the bars breathe together, a little from the middle out, barely rising.
 * - `process`: a steady wave marches left to right through every bar.
 * - `load`: each bar bounces in turn, left to right, then the row rests.
 * - `read`: a small wave scans left to right, lighting bars more than growing them, like eyes down a line.
 * - `write`: bars are typed left to right in bursts of three, each leaving a short mark; then the marks are wiped.
 * - `upload`: bars rise from their floor left to right up to `progress`, the leading bar pulsing; with no
 *   `progress` it fills and drains on a loop.
 * - `edit`: a cursor jumps between spots; the bar there pops and its neighbors ripple.
 * - `plan`: the row is cut into `steps` runs; done steps hold grown, the `current` one sweeps, the rest wait.
 * - `reason`: two waves set off from either end, cross in the middle and carry on, like weighing two sides.
 * - `search`: a narrow head hunts across the row, running ahead and backing up, then hunts its way back.
 * - `ping`: a pulse leaves the middle for both ends, waits, and comes back, like a request and its response.
 */
type WaveAnimation = "think" | "idle" | "process" | "load" | "read" | "write" | "upload" | "edit" | "plan" | "reason" | "search" | "ping";

const WAVE_ANIMATIONS: WaveAnimation[] = ["think", "idle", "process", "load", "read", "write", "upload", "edit", "plan", "reason", "search", "ping"];

/** Each animation's own `duration` and `stagger`, in seconds. The single loaders and the group default to these. */
const WAVE_TIMING: Record<WaveAnimation, { duration: number; stagger: number }> = {
  think: { duration: 2.4, stagger: 0.3 },
  idle: { duration: 2.6, stagger: 0.08 },
  process: { duration: 1.2, stagger: 0.14 },
  load: { duration: 0.42, stagger: 0.1 },
  read: { duration: 0.36, stagger: 0.12 },
  write: { duration: 0.2, stagger: 0.07 },
  upload: { duration: 0.2, stagger: 0.07 },
  edit: { duration: 0.5, stagger: 0.06 },
  plan: { duration: 0.3, stagger: 0.09 },
  reason: { duration: 0.4, stagger: 0.1 },
  search: { duration: 0.3, stagger: 0.09 },
  ping: { duration: 0.3, stagger: 0.07 },
};

/** How each animation spends its growth: `grow` is the share of the full height it reaches, `up` grows from the floor. */
const WAVE_SPEND: Record<WaveAnimation, { grow: number; up: number }> = {
  think: { grow: 1, up: 0 },
  idle: { grow: 1, up: 0 },
  process: { grow: 1, up: 0 },
  load: { grow: 1, up: 0 },
  // Reading lights the bars more than it grows them.
  read: { grow: 0.35, up: 0 },
  write: { grow: 1, up: 0 },
  // An upload rises from the floor, so it reads as going up.
  upload: { grow: 1, up: 1 },
  edit: { grow: 1, up: 0 },
  plan: { grow: 1, up: 0 },
  reason: { grow: 1, up: 0 },
  search: { grow: 1, up: 0 },
  ping: { grow: 1, up: 0 },
};

/** Every number the drawing reads, as the latest props want it. */
function waveTargets(s: WaveSettings) {
  return {
    ...colorTargets(s.color),
    barWidth: s.barWidth,
    gap: s.gap,
    radius: s.radius,
    minHeight: s.minHeight,
    maxHeight: s.maxHeight,
    duration: s.duration,
    stagger: s.stagger,
    minOpacity: s.minOpacity,
    // 0 grows from the middle, 1 from a shared floor; it glides, so a switch eases the row from one to the other.
    bottom: s.align === "bottom" ? 1 : 0,
    // Whether a progress was given, so leaving it out glides back to the looping upload.
    determinate: s.progress === undefined ? 0 : 1,
    progress: Math.min(1, Math.max(0, s.progress ?? 0)),
    steps: Math.min(8, Math.max(2, s.steps ?? 3)),
    current: Math.max(0, s.current ?? 1),
  };
}

type WaveKey = keyof ReturnType<typeof waveTargets>;

/** Seconds (roughly) each prop takes to glide: color and opacity fade quickly, geometry and timing take `SETTLE`. */
const waveSettle: Partial<Record<WaveKey | "size", number>> = {
  red: FADE_SETTLE,
  green: FADE_SETTLE,
  blue: FADE_SETTLE,
  alpha: FADE_SETTLE,
  minOpacity: FADE_SETTLE,
  barWidth: SETTLE,
  gap: SETTLE,
  radius: SETTLE,
  minHeight: SETTLE,
  maxHeight: SETTLE,
  duration: SETTLE,
  stagger: SETTLE,
  bottom: SETTLE,
  determinate: SETTLE,
  progress: SETTLE,
  steps: SETTLE,
  current: SETTLE,
  size: SETTLE,
};

let waveBlend: Partial<Record<WaveKey | `mix_${WaveAnimation}` | "size", number>> | null = null;

/** `waveSettle` plus a blend time for every animation's mix weight, for the group. Built once, then shared. */
function waveBlendSettle(blend: number) {
  waveBlend ??= { ...waveSettle, ...Object.fromEntries(WAVE_ANIMATIONS.map((a) => [`mix_${a}`, blend])) };
  return waveBlend;
}

/** The bar count, clamped to 3–32. */
function waveCountOf(s: WaveSettings) {
  return Math.min(32, Math.max(3, Math.round(s.bars)));
}

/** A bar count can't be fractional, so a change cross-fades the old row out while the new one fades in. */
const waveShape = {
  key: (s: WaveSettings) => String(waveCountOf(s)),
  build: waveCountOf,
  settle: FADE_SETTLE,
};

/** How much of each animation is on screen (0–1). Animations left out are off. */
type WaveMix = Partial<Record<WaveAnimation, number>>;

const WAVE_TAU = Math.PI * 2;

/** Share of a pop spent snapping up; the rest is the bar settling back. */
const WAVE_POP_ATTACK = 0.2;

/** Bars typed in one burst before the pause; three keeps a burst inside the 3–4 units that may move at once. */
const WAVE_WRITE_BURST = 3;

/** How tall a typed bar stays, as a share of its full growth. */
const WAVE_WRITE_INK = 0.35;

/** Where the edit cursor lands each turn, as a share of the row, so it reads as jumping about a file. */
const WAVE_EDIT_SPOTS = [0.3, 0.8, 0.1, 0.6, 0.95, 0.45];

/** Neighbors an edit ripples on each side, and how much of the pop each step out keeps. */
const WAVE_EDIT_REACH = 2;

const WAVE_EDIT_FALLOFF = 0.45;

/** Where the search head stops on its way across and back, as a share of the row: on, back a little, on again. */
const WAVE_SEEK_KEYS = [0, 0.42, 0.28, 0.72, 0.58, 1, 0.6, 0.74, 0.3, 0.44, 0];

/** How grown a finished plan step holds. */
const WAVE_PLAN_DONE = 0.4;

/** How far idle breathing rises, as a share of the full growth. */
const WAVE_IDLE_DEPTH = 0.22;

function waveClamp(t: number) {
  return Math.min(1, Math.max(0, t));
}

/** A raised cosine: a smooth bump with no jolt at rest or at the peak, so a wave reads as one swell. */
function waveSwell(local: number, duration: number) {
  return local >= 0 && local < duration ? 0.5 - 0.5 * Math.cos((WAVE_TAU * local) / duration) : 0;
}

/** Snaps up on the strong ease-out, then settles back on its mirror image, so the fall lingers instead of cutting off. */
function wavePop(u: number) {
  if (u < 0 || u >= 1) return 0;
  return u < WAVE_POP_ATTACK ? easeOut(u / WAVE_POP_ATTACK) : 1 - easeOut((u - WAVE_POP_ATTACK) / (1 - WAVE_POP_ATTACK));
}

/** Seconds the search head spends on one leg between keys: at least two staggers, else its distance in bars. */
function waveSeekLeg(j: number, bars: number, stagger: number) {
  return Math.max(2 * stagger, Math.abs(WAVE_SEEK_KEYS[j + 1] - WAVE_SEEK_KEYS[j]) * (bars - 1) * stagger);
}

/** Seconds each animation's loop takes, so its phase can advance by rate and stay put when timing changes. */
interface WaveCycles {
  think: number;
  idle: number;
  process: number;
  load: number;
  read: number;
  write: number;
  upload: number;
  pulse: number;
  edit: number;
  plan: number;
  reason: number;
  seek: number;
  ping: number;
  /** Seconds from one write burst to the next, and when the wipe starts. Not clocks; the write reads them. */
  writeBurst: number;
  writeWipe: number;
}

type WaveClock = Exclude<keyof WaveCycles, "writeBurst" | "writeWipe">;

const WAVE_CLOCKS: readonly WaveClock[] = ["think", "idle", "process", "load", "read", "write", "upload", "pulse", "edit", "plan", "reason", "seek", "ping"];

/**
 * Fills `out` with each loop's length for `bars` bars. It writes in place, since it runs every frame for every loader
 * on the page and a fresh object each time would only feed the garbage collector.
 */
function waveCyclesInto(out: WaveCycles, bars: number, v: Values<WaveKey>) {
  const stagger = Math.max(0.01, v.stagger);
  const duration = Math.max(0.05, v.duration);
  const sweep = (bars - 1) * stagger;
  let seek = 0;
  for (let j = 0; j < WAVE_SEEK_KEYS.length - 1; j++) seek += waveSeekLeg(j, bars, stagger);
  // A write types bursts of `WAVE_WRITE_BURST` keystrokes `stagger` apart, with a burst-long pause between. Once every
  // bar is typed it holds for a pause, wipes the marks left to right at twice the pace, and pauses again.
  const pause = WAVE_WRITE_BURST * stagger;
  const burst = WAVE_WRITE_BURST * stagger + pause;
  const lastKey = Math.floor((bars - 1) / WAVE_WRITE_BURST) * burst + ((bars - 1) % WAVE_WRITE_BURST) * stagger;
  const wipe = lastKey + duration + pause;
  // The voice blend repeats once a duration; its waves run at whole multiples of it, so the loop is seamless.
  out.think = duration;
  out.idle = duration;
  out.process = duration;
  // Every bar bounces in turn, then the row rests for one bounce.
  out.load = sweep + 2 * duration;
  // The scan runs off the right end, waits a few bars' time, and starts again at the left.
  out.read = sweep + duration + 3 * stagger;
  out.write = wipe + sweep / 2 + duration + pause;
  out.writeBurst = burst;
  out.writeWipe = wipe;
  // A looping upload: fill left to right, hold full for one push, drain in the same order, hold empty for one push.
  out.upload = 2 * (sweep + 2 * duration);
  // The upload's leading bar pulses every four pushes.
  out.pulse = 4 * duration;
  out.edit = WAVE_EDIT_SPOTS.length * (duration + 2 * WAVE_EDIT_REACH * stagger);
  // One sweep through the current step.
  out.plan = (bars / Math.min(8, Math.max(2, v.steps))) * stagger + duration;
  // Both waves cross the row, then it rests for one push.
  out.reason = sweep + 2 * duration;
  out.seek = seek;
  // Out to both ends, wait two pushes, back to the middle, wait two pushes before the next request.
  out.ping = sweep + 6 * duration;
  return out;
}

/**
 * A row of upright bars, counted left to right. Each animation gives every bar a lift (0–1) from its place in the
 * row; `mix` says how much of each animation is on screen. It is read every frame, so a switch glides one
 * animation's lifts into the next.
 */
function waveScene<S extends WaveSettings, K extends string>(mix: (v: Values<K | WaveKey>) => WaveMix): Scene<S, K | WaveKey, number> {
  // How far through its loop each clock has come (0–1). Advancing by rate keeps the motion in place while the
  // timing or bar count changes, and lets pausing coast to a stop.
  const phase = { think: 0, idle: 0, process: 0, load: 0, read: 0, write: 0, upload: 0, pulse: 0, edit: 0, plan: 0, reason: 0, seek: 0, ping: 0 } satisfies Record<WaveClock, number>;
  // Reused every frame, so a running loader allocates nothing.
  const cycles = { ...phase, writeBurst: 0, writeWipe: 0 } satisfies WaveCycles;
  // The animations on screen this frame, with their weights. Usually one; two while a switch blends.
  const live: WaveAnimation[] = [];
  const liveWeight: number[] = [];

  return {
    advance(dt, { v, settings }) {
      waveCyclesInto(cycles, waveCountOf(settings), v);
      for (const k of WAVE_CLOCKS) phase[k] = (phase[k] + (dt * v.rate) / cycles[k]) % 1;
    },
    draw(ctx, { v, size, layers }) {
      const weights = mix(v);
      live.length = 0;
      liveWeight.length = 0;
      for (const name of WAVE_ANIMATIONS) {
        const w = weights[name] ?? 0;
        if (w <= 0) continue;
        live.push(name);
        liveWeight.push(w);
      }
      if (live.length === 0) return;
      const searching = (weights.search ?? 0) > 0;
      const mid = size / 2;
      const bottom = waveClamp(v.bottom);
      const stagger = Math.max(0.01, v.stagger);
      const minOpacity = v.minOpacity;
      // Leave a pixel round the edge so the tallest bar never touches it.
      const tallest = Math.min(Math.max(1, v.maxHeight), size - 4);
      const rest = Math.min(Math.max(1, v.minHeight), tallest);
      const range = tallest - rest;

      ctx.fillStyle = rgb(v);
      for (const { shape: bars, fade } of layers) {
        // Shrink width and gap together when the row would run past the edges.
        let width = Math.max(0.5, v.barWidth);
        let gap = Math.max(0, v.gap);
        const span = bars * width + (bars - 1) * gap;
        if (span > size - 4) {
          const fit = (size - 4) / span;
          width *= fit;
          gap *= fit;
        }
        const left = mid - (bars * width + (bars - 1) * gap) / 2;
        waveCyclesInto(cycles, bars, v);
        const duration = Math.max(0.05, v.duration);
        const last = bars - 1;
        const center = last / 2;

        const thinkT = phase.think;
        const idleTime = phase.idle * cycles.idle;
        const processT = phase.process;
        const loadTime = phase.load * cycles.load;
        const readTime = phase.read * cycles.read;
        const writeTime = phase.write * cycles.write;
        const uploadTime = phase.upload * cycles.upload;
        const drain = cycles.upload / 2;
        const pulse = waveSwell(phase.pulse * cycles.pulse, duration);
        const filled = waveClamp(v.progress) * bars;
        // Which spot the edit cursor is on, and how long it has been there.
        const editSlot = cycles.edit / WAVE_EDIT_SPOTS.length;
        const editTime = phase.edit * cycles.edit;
        const editTurn = Math.min(WAVE_EDIT_SPOTS.length - 1, Math.floor(editTime / editSlot));
        const editSpot = Math.round(WAVE_EDIT_SPOTS[editTurn] * last);
        const editLocal = editTime - editTurn * editSlot;
        const steps = Math.min(8, Math.max(2, v.steps));
        const planTime = phase.plan * cycles.plan;
        const reasonTime = phase.reason * cycles.reason;
        // The search head eases between keys, since it moves on screen. Only worked out while search is showing:
        // the ease is a curve solve, not worth paying for every other animation.
        let seekLeft = phase.seek * cycles.seek;
        let seekHead = 0;
        for (let j = 0; searching && j < WAVE_SEEK_KEYS.length - 1; j++) {
          const leg = waveSeekLeg(j, bars, stagger);
          if (seekLeft <= leg || j === WAVE_SEEK_KEYS.length - 2) {
            const u = waveClamp(seekLeft / leg);
            seekHead = (WAVE_SEEK_KEYS[j] + (WAVE_SEEK_KEYS[j + 1] - WAVE_SEEK_KEYS[j]) * easeInOut(u)) * last;
            break;
          }
          seekLeft -= leg;
        }
        // The seek's bump is `duration ÷ stagger` bars wide, centered on the head, since it travels both ways.
        const seekWidth = Math.max(1, duration / stagger);
        const pingTime = phase.ping * cycles.ping;
        const half = center * stagger;
        const pingBack = half + 3 * duration;

        for (let i = 0; i < bars; i++) {
          // How far the bar is from the middle of the row (0–1).
          const fromCenter = last > 0 ? Math.abs(i - center) / center : 0;
          let grow = 0;
          let up = 0;
          let glow = 0;
          // How much of the row stands on a floor: the weight of animations that grow upward, lift or not.
          let floor = 0;

          for (let a = 0; a < live.length; a++) {
            const name = live[a];
            const w = liveWeight[a];
            let lift = 0;
            // How lit the bar is, when that differs from how far it grows.
            let light: number | undefined;
            switch (name) {
              case "think": {
                // Three waves at one, two and three times the loop, each offset along the row by its own amount, so
                // no two bars move alike. The middle stands tallest, like the loudest band of a voice.
                const o = (i * stagger) / duration;
                const a = 0.5 + 0.5 * Math.sin(WAVE_TAU * (thinkT + o));
                const b = 0.5 + 0.5 * Math.sin(WAVE_TAU * (2 * thinkT - 2.3 * o + 0.3));
                const c = 0.5 + 0.5 * Math.sin(WAVE_TAU * (3 * thinkT + 3.7 * o + 0.7));
                const taper = 0.55 + 0.45 * Math.cos((Math.PI / 2) * fromCenter);
                // The power pulls quiet moments down, so peaks stand out like syllables.
                lift = taper * (0.1 + 0.9 * (0.5 * a + 0.3 * b + 0.2 * c) ** 1.6);
                break;
              }
              case "idle": {
                // One slow breath, starting a little later toward the ends.
                const local = (((idleTime - Math.abs(i - center) * stagger) % cycles.idle) + cycles.idle) % cycles.idle;
                lift = WAVE_IDLE_DEPTH * (0.5 - 0.5 * Math.cos((WAVE_TAU * local) / cycles.idle));
                light = lift / WAVE_IDLE_DEPTH;
                break;
              }
              case "process":
                lift = 0.5 - 0.5 * Math.cos(WAVE_TAU * (processT - (i * stagger) / duration));
                break;
              case "load":
                lift = waveSwell(loadTime - i * stagger, duration);
                break;
              case "read":
                lift = waveSwell(readTime - i * stagger, duration);
                break;
              case "write": {
                const key = writeTime - (Math.floor(i / WAVE_WRITE_BURST) * cycles.writeBurst + (i % WAVE_WRITE_BURST) * stagger);
                if (key < 0) break;
                // A keystroke pops up on the strong ease-out and settles to its mark; the wipe eases it away.
                const u = key / duration;
                const stroke = u < WAVE_POP_ATTACK ? easeOut(u / WAVE_POP_ATTACK) : 1 - (1 - WAVE_WRITE_INK) * easeOut(waveClamp((u - WAVE_POP_ATTACK) / (1 - WAVE_POP_ATTACK)));
                lift = stroke * (1 - easeOut(waveClamp((writeTime - cycles.writeWipe - (i * stagger) / 2) / duration)));
                break;
              }
              case "upload": {
                // Determinate: full up to the progress, the part-filled leading bar pulsing so it reads as working.
                const part = waveClamp(filled - i);
                const leading = i === Math.floor(filled) ? (1 - part) * pulse : 0;
                const loop = easeOut(waveClamp((uploadTime - i * stagger) / duration)) * (1 - easeOut(waveClamp((uploadTime - drain - i * stagger) / duration)));
                lift = v.determinate * (part + leading) + (1 - v.determinate) * loop;
                break;
              }
              case "edit": {
                // The bar under the cursor pops; each neighbor out pops a beat later and smaller.
                const d = Math.abs(i - editSpot);
                if (d > WAVE_EDIT_REACH) break;
                lift = WAVE_EDIT_FALLOFF ** d * wavePop((editLocal - d * stagger) / duration);
                break;
              }
              case "plan": {
                // Steps glide, so a change of step count slides the run edges rather than jumping them.
                const at = (i * steps) / bars;
                const own = Math.floor(at);
                const into = (at - own) * (bars / steps) * stagger;
                const done = waveClamp(v.current - own);
                const running = waveClamp(1 - Math.abs(v.current - own));
                const sweep = running * waveSwell(planTime - into, duration);
                lift = done * WAVE_PLAN_DONE + sweep;
                light = done + sweep;
                break;
              }
              case "reason": {
                // Two waves from opposite ends; where they cross, they add up to a full push without overshooting.
                const a = waveSwell(reasonTime - i * stagger, duration);
                const b = waveSwell(reasonTime - (last - i) * stagger, duration);
                lift = 1 - (1 - a) * (1 - b);
                break;
              }
              case "search": {
                const d = i - seekHead;
                lift = Math.abs(d) < seekWidth / 2 ? 0.5 + 0.5 * Math.cos((WAVE_TAU * d) / seekWidth) : 0;
                break;
              }
              case "ping": {
                // Steps count out from the middle both ways, so the request reaches both ends and the response comes back.
                const out = Math.abs(i - center) * stagger;
                lift = Math.max(waveSwell(pingTime - out, duration), waveSwell(pingTime - pingBack - (half - out), duration));
                break;
              }
            }
            const spend = WAVE_SPEND[name];
            grow += w * lift * spend.grow * (1 - spend.up);
            up += w * lift * spend.grow * spend.up;
            floor += w * spend.up;
            glow += w * (light ?? lift);
          }

          // A centered bar grows both ways from the middle; growth spent `up` stacks on top so the bar rises from
          // its floor, which sinks by half the range so a fully risen bar is centered too. On a shared floor, every
          // bar stands on the line the tallest bar would reach down to.
          const height = rest + range * (grow + up);
          const centered = Math.max(1, mid - (rest + range * grow) / 2 + (range / 2) * waveClamp(floor) - range * up);
          const floored = mid + tallest / 2 - height;
          const top = centered * (1 - bottom) + floored * bottom;
          const corner = Math.min(Math.max(0, v.radius), width / 2, height / 2);

          ctx.globalAlpha = v.alpha * fade * (minOpacity + (1 - minOpacity) * waveClamp(glow));
          ctx.beginPath();
          ctx.roundRect(left + i * (width + gap), top, width, height, corner);
          ctx.fill();
        }
      }
    },
  };
}

/** Glide key for how much of animation `A` is on screen: 1 while it is the active one, 0 when it is gone. */
type MixKey<A extends string> = `mix_${A}`;

/** One mix target per animation: 1 for the active one, 0 for the rest. They glide, so a switch cross-fades. */
function mixTargets<A extends string>(names: readonly A[], active: A) {
  const out = {} as Record<MixKey<A>, number>;
  for (const name of names) out[`mix_${name}`] = name === active ? 1 : 0;
  return out;
}
