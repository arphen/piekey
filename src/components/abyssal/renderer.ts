import { compile, complete, formats, pair, release, releasePair, target, type Pair, type Program, type Target } from "../../pool/engine/gl";
import { advanceClock, placeOf, startClock, turnOf, type FlowClock } from "./flowClock";
import * as S from "./shaders";

// The lagoon's GPU side: a small real current, two ponds carried along by it, and the light on top.
// It owns no DOM and no clock; AbyssalWater decides what happens and when.

export const PHOTO_W = 960;
export const PHOTO_H = 1280;
/** The current moves in even steps and the picture glides between them, so pace never depends on frame rate. */
export const STEP = 1 / 30;
const MAX_STEPS = 4;
const CURRENT_H = 96;
const JACOBI = 10;
const MAX_SPLATS = 6;

export interface Splat { x: number; y: number; radius: number; swirl: number; outward: number; stir: number }
export interface Stroke { fromX: number; fromY: number; toX: number; toY: number; vx: number; vy: number; radius: number; stir: number }

/** What moves the water, in screen heights and seconds. */
export interface CurrentState {
  flow: number;
  vein: number;
  /** Seconds for the water to forget a push. */
  thickness: number;
  eddy: { spin: number; radius: number };
  calm: number;
  push: readonly [number, number];
  splats: readonly Splat[];
  stroke: Stroke | null;
  /** Seconds before a pond has flowed far enough to be grown over. */
  period: number;
}

export interface PondLook { time: number; drift: readonly [number, number]; depth: number; contour: number }

type Uniform = number | readonly number[] | Float32Array;
type Programs = Record<"velocity" | "divergence" | "pressure" | "gradient" | "carry" | "pond" | "reliefX" | "reliefY" | "slope" | "surface", Program>;

const EXTENSIONS = ["EXT_color_buffer_float", "EXT_color_buffer_half_float"] as const;

/** Null where the browser cannot hold a moving current (no WebGL2 or no renderable half floats). */
export function lagoonContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  if (typeof WebGL2RenderingContext === "undefined") return null;
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
      failIfMajorPerformanceCaveat: true,
    });
  } catch {
    return null;
  }
  return gl && EXTENSIONS.some((name) => gl.getExtension(name)) ? gl : null;
}

export class LagoonRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly p: Programs;
  private readonly vao: WebGLVertexArrayObject;
  private readonly photos: WebGLTexture;
  private readonly slots = new Int32Array(7).fill(-1);
  private readonly fine: boolean; // 32-bit places: long journeys without rounding
  private width = 1;
  private height = 1;
  private aspect = 1;
  private velocity: Pair | null = null;
  private pressure: Pair | null = null;
  private carried: Pair | null = null;
  private divergence: Target | null = null;
  private pond: Target | null = null;
  private reliefA: Target | null = null;
  private reliefB: Target | null = null;
  private relief: Target | null = null;
  private clock: FlowClock = startClock();
  private pending = 0;
  private flowTime = 0;
  private readonly timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private query: WebGLQuery | null = null;
  private asked: "no" | "drawing" | "waiting" = "no";
  private ms: number | null = null;
  private readonly splatA = new Float32Array(MAX_SPLATS * 4);
  private readonly splatB = new Float32Array(MAX_SPLATS * 2);
  private disposed = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.fine = Boolean(gl.getExtension("EXT_color_buffer_float") && gl.getExtension("OES_texture_float_linear"));
    const built: Program[] = [];
    const make = (fragment: string) => {
      const program = compile(gl, S.VERTEX, fragment);
      built.push(program);
      return program;
    };
    let vao: WebGLVertexArrayObject | null = null;
    let photos: WebGLTexture | null = null;
    try {
      this.p = {
        velocity: make(S.VELOCITY), divergence: make(S.DIVERGENCE), pressure: make(S.PRESSURE), gradient: make(S.GRADIENT),
        carry: make(S.CARRY), pond: make(S.POND), reliefX: make(S.RELIEF_X), reliefY: make(S.RELIEF_Y), slope: make(S.SLOPE), surface: make(S.SURFACE),
      };
      this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2") as typeof this.timer;
      vao = gl.createVertexArray();
      photos = gl.createTexture();
      if (!vao || !photos) throw new Error("lagoon");
      this.vao = vao;
      this.photos = photos;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, photos);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 9, gl.RGBA8, PHOTO_W, PHOTO_H, 7);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // Where the current draws algae out into threads, keep the threads.
      const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    } catch (error) {
      if (photos) gl.deleteTexture(photos);
      if (vao) gl.deleteVertexArray(vao);
      built.forEach((program) => gl.deleteProgram(program.program));
      throw error;
    }
  }

  /** What the last measured picture cost the GPU, where the browser will say. Never waited for. */
  get gpuMs(): number | null { return this.ms; }

  get hasPhoto(): boolean { return this.slots.some((slot) => slot >= 0); }

  /** Until a photograph arrives, one that has stands in for it. */
  setPhoto(index: number, source: TexImageSource): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.photos);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, PHOTO_W, PHOTO_H, 1, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this.slots[index] = index;
  }

  resize(width: number, height: number, pondScale: number): void {
    const gl = this.gl;
    const f = formats(gl, this.fine);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.aspect = this.width / this.height;
    const across = (h: number) => Math.max(8, Math.round(h * this.aspect));
    // A change of quality keeps the water moving as it was; only a change of shape starts it again.
    const cw = across(CURRENT_H);
    if (!this.velocity || this.velocity.read.width !== cw) {
      [this.velocity, this.pressure, this.carried].forEach((x) => releasePair(gl, x));
      release(gl, this.divergence);
      this.velocity = pair(gl, cw, CURRENT_H, f.rgba);
      this.pressure = pair(gl, cw, CURRENT_H, f.r);
      this.divergence = target(gl, cw, CURRENT_H, f.r);
      const places = this.fine && f.rgba32 ? { ...f.rgba32, filter: gl.LINEAR } : f.rgba;
      this.carried = pair(gl, cw * 3, CURRENT_H * 3, places);
      this.clock = startClock();
      if (
        !complete(gl, this.velocity.read) ||
        !complete(gl, this.pressure.read) ||
        !complete(gl, this.divergence) ||
        !complete(gl, this.carried.read)
      ) throw new Error("lagoon: float targets are incomplete");
    }
    [this.pond, this.reliefA, this.reliefB, this.relief].forEach((x) => release(gl, x));
    const pw = Math.max(8, Math.round(this.width * pondScale));
    const ph = Math.max(8, Math.round(this.height * pondScale));
    this.pond = target(gl, pw, ph, f.rgba8);
    gl.bindTexture(gl.TEXTURE_2D, this.pond.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const rh = 128;
    const rw = across(rh);
    this.reliefA = target(gl, rw, rh, f.rgba);
    this.reliefB = target(gl, rw, rh, f.rgba);
    this.relief = target(gl, rw, rh, f.rgba);
  }

  /** Moves the water on by dt seconds. Pushes are spent on the first step. Returns whether any step was taken. */
  advance(dt: number, s: CurrentState): boolean {
    this.pending = Math.min(this.pending + dt, STEP * MAX_STEPS);
    let first = true;
    while (this.pending >= STEP) {
      this.pending -= STEP;
      this.step(s, first);
      first = false;
    }
    return !first;
  }

  private drift: readonly [number, number] = [0, 0];

  private step(s: CurrentState, first: boolean): void {
    const { velocity, pressure, carried, divergence, relief } = this;
    if (!velocity || !pressure || !carried || !divergence || !relief) return;
    this.flowTime += STEP;
    const w = velocity.read.width;
    const grid = { uTexel: [1 / w, 1 / CURRENT_H], uCell: 1 / CURRENT_H };
    const splats = first ? s.splats.slice(-MAX_SPLATS) : [];
    splats.forEach((x, i) => {
      this.splatA.set([x.x, x.y, x.radius, x.stir], i * 4);
      this.splatB.set([x.swirl, x.outward], i * 2);
    });
    const stroke = first ? s.stroke : null;
    this.draw(this.p.velocity, velocity.write, { uVelocity: velocity.read, uRelief: relief }, {
      uAspect: this.aspect, uDt: STEP, uTime: this.flowTime, uDrift: this.drift, uFlow: s.flow, uVein: s.vein,
      uEase: 1 - Math.exp(-STEP / s.thickness), uStirDecay: Math.exp(-STEP / 1.7),
      uEddy: [0, 0, s.eddy.spin, s.eddy.radius], uCalm: s.calm, uPush: first ? s.push : [0, 0],
      uStroke: stroke ? [stroke.fromX, stroke.fromY, stroke.toX, stroke.toY] : [9, 9, 9, 9],
      uStrokePush: stroke ? [stroke.vx, stroke.vy, stroke.radius, stroke.stir] : [0, 0, 1, 0],
      uSplat: this.splatA, uSplatPush: this.splatB,
    }, { uSplatCount: splats.length });
    velocity.swap();
    this.draw(this.p.divergence, divergence, { uVelocity: velocity.read }, grid);
    for (let i = 0; i < JACOBI; i++) {
      this.draw(this.p.pressure, pressure.write, { uPressure: pressure.read, uDivergence: divergence }, grid);
      pressure.swap();
    }
    this.draw(this.p.gradient, velocity.write, { uPressure: pressure.read, uVelocity: velocity.read }, grid);
    velocity.swap();
    const tick = advanceClock(this.clock, STEP, s.period);
    this.clock = tick.clock;
    this.draw(this.p.carry, carried.write, { uVelocity: velocity.read, uCarried: carried.read }, {
      uDt: STEP, uAspect: this.aspect, uKeep: [tick.resetA ? 0 : 1, tick.resetB ? 0 : 1],
    });
    carried.swap();
  }

  /** Grows the pond for this moment and reads its shape. */
  grow(look: PondLook): void {
    const gl = this.gl;
    const { velocity, carried, pond, reliefA, reliefB, relief } = this;
    if (!velocity || !carried || !pond || !reliefA || !reliefB || !relief || !this.hasPhoto) return;
    this.drift = look.drift;
    this.time();
    const any = this.slots.find((slot) => slot >= 0) ?? 0;
    const { a, b, at } = this.clock;
    gl.useProgram(this.p.pond.program);
    gl.uniform1iv(this.p.pond.uniforms.get("uSlot") ?? null, this.slots.map((slot) => (slot < 0 ? any : slot)));
    gl.activeTexture(gl.TEXTURE0 + 4);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.photos);
    const seed = Math.floor(at * 2); // changes only while one pond shows alone
    this.draw(this.p.pond, pond, { uCarried: carried.read, uVelocity: velocity.read }, {
      uAhead: this.pending, uAspect: this.aspect, uTime: look.time, uDrift: look.drift,
      uPlace: [...placeOf(a), ...placeOf(b)], uTurn: turnOf(this.clock), uTurnSeed: [(seed * 3.7) % 23, (seed * 5.3) % 19],
      uDepth: look.depth, uContour: look.contour,
    }, { uPhotos: 4 });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pond.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    const reach = 0.05;
    const lod = Math.max(0, Math.log2(pond.height / relief.height));
    this.draw(this.p.reliefX, reliefA, { uPond: pond }, { uStep: 0.0105 / this.aspect, uLod: lod });
    this.draw(this.p.reliefY, reliefB, { uSource: reliefA }, { uStep: 0.0105 });
    this.draw(this.p.slope, relief, { uSource: reliefB }, { uReach: [reach / this.aspect, reach], uDistance: reach });
  }

  /** Lights the pond onto the canvas. */
  light(values: Record<string, Uniform>): void {
    const { velocity, pond, relief } = this;
    if (!velocity || !pond || !relief) return;
    this.draw(this.p.surface, null, { uPond: pond, uRelief: relief, uVelocity: velocity.read }, {
      ...values, uAspect: this.aspect, uReliefSize: [relief.width, relief.height], uDrift: this.drift, hasTex: this.hasPhoto ? 1 : 0,
    });
    if (this.timer && this.asked === "drawing") {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.asked = "waiting";
    }
  }

  private time(): void {
    const { gl, timer } = this;
    if (!timer) return;
    this.query ??= gl.createQuery();
    if (!this.query) return;
    if (this.asked === "waiting") {
      if (!gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) return;
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) this.ms = (gl.getQueryParameter(this.query, gl.QUERY_RESULT) as number) / 1e6;
    }
    gl.beginQuery(timer.TIME_ELAPSED_EXT, this.query);
    this.asked = "drawing";
  }

  private draw(program: Program, out: Target | null, inputs: Record<string, Target>, values: Record<string, Uniform>, ints: Record<string, number> = {}): void {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.useProgram(program.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fbo : null);
    gl.viewport(0, 0, out ? out.width : this.width, out ? out.height : this.height);
    let unit = 0;
    for (const [name, input] of Object.entries(inputs)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, input.texture);
      gl.uniform1i(program.uniforms.get(name) ?? null, unit++);
    }
    for (const [name, value] of Object.entries(ints)) gl.uniform1i(program.uniforms.get(name) ?? null, value);
    for (const [name, value] of Object.entries(values)) {
      const at = program.uniforms.get(name);
      if (!at) continue;
      if (typeof value === "number") gl.uniform1f(at, value);
      else if (name === "uSplatPush" || value.length === 2) gl.uniform2fv(at, value);
      else if (value.length === 3) gl.uniform3fv(at, value);
      else gl.uniform4fv(at, value);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    [this.velocity, this.pressure, this.carried].forEach((x) => releasePair(gl, x));
    [this.divergence, this.pond, this.reliefA, this.reliefB, this.relief].forEach((x) => release(gl, x));
    gl.deleteQuery(this.query);
    this.query = null;
    gl.deleteTexture(this.photos);
    gl.deleteVertexArray(this.vao);
    Object.values(this.p).forEach((program) => gl.deleteProgram(program.program));
    this.velocity = this.pressure = this.carried = null;
    this.divergence = this.pond = this.reliefA = this.reliefB = this.relief = null;
  }
}
