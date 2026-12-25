// GLSL ES 3.00 sources for the living pool. Original project code (AGPL-3.0-only), written from
// the published stable-fluids method (Stam, 1999) and GPU Gems ch. 38; no third-party shader code.
//
// Space: every pass works in "height units": y runs 0..1 up the screen, x runs 0..aspect.
// Velocity is in height units per second. Textures are sampled in their own 0..1 UV.

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
`;

export const VERTEX = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Up to 16 rounded rects from the room: rock (1) diverts the fluid, calm (2) quiets the pool for
// reading, glass (4) magnifies it. xy centre and zw half size in height units; meta x = corner radius.
const RECTS = `
uniform vec4 uRects[16];
uniform vec4 uRectMeta[16];
uniform int uRectCount;
bool flag(float flags, float bit) { return mod(floor(flags / bit), 2.0) >= 1.0; }
float rectSdf(vec2 p, vec4 r, float radius) {
  vec2 q = abs(p - r.xy) - (r.zw - radius);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
float rockSdf(vec2 p, bool glass) {
  float d = 1e3;
  for (int i = 0; i < 16; i++) {
    if (i >= uRectCount) break;
    if (!flag(uRectMeta[i].y, 1.0) || (!glass && flag(uRectMeta[i].y, 4.0))) continue;
    d = min(d, rectSdf(p, uRects[i], uRectMeta[i].x));
  }
  return d;
}
float rockSdf(vec2 p) { return rockSdf(p, true); }
// Free slip: water may run along a rock but not into it.
vec2 slip(vec2 p, vec2 v) {
  float d = rockSdf(p);
  if (d > 0.04) return v;
  float e = 0.004;
  vec2 g = vec2(rockSdf(p + vec2(e, 0.0)) - rockSdf(p - vec2(e, 0.0)), rockSdf(p + vec2(0.0, e)) - rockSdf(p - vec2(0.0, e)));
  vec2 n = g / (length(g) + 1e-6);
  float vn = dot(v, n);
  if (vn < 0.0) v -= n * vn * (1.0 - smoothstep(0.0, 0.04, d));
  if (d < 0.0) v *= 0.85;
  return v;
}
`;

export const CURL = `${HEAD}
uniform sampler2D uVelocity;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).y;
  float r = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).y;
  float b = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).x;
  o = vec4(((r - l) - (t - b)) / (2.0 * uCell), 0.0, 0.0, 1.0);
}
`;

export const FORCES = `${HEAD}${RECTS}
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform sampler2D uWaves;
uniform sampler2D uHeat;
uniform vec2 uTexel;
uniform float uCell;
uniform float uAspect;
uniform float uDt;
uniform float uEpsilon;
uniform float uBuoyancy;
uniform float uRipple;
uniform vec4 uVortex[8]; // xy centre, z spin (signed, 1/s), w radius
uniform int uVortexCount;
uniform vec4 uStone[8]; // xy, z radius, w outward impulse
uniform int uStoneCount;
uniform vec4 uSwirl[4]; // xy, z tangential impulse (signed), w radius
uniform int uSwirlCount;
uniform vec2 uPush;
void main() {
  vec2 p = vUv * vec2(uAspect, 1.0);
  vec2 v = texture(uVelocity, vUv).xy;
  float c = texture(uCurl, vUv).x;
  float cl = abs(texture(uCurl, vUv - vec2(uTexel.x, 0.0)).x);
  float cr = abs(texture(uCurl, vUv + vec2(uTexel.x, 0.0)).x);
  float cb = abs(texture(uCurl, vUv - vec2(0.0, uTexel.y)).x);
  float ct = abs(texture(uCurl, vUv + vec2(0.0, uTexel.y)).x);
  vec2 n = vec2(cr - cl, ct - cb);
  n /= length(n) + 1e-5;
  v += uEpsilon * uCell * c * vec2(n.y, -n.x) * uDt;
  for (int i = 0; i < 8; i++) {
    if (i >= uVortexCount) break;
    vec2 d = p - uVortex[i].xy;
    v += uVortex[i].z * vec2(-d.y, d.x) * exp(-dot(d, d) / (uVortex[i].w * uVortex[i].w)) * uDt;
  }
  for (int i = 0; i < 8; i++) {
    if (i >= uStoneCount) break;
    vec2 d = p - uStone[i].xy;
    float r = uStone[i].z;
    v += uStone[i].w * d / r * exp(-dot(d, d) / (r * r));
  }
  for (int i = 0; i < 4; i++) {
    if (i >= uSwirlCount) break;
    vec2 d = p - uSwirl[i].xy;
    float r = uSwirl[i].w;
    v += uSwirl[i].z * vec2(-d.y, d.x) / r * exp(-dot(d, d) / (r * r));
  }
  float hl = texture(uWaves, vUv - vec2(uTexel.x, 0.0)).x;
  float hr = texture(uWaves, vUv + vec2(uTexel.x, 0.0)).x;
  float hb = texture(uWaves, vUv - vec2(0.0, uTexel.y)).x;
  float ht = texture(uWaves, vUv + vec2(0.0, uTexel.y)).x;
  v -= uRipple * vec2(hr - hl, ht - hb) / (2.0 * uCell) * uDt;
  v.y += uBuoyancy * texture(uHeat, vUv).x * uDt;
  v += uPush;
  float speed = length(v);
  if (speed > 0.10) v *= 0.10 / speed; // calm slow harbor currents, never frantic turbulence
  o = vec4(slip(p, v), 0.0, 1.0);
}
`;

export const DIVERGENCE = `${HEAD}
uniform sampler2D uVelocity;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).y;
  float t = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).y;
  o = vec4(0.5 * ((r - l) + (t - b)) / uCell, 0.0, 0.0, 1.0);
}
`;

export const PRESSURE = `${HEAD}
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform vec2 uTexel;
uniform float uCell;
uniform float uScale; // the first iteration warm-starts from the previous frame's pressure, scaled down
void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float div = texture(uDivergence, vUv).x;
  o = vec4((uScale * (l + r + b + t) - div * uCell * uCell) * 0.25, 0.0, 0.0, 1.0);
}
`;

export const GRADIENT = `${HEAD}${RECTS}
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
uniform float uCell;
uniform float uAspect;
void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  vec2 v = texture(uVelocity, vUv).xy - 0.5 * vec2(r - l, t - b) / uCell;
  o = vec4(slip(vUv * vec2(uAspect, 1.0), v), 0.0, 1.0);
}
`;

export const ADVECT = `${HEAD}
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform float uDt;
uniform float uAspect;
uniform float uDecay;
void main() {
  vec2 v = texture(uVelocity, vUv).xy;
  o = texture(uSource, vUv - uDt * v / vec2(uAspect, 1.0)) * uDecay;
}
`;

// Warm water: advected, cooling, fed by emitters along the bottom edge.
export const HEAT = `${HEAD}
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform float uDt;
uniform float uAspect;
uniform float uDecay;
uniform vec4 uEmitter[8]; // xy, z rate, w radius
uniform int uEmitterCount;
void main() {
  vec2 p = vUv * vec2(uAspect, 1.0);
  vec2 v = texture(uVelocity, vUv).xy;
  float t = texture(uSource, vUv - uDt * v / vec2(uAspect, 1.0)).x * uDecay;
  for (int i = 0; i < 8; i++) {
    if (i >= uEmitterCount) break;
    vec2 d = (p - uEmitter[i].xy) / uEmitter[i].w;
    t += uEmitter[i].z * exp(-dot(d, d)) * uDt;
  }
  o = vec4(min(t, 1.5), 0.0, 0.0, 1.0);
}
`;

// Note colour, carried along by the current and fading.
export const DYE = `${HEAD}
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform float uDt;
uniform float uAspect;
uniform float uDecay;
uniform vec4 uStone[8]; // xy, z radius, w amount
uniform vec3 uStoneTint[8];
uniform int uStoneCount;
void main() {
  vec2 p = vUv * vec2(uAspect, 1.0);
  vec2 v = texture(uVelocity, vUv).xy;
  vec4 c = texture(uSource, vUv - uDt * v / vec2(uAspect, 1.0)) * uDecay;
  for (int i = 0; i < 8; i++) {
    if (i >= uStoneCount) break;
    vec2 d = (p - uStone[i].xy) / uStone[i].z;
    float a = uStone[i].w * exp(-dot(d, d));
    c += vec4(uStoneTint[i] * a, a);
  }
  o = min(c, vec4(4.0));
}
`;

export const COMPOSITE = `${HEAD}${RECTS}
uniform sampler2D uHeat;
uniform sampler2D uDye;
uniform float uAspect;
uniform float uTime;
uniform float uEmission;
uniform float uLava;
uniform float uDyeGain;
uniform float uCalmDepth;
uniform vec4 uTuner; // xy, z radius, w amount
uniform vec2 uTunerWave; // x phase, y wavelength ratio
uniform vec2 uResolution;
void main() {
  vec2 p = vUv * vec2(uAspect, 1.0);
  // Keep text and dial areas extra serene so the unbroken foreground water stays crisp and legible.
  float calm = 0.0;
  for (int i = 0; i < 16; i++) {
    if (i >= uRectCount) break;
    if (flag(uRectMeta[i].y, 2.0)) {
      calm = max(calm, 1.0 - smoothstep(-0.02, 0.09, rectSdf(p, uRects[i], uRectMeta[i].x)));
    }
  }
  float quiet = mix(1.0, 0.28, calm * uCalmDepth);

  // Pure drifting nocturnal harbor mist/fog from the advected heat field (no photo warping, no yellow leaves).
  float h = texture(uHeat, vUv).x;
  float mist = smoothstep(0.14, 0.68, h) * uLava;
  float veil = smoothstep(0.04, 0.42, h) * (1.0 - smoothstep(0.50, 0.96, h)) * uLava;
  vec3 mistCol = mix(vec3(0.03, 0.16, 0.22), vec3(0.10, 0.36, 0.34), smoothstep(0.22, 0.78, h));
  // Keep any note dye strictly in the deep cool cyan-emerald harbor spectrum (never yellow).
  vec3 dyeRaw = texture(uDye, vUv).rgb;
  float dyeLuma = dot(dyeRaw, vec3(0.2126, 0.7152, 0.0722));
  vec3 coolDye = vec3(0.08, 0.56, 0.52) * dyeLuma * uDyeGain * 0.45;

  vec3 tunerGlow = vec3(0.0);
  if (uTuner.w > 0.001) {
    float r = length(p - uTuner.xy);
    float lambda = 0.016;
    float a = 0.5 + 0.5 * cos(6.2832 * r / lambda);
    float b = 0.5 + 0.5 * cos(6.2832 * r / (lambda * uTunerWave.y) + uTunerWave.x);
    tunerGlow = vec3(0.22, 0.86, 0.68) * a * b * exp(-r * r / (uTuner.z * uTuner.z)) * uTuner.w * 0.16;
  }

  float fogAlpha = clamp((mist * 0.24 + veil * 0.12) * (0.45 + 0.55 * uEmission) * quiet, 0.0, 0.34);
  vec3 rgb = mistCol * fogAlpha + (coolDye + mistCol * veil * 0.14) * quiet + tunerGlow;
  float alpha = clamp(max(fogAlpha, max(rgb.r, max(rgb.g, rgb.b))), 0.0, 0.42);
  float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 outRgb = min(max(rgb + (noise - 0.5) / 255.0 * alpha, 0.0), vec3(alpha));
  o = vec4(outRgb, alpha);
}
`;

export const COPY = `${HEAD}
uniform sampler2D uSource;
void main() { o = texture(uSource, vUv); }
`;
