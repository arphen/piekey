// GLSL ES 3.00 for the lagoon behind the shell. Original project code (AGPL-3.0-only); the fluid
// follows the published stable-fluids method (Stam, 1999) and GPU Gems ch. 38.
//
// Space: p is centred, y up, one unit is the screen's height. Velocity is in heights per second.
//
//   VELOCITY → DIVERGENCE → PRESSURE → GRADIENT   the current
//   CARRY      how far the current has carried each of the two ponds
//   POND       both ponds, grown out of the seven photographs, one over the other
//   RELIEF     the soft shape of the algae: steers the current, lights the surface
//   SURFACE    water, algae, light

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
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

const NOISE = `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(3.7, 2.3);
    a *= 0.5;
  }
  return v;
}
`;

// The current. Water eases toward where it wants to go (thick, unhurried) and is carried by itself;
// a hand, a click, a note or a change of tab pushes it. xy velocity, z how recently it was stirred.
export const VELOCITY = `${HEAD}${NOISE}
uniform sampler2D uVelocity;
uniform sampler2D uRelief;
uniform float uAspect;
uniform float uDt;
uniform float uTime;       // integrated, so a change of pace never jumps
uniform vec2 uDrift;
uniform float uFlow;       // ambient current, heights/s
uniform float uVein;       // current along the algae's own contours
uniform float uEase;       // 1 - exp(-dt / tau)
uniform float uStirDecay;
uniform vec4 uEddy;        // xy centre, z spin (1/s), w radius
uniform float uCalm;
uniform vec4 uStroke;      // the pointer's path since the last step: from xy to zw
uniform vec4 uStrokePush;  // xy velocity, z radius, w stir
uniform vec4 uSplat[6];    // xy, z radius, w stir
uniform vec2 uSplatPush[6];// x swirl, y outward
uniform int uSplatCount;
uniform vec2 uPush;

// Two noise fields sliding through each other: shapes that change without going anywhere.
float stream(vec2 p) {
  vec2 q = p + uDrift * 0.55;
  float broad = vnoise(q * 1.15 + vec2(uTime * 0.021, 3.1)) + vnoise(q * 1.35 - vec2(7.7, uTime * 0.026));
  float fine = vnoise(q * 2.7 + vec2(-uTime * 0.034, uTime * 0.023)) + vnoise(q * 3.1 + vec2(uTime * 0.029, 5.3));
  return broad * 0.62 + fine * 0.20;
}
void main() {
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (vUv - 0.5) * asp;
  vec2 v0 = texture(uVelocity, vUv).xy;
  vec3 s = texture(uVelocity, vUv - uDt * v0 / asp).xyz;

  // Every wish is the curl of something, so none of them piles water up.
  const float E = 0.02;
  vec2 g = vec2(stream(p + vec2(E, 0.0)) - stream(p - vec2(E, 0.0)), stream(p + vec2(0.0, E)) - stream(p - vec2(0.0, E))) / (2.0 * E);
  vec2 want = vec2(g.y, -g.x) * uFlow;
  // The photographs steer: water runs along the edge of every mat, as round a hill on a map.
  vec2 r = texture(uRelief, vUv).yz;
  want += vec2(r.y, -r.x) / (1.0 + 0.45 * length(r)) * uVein;
  vec2 e = p - uEddy.xy;
  want += vec2(-e.y, e.x) * uEddy.z * exp(-dot(e, e) / (uEddy.w * uEddy.w));
  want *= 1.0 - min(uCalm * 1.1, 0.7) * (1.0 - smoothstep(0.10, 0.62, length(p * vec2(0.62, 1.0))));

  vec2 v = mix(s.xy, want, uEase);
  float stir = s.z * uStirDecay;

  if (uStrokePush.w > 0.0) {
    vec2 ab = uStroke.zw - uStroke.xy;
    float k = clamp(dot(p - uStroke.xy, ab) / (dot(ab, ab) + 1e-6), 0.0, 1.0);
    vec2 d = p - uStroke.xy - ab * k;
    float w = exp(-dot(d, d) / (uStrokePush.z * uStrokePush.z));
    v = mix(v, uStrokePush.xy, w * min(1.0, uStrokePush.w * 1.6));
    stir += uStrokePush.w * w;
  }
  for (int i = 0; i < 6; i++) {
    if (i >= uSplatCount) break;
    vec2 d = (p - uSplat[i].xy) / uSplat[i].z;
    float w = exp(-dot(d, d));
    v += (vec2(-d.y, d.x) * uSplatPush[i].x + d * uSplatPush[i].y) * w;
    stir += uSplat[i].w * w;
  }
  v += uPush * (0.55 + 0.9 * vnoise(p * 2.3 + 11.0));
  float speed = length(v);
  if (speed > 0.6) v *= 0.6 / speed;
  o = vec4(v, min(stir, 1.0), 1.0);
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
void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  o = vec4((l + r + b + t - texture(uDivergence, vUv).x * uCell * uCell) * 0.25, 0.0, 0.0, 1.0);
}
`;

export const GRADIENT = `${HEAD}
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
uniform float uCell;
void main() {
  float l = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float r = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float t = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  vec4 v = texture(uVelocity, vUv);
  o = vec4(v.xy - 0.5 * vec2(r - l, t - b) / uCell, v.zw);
}
`;

// The photographs are never smeared as paint: only the place each point is read from travels,
// D'(x) = D(x - v dt) - v dt, so they stay sharp however far they flow. xy pond A, zw pond B.
export const CARRY = `${HEAD}
uniform sampler2D uVelocity;
uniform sampler2D uCarried;
uniform float uDt;
uniform float uAspect;
uniform vec2 uKeep; // 0 where a pond starts again
void main() {
  vec2 v = texture(uVelocity, vUv).xy;
  vec4 d = texture(uCarried, vUv - uDt * v / vec2(uAspect, 1.0)) - vec4(v, v) * uDt;
  o = d * uKeep.xxyy;
}
`;

const ALGAE = `
float algaeHeight(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return luma + 0.92 * max(0.0, c.g - max(c.r * 0.90, c.b * 0.95));
}
`;

export const HEIGHT_SCALE = 1.7; // algae height is kept in an 8-bit alpha

// Seven photographs laid over an endless isometric lattice (Eisenstein 7-colouring: the same one is
// never next to itself), joined by whichever algae stand higher.
export const POND = `${HEAD}${NOISE}${ALGAE}
uniform sampler2DArray uPhotos;
uniform int uSlot[7];     // photograph → one that has loaded
uniform sampler2D uCarried;
uniform sampler2D uVelocity;
uniform float uAhead;     // seconds since the last step of the current
uniform float uAspect;
uniform float uTime;
uniform vec2 uDrift;
uniform vec4 uPlace;      // where in the lagoon ponds A (xy) and B (zw) began
uniform float uTurn;
uniform vec2 uTurnSeed;
uniform float uDepth;
uniform float uContour;

vec3 cell(vec2 P, vec2 v, vec2 dx, vec2 dy) {
  vec2 d = P - vec2(v.x + 0.5 * v.y, 0.8660254 * v.y);
  vec2 h = hash22(v + vec2(17.3, 31.7));
  float phase = h.x * 6.2831853 + h.y * 3.1415926;
  float a = h.x * 6.2831853 + (h.y > 0.5 ? 1.0 : -1.0) * sin(uTime * 0.065 + phase) * (0.012 + 0.036 * uDepth);
  mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
  const vec2 S = vec2(0.42, 0.315); // square photo pixels in a 3:4 frame
  vec2 uv = clamp(vec2(0.5, 0.5 + (h.y - 0.5) * 0.20) + turn * d * S, 0.01, 0.99);
  int id = clamp(int(mod(floor(v.x + 0.5) + 3.0 * floor(v.y + 0.5), 7.0) + 0.5), 0, 6);
  return textureGrad(uPhotos, vec3(uv, float(uSlot[id])), turn * dx * S, turn * dy * S).rgb;
}

vec3 lagoon(vec2 P, vec2 dx, vec2 dy, float contour, out float height) {
  vec2 g = vec2(P.x - P.y * 0.57735027, P.y * 1.15470054);
  vec2 i0 = floor(g);
  vec2 f = fract(g);
  bool lower = f.x + f.y <= 1.0;
  vec2 vA = lower ? i0 : i0 + 1.0;
  vec2 vB = i0 + vec2(1.0, 0.0);
  vec2 vC = i0 + vec2(0.0, 1.0);
  vec3 w = lower ? vec3(1.0 - f.x - f.y, f.x, f.y) : vec3(f.x + f.y - 1.0, 1.0 - f.y, 1.0 - f.x);
  vec3 a = w.x > 0.02 ? cell(P, vA, dx, dy) : vec3(0.0);
  vec3 b = w.y > 0.02 ? cell(P, vB, dx, dy) : vec3(0.0);
  vec3 c = w.z > 0.02 ? cell(P, vC, dx, dy) : vec3(0.0);
  vec3 h = vec3(algaeHeight(a), algaeHeight(b), algaeHeight(c));
  vec3 lift = h + (0.024 + 0.055 * uDepth) * sin(h * 8.0 - contour);
  vec3 seeds = vec3(hash12(vA + vec2(5.1, 9.7)), hash12(vB + vec2(5.1, 9.7)), hash12(vC + vec2(5.1, 9.7))) * 6.2831853;
  vec3 score = w
    + (0.20 + 0.12 * uDepth) * lift * smoothstep(0.05, 0.34, w)
    + (0.016 + 0.042 * uDepth) * sin(vec3(uTime * 0.11) + seeds) * smoothstep(0.06, 0.36, w);
  float top = max(score.x, max(score.y, score.z));
  vec3 bw = exp((score - top) * (8.5 + 3.5 * uDepth)) * smoothstep(0.02, 0.26, w);
  float sum = bw.x + bw.y + bw.z;
  bw = sum > 1e-5 ? bw / sum : w;
  height = dot(h, bw);
  return a * bw.x + b * bw.y + c * bw.z;
}

// One pond, with a finer copy of the photographs growing inside its brightest mats.
vec3 pond(vec2 c, vec2 dx, vec2 dy, out float height) {
  vec3 raw = lagoon(c * 1.05, dx * 1.05, dy * 1.05, uContour, height);
  float fine = mix(0.30, 1.0, smoothstep(0.24, 0.88, uDepth)) * smoothstep(0.20, 0.60, height);
  if (fine > 0.02) {
    float mh;
    vec3 micro = lagoon(c * 2.394 + vec2(3.9, -2.2), dx * 2.394, dy * 2.394, uContour * 1.25 + 1.4, mh);
    raw *= mix(vec3(1.0), 0.50 + 1.18 * micro, fine * 0.62);
    height = mix(height, height * (0.68 + 0.62 * mh), fine * 0.55);
  }
  return raw;
}

void main() {
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (vUv - 0.5) * asp;
  vec2 v = texture(uVelocity, vUv).xy * uAhead; // glide between steps of the current
  vec4 d = texture(uCarried, vUv - v / asp) - vec4(v, v);
  vec2 ca = p + uDrift + d.xy;
  vec2 cb = p + uDrift + d.zw;
  vec2 ax = dFdx(ca), ay = dFdy(ca), bx = dFdx(cb), by = dFdy(cb);

  // One pond never fades into the other. Each place turns in its own time on a slow front, and
  // where the coming algae stand thick they surface first, so new shapes grow out of the old.
  float m = clamp(uTurn * 1.7 - fbm(p * 1.5 + uTurnSeed) * 0.8, 0.0, 1.0);
  float ha = 0.0, hb = 0.0;
  vec3 a = m < 1.0 ? pond(ca + uPlace.xy, ax, ay, ha) : vec3(0.0);
  vec3 b = m > 0.0 ? pond(cb + uPlace.zw, bx, by, hb) : vec3(0.0);
  float k = 2.0 * m - 1.0;
  k = k * 1.3 + (hb - ha) * 1.1 * (1.0 - k * k);
  k = m <= 0.0 ? 0.0 : m >= 1.0 ? 1.0 : smoothstep(-0.22, 0.22, k);
  o = vec4(mix(a, b, k), mix(ha, hb, k) / ${HEIGHT_SCALE.toFixed(1)});
}
`;

// The algae's soft shape. First x: height and glowing veins, blurred across; then y, with its slope.
export const RELIEF_X = `${HEAD}
uniform sampler2D uPond;
uniform float uStep;
uniform float uLod;
void main() {
  vec2 sum = vec2(0.0);
  float total = 0.0;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 14.0);
    vec4 c = textureLod(uPond, vUv + vec2(float(i) * uStep, 0.0), uLod);
    float green = max(0.0, c.g - max(c.r * 0.90, c.b * 0.95));
    sum += vec2(c.a * ${HEIGHT_SCALE.toFixed(1)}, smoothstep(0.08, 0.26, green) * c.g) * w;
    total += w;
  }
  o = vec4(sum.x / total, 0.0, 0.0, sum.y / total);
}
`;
export const RELIEF_Y = `${HEAD}
uniform sampler2D uSource;
uniform float uStep;
void main() {
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 14.0);
    sum += texture(uSource, vUv + vec2(0.0, float(i) * uStep)) * w;
    total += w;
  }
  o = sum / total;
}
`;
export const SLOPE = `${HEAD}
uniform sampler2D uSource;
uniform vec2 uReach; // a fixed distance on the water, in uv
uniform float uDistance;
void main() {
  vec4 c = texture(uSource, vUv);
  float gx = texture(uSource, vUv + vec2(uReach.x, 0.0)).x - texture(uSource, vUv - vec2(uReach.x, 0.0)).x;
  float gy = texture(uSource, vUv + vec2(0.0, uReach.y)).x - texture(uSource, vUv - vec2(0.0, uReach.y)).x;
  o = vec4(c.x, vec2(gx, gy) / (2.0 * uDistance), c.a);
}
`;

export const SURFACE = `${HEAD}${NOISE}${ALGAE}
uniform sampler2D uPond;
uniform sampler2D uRelief;
uniform sampler2D uVelocity;
uniform vec2 uReliefSize;
uniform float uAspect;
uniform float uTime;
uniform float uFlowPhase;
uniform float uContour;
uniform vec2 uDrift;
uniform float hasTex;
uniform vec3 abyssColor;
uniform vec3 glowColor;
uniform vec3 flareColor;
uniform float calmCenter;
uniform float surge;
uniform float panVel;
uniform float scrollVel;
uniform float playEnergy;
uniform float bloom;
uniform float zone;
uniform float decay;
uniform float miss;
uniform float sway;
uniform float downbeat;
uniform vec2 notePos;
uniform float noteWarmth;
uniform float noteHue;
uniform vec4 swells[3];        // xy origin, z age (s), w strength: local harmonic relief blooms
uniform vec4 wounds[4];        // xy, z radius, w severity: stillness left by mistakes
uniform vec4 healWave;         // xy, z age (s), w strength
uniform float stageMix;        // 0 = legacy look, 1 = OKLCH stage/intensity look
uniform float stageIntensity;  // 0..1 player edge + groove
uniform float stageRelief;
uniform float stageHueSpread;
uniform vec3 stageAbyss;
uniform vec3 stageVein;
uniform vec3 stageCrest;
uniform vec3 stageAccent;
uniform vec4 momentWave;       // x age (s), y strength, z speed, w duration
uniform vec3 momentColor;

// A smooth read of the small relief texture (cubic B-spline in four taps), so light has no facets.
vec4 relief(vec2 uv) {
  vec2 x = uv * uReliefSize - 0.5;
  vec2 f = fract(x);
  x -= f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (x - 0.5 + w1 / g0) / uReliefSize;
  vec2 h1 = (x + 1.5 + w3 / g1) / uReliefSize;
  return (texture(uRelief, h0) * g0.x + texture(uRelief, vec2(h1.x, h0.y)) * g1.x) * g0.y
       + (texture(uRelief, vec2(h0.x, h1.y)) * g0.x + texture(uRelief, h1) * g1.x) * g1.y;
}

void main() {
  vec2 uv = vUv;
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (uv - 0.5) * asp;
  float t = uTime;

  // A slow swell under everything: light, never a wave drawn on top.
  float oceanSheen = 0.5 + 0.5 * (sin(p.x * 1.85 + p.y * 0.78 - t * 0.24) * 0.62 + sin(-p.x * 1.18 + p.y * 1.65 - t * 0.18 + 1.2) * 0.38);

  float centerDist = length((uv - vec2(0.5, 0.48)) * vec2(1.06, 0.96));
  float rim = smoothstep(mix(0.12, 0.04, zone), 0.86, centerDist);

  float woundMask = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 wd = wounds[i];
    if (wd.w <= 0.005) continue;
    woundMask = max(woundMask, (1.0 - smoothstep(wd.z * 0.25, wd.z * 1.25, length(p - wd.xy))) * wd.w);
  }
  float dimVeil = clamp(woundMask * 0.65 + decay * 0.12 + miss * 0.05, 0.0, 0.72);
  float alive = 1.0 - dimVeil * 0.65;

  float swellLocal = 0.0;
  for (int i = 0; i < 3; i++) {
    vec4 sw = swells[i];
    if (sw.w <= 0.001) continue;
    vec2 d = p - sw.xy;
    float spread = 0.24 + sw.z * 0.14;
    swellLocal += exp(-dot(d, d) / (spread * spread)) * exp(-sw.z * 0.78) * sw.w * 0.65;
  }
  float noteNear = noteWarmth > 0.001 ? exp(-dot(p - notePos, p - notePos) / 0.46) * noteWarmth : 0.0;
  float healLocal = 0.0;
  if (healWave.w > 0.005 && healWave.z < 3.6) {
    float hd = length(p - healWave.xy);
    float spread = 0.26 + healWave.z * 0.16;
    healLocal = exp(-(hd * hd) / (spread * spread)) * exp(-healWave.z * 1.1) * healWave.w;
  }
  // Water that was just stirred, carried on by its own current.
  vec3 current = texture(uVelocity, uv).xyz;
  float stir = current.z * alive;

  // The centre stays flatter and quieter so scores and dials read; mistakes flatten it to still water.
  float reliefMask = mix(1.0 - calmCenter * (0.52 - zone * 0.22), 1.0, rim) * (1.0 - woundMask * 0.85);
  float grooveAxis = bloom * 0.58 + zone * 0.44 + playEnergy * bloom * 0.10;
  float edgeBoost = stageMix * stageIntensity * 0.34;
  float beatBreath = sway * (0.10 + 0.14 * bloom + 0.10 * downbeat + stageMix * stageIntensity * 0.08);
  float localDepth = stir * 0.42 + noteNear * (0.20 + 0.22 * bloom) + swellLocal * 0.22 + healLocal * 0.28;
  float reliefScale = mix(1.0, stageRelief, stageMix);
  float geoDepth = clamp((0.16 + grooveAxis + edgeBoost + localDepth) * alive * reliefMask * mix(1.0, 0.88 + 0.22 * stageRelief, stageMix), 0.0, 1.0);
  float depth = clamp((0.18 + grooveAxis + edgeBoost + beatBreath + localDepth) * alive * reliefMask * reliefScale, 0.0, 1.0);

  float f0 = fbm(p * 1.25 + uDrift * 0.45 + vec2(uFlowPhase * 0.014, -uFlowPhase * 0.011));

  vec4 soft = relief(uv);
  float hMacro = soft.x;
  vec2 grad = soft.yz;
  float halo = soft.a;
  float slope = clamp(length(grad) * 0.58, 0.0, 1.0);

  // Thick algae ride a little higher than the water, seen from a gently moving eye.
  vec2 viewTilt = vec2(sin(t * 0.14 + p.y * 0.55), cos(t * 0.11 - p.x * 0.55)) * (0.55 + 0.30 * geoDepth);
  vec2 parallax = (hMacro - 0.34) * viewTilt * (0.008 + 0.022 * geoDepth) * mix(1.0, 0.88 + 0.20 * stageRelief, stageMix);
  vec2 at = uv - parallax / asp;
  vec2 atDx = dFdx(at);
  vec2 atDy = dFdy(at);
  vec4 here = texture(uPond, at);
  vec3 raw = here.rgb;
  float hLive = here.a * ${HEIGHT_SCALE.toFixed(1)};
  if (geoDepth > 0.28 && slope > 0.12) {
    vec2 ridge = grad / (length(grad) + 1e-4) * (0.002 + 0.0045 * zone) * smoothstep(0.28, 0.95, geoDepth) * slope;
    vec3 fwd = textureGrad(uPond, at + ridge / asp, atDx, atDy).rgb;
    raw = vec3(mix(raw.r, max(2.0 * raw.r - fwd.r, 0.0), 0.18), raw.g, mix(raw.b, fwd.b, 0.44));
  }
  if (hasTex < 0.5) {
    raw = mix(abyssColor, glowColor * 0.32, smoothstep(0.32, 0.78, f0) * 0.50);
    hLive = algaeHeight(raw);
  }

  float luma = dot(raw, vec3(0.2126, 0.7152, 0.0722));
  float greenness = max(0.0, raw.g - max(raw.r * 0.90, raw.b * 0.95));
  float matMask = smoothstep(0.04, 0.19, greenness) * smoothstep(0.18, 0.55, luma);
  float veinMask = smoothstep(0.10, 0.26, greenness) * smoothstep(0.30, 0.66, luma);

  // Light glides round slowly; beats brighten it and never swing it.
  float lAng = t * 0.10 + noteHue * 0.35;
  vec3 L = normalize(vec3(cos(lAng) * 0.72, sin(lAng) * 0.72, 0.66));

  // Ink-deep Prussian water. Algae float above it: they shade it on the side away from the light,
  // and their glow soaks into it.
  vec3 effectiveAbyss = mix(abyssColor, stageAbyss, stageMix * 0.85);
  vec3 deepOcean = effectiveAbyss * (0.82 + 0.88 * smoothstep(0.08, 0.84, f0)) * (1.0 - stageMix * stageIntensity * 0.22);
  vec3 baseWater = deepOcean + vec3(0.006, 0.036, 0.115) * smoothstep(0.30, 0.88, f0) * (0.68 + 0.32 * oceanSheen);
  float overhead = texture(uRelief, uv + L.xy * 0.030 / asp).x;
  baseWater *= 1.0 - 0.55 * smoothstep(0.02, 0.26, overhead - hMacro + 0.05);
  // Far below, other algae, out of focus, moving at a pace of their own.
  vec2 below = abs(fract((uv * 0.36 + uDrift * 0.09 + vec2(t * 0.0011, 0.21) + grad * 0.004) * 0.5) * 2.0 - 1.0);
  float deepVeins = texture(uRelief, below).a;
  vec3 waterGlow = mix(glowColor, stageVein, stageMix * 0.85);
  baseWater += (effectiveAbyss * 1.6 + waterGlow * vec3(0.03, 0.055, 0.10)) * smoothstep(0.05, 0.55, deepVeins) * 0.62 * alive;

  float contourTerrace = 1.0 + geoDepth * (0.18 + 0.26 * zone) * cos(hMacro * 10.0 - uContour);
  // The wet film follows every strand a little, on top of the broad shape.
  vec2 px = 1.6 / vec2(textureSize(uPond, 0));
  vec2 strand = vec2(texture(uPond, at + vec2(px.x, 0.0)).a - texture(uPond, at - vec2(px.x, 0.0)).a,
                     texture(uPond, at + vec2(0.0, px.y)).a - texture(uPond, at - vec2(0.0, px.y)).a);
  vec2 lean = grad * (0.62 + 1.15 * geoDepth) * contourTerrace;
  vec3 N = normalize(vec3(-lean, 1.0));
  vec3 wetN = normalize(vec3(-lean - strand * (0.9 + 1.5 * geoDepth) * matMask, 1.0));
  float ndl = dot(N, L);
  float reliefShade = mix(1.0, clamp(0.56 + 0.84 * dot(wetN, L), 0.38, 1.46), 0.24 + 0.56 * depth);

  vec3 coolMat = mix(vec3(0.005, 0.036, 0.084), vec3(0.018, 0.148, 0.118), smoothstep(0.16, 0.72, luma));
  vec3 mutedMat = mix(vec3(0.008, 0.018, 0.038), vec3(0.024, 0.052, 0.072), smoothstep(0.16, 0.72, luma));
  vec3 darkMat = mix(coolMat, mutedMat, dimVeil * 0.75);
  vec3 legacyPhotoTint = mix(vec3(0.18, 0.72, 0.58), vec3(0.14, 0.88, 0.54), bloom * 0.55 + zone * 0.35);
  vec3 photoTint = mix(legacyPhotoTint, mix(stageVein, stageCrest, 0.22 * stageIntensity), stageMix * 0.78);
  float gammaContrast = 2.55 - bloom * 0.24 - zone * 0.18 + stageMix * stageIntensity * 0.26;
  vec3 photoDetail = pow(max(raw, 0.0), vec3(gammaContrast)) * photoTint;
  vec3 algaeBody = mix(darkMat, photoDetail, 0.52 + bloom * 0.22 + zone * 0.18) * reliefShade;

  float matVis = mix(0.40 * (1.0 - calmCenter * (0.50 - zone * 0.20)) + bloom * 0.09 + zone * 0.14, 0.76 + bloom * 0.08 + zone * 0.10, rim);
  vec3 color = mix(baseWater, algaeBody, clamp(matMask * matVis, 0.0, 0.88));
  color *= (1.0 - woundMask * 0.24);

  // Hue travels along the flow; high intensity lifts wet crests toward white-hot green; beats glint
  // on steep ridges only.
  vec3 deepTeal = vec3(0.03, 0.46, 0.54);
  vec3 emerald = vec3(0.06, 0.78, 0.42);
  vec3 liquidJade = vec3(0.10, 0.86, 0.62);
  vec3 legacyAxis = mix(mix(deepTeal, emerald, noteHue * 0.75 + 0.15), liquidJade, clamp(zone * 0.55 + depth * 0.22, 0.0, 0.82));
  float flowBand = 0.5 + 0.5 * sin(f0 * 5.2 + hMacro * 4.4 - uContour * 0.55 + p.x * 1.4);
  float beatAccentAmp = clamp(sway * (0.35 + 0.85 * stageIntensity + 0.35 * downbeat), 0.0, 1.0);
  vec3 okFlowCol = mix(stageVein, stageCrest, smoothstep(0.32, 0.92, hLive) * (0.28 + 0.58 * stageIntensity));
  okFlowCol = mix(okFlowCol, stageAccent, stageHueSpread * (0.14 + 0.42 * flowBand) * (0.35 + 0.65 * stageIntensity));
  vec3 axisCol = mix(legacyAxis, okFlowCol, stageMix);

  vec3 specCol = mix(liquidJade, mix(stageCrest, stageAccent, beatAccentAmp * 0.42), stageMix);
  float shininess = mix(18.0, 22.0, stageMix * stageIntensity);
  float wetSpec = (pow(max(ndl, 0.0), shininess) * slope + pow(max(dot(wetN, L), 0.0), shininess) * smoothstep(0.02, 0.22, length(strand)) * 0.26)
    * matMask * (0.18 + 0.78 * depth);
  color += specCol * wetSpec * (0.42 + stageMix * stageIntensity * 0.32) * alive;

  float iso = pow(0.5 + 0.5 * sin(hMacro * 11.5 - uContour), 10.0);
  float isoIridescence = iso * veinMask * (0.35 + 0.65 * slope) * (0.04 + 0.40 * smoothstep(0.16, 0.95, depth));
  vec3 legacyIso = mix(emerald, deepTeal, 0.35 + 0.35 * sin(uContour * 0.7));
  vec3 okIso = mix(stageCrest, stageAccent, 0.38 + 0.42 * sin(uContour * 0.7 + flowBand * 2.4));
  color += mix(legacyIso, okIso, stageMix) * isoIridescence * (0.36 + stageMix * beatAccentAmp * 0.34) * alive;

  float breath = 0.5 + 0.5 * sin(t * 0.32 + hMacro * 4.5 + p.x * 1.1);
  color += waterGlow * veinMask * (0.07 + 0.09 * breath) * (0.48 + 0.62 * rim) * alive;

  float harmonicGlow = bloom * 0.18 + zone * 0.44 + stageMix * stageIntensity * 0.24 + swellLocal * (0.14 + 0.22 * bloom) + noteNear * (0.12 + 0.18 * bloom + 0.12 * zone) + playEnergy * bloom * 0.08;
  float veinSculpt = mix(1.0, 0.62 + 0.68 * smoothstep(0.28, 0.88, hLive) + 0.36 * slope, stageMix * stageIntensity);
  color += axisCol * veinMask * raw.g * harmonicGlow * veinSculpt * alive * (0.36 + 0.72 * rim);

  // The veins' own light, scattered in the water around them.
  color += mix(waterGlow, axisCol, 0.5) * halo * halo * (0.045 + 0.05 * breath + harmonicGlow * 0.26) * (1.0 - 0.6 * matMask) * alive * (0.30 + 0.70 * rim);

  if (momentWave.y > 0.005 && momentWave.x < momentWave.w) {
    float mBand = exp(-pow((centerDist - momentWave.x * momentWave.z) / 0.26, 2.0));
    float mEnv = smoothstep(0.0, 0.28, momentWave.x) * (1.0 - smoothstep(momentWave.w * 0.45, momentWave.w, momentWave.x)) * momentWave.y;
    color += momentColor * mBand * mEnv * (0.14 + 0.64 * veinMask + 0.48 * slope) * 0.44 * alive;
  }

  if (healLocal > 0.005) color += emerald * healLocal * (0.15 + 0.60 * slope + 0.50 * veinMask) * 0.32;
  // Stirred water lights up the way a night sea does, along the strands it disturbs.
  if (stir > 0.004) {
    float spark = veinMask * 0.62 + smoothstep(0.03, 0.20, length(strand)) * matMask * 0.55 + slope * 0.22 + halo * 0.20;
    color += mix(mix(emerald, liquidJade, 0.5), specCol, 0.35) * stir * (0.02 + spark) * 0.40;
  }

  float sweepGlow = (surge * 0.10 + abs(panVel) * 0.10 + abs(scrollVel) * 0.04) * (0.12 + 0.75 * veinMask);
  color += mix(glowColor, flareColor, clamp(surge, 0.0, 1.0) * 0.35) * sweepGlow * (0.40 + 0.60 * rim);

  float vig = smoothstep(1.32, 0.22, centerDist);
  color *= mix(0.62, 1.02, vig);
  float knee = mix(0.40, 0.54, zone) + stageMix * stageIntensity * 0.14;
  float rich = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(mix(vec3(rich), color, 1.0 + 0.24 * smoothstep(0.22, 0.62, rich)), 0.0); // broad smooth mats stay jewel green, never chalk
  vec3 over = max(color - knee, 0.0);
  color = min(color, knee) + over / (1.0 + over / (0.22 + stageMix * 0.16));

  // The current brings bright algae through the middle, where the score and the dials are. There the
  // light has a low, soft ceiling: the water still moves, and nothing in it outshines a note.
  float reading = clamp(calmCenter * 2.0, 0.0, 1.0) * (1.0 - smoothstep(0.14, 0.60, centerDist));
  float lit = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float above = max(lit - 0.055, 0.0);
  float capped = min(lit, 0.055) + above / (1.0 + above / 0.115);
  color *= mix(1.0, capped / max(lit, 1e-4), reading);

  float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  o = vec4(max(color + dither, 0.0), 1.0);
}
`;
