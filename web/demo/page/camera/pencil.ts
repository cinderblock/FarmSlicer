// The second of two passes: the pencil. It works on the picture, not on the
// solids, so its strokes are as even as a hand's: outlines gone over twice,
// hatching by how dark things are, coloured pencil for the print, and the
// paper's grain through all of it.
import * as THREE from "three";
import { INKS } from "./print";
import { Kind } from "./solids";

/** The picture's width its strokes were made for; they scale with it. */
const DRAWN_AT = 1760;
/** A small picture has coarser strokes, or they'd be too fine to see. */
const SMALL = 1000;
const COARSER = 1.35;

const VERTEX = /* glsl */ `
in vec2 aRay; out vec2 vRay; out vec2 vAt;
void main() { vRay = aRay; vAt = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5); gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const is = (name: keyof typeof Kind) => `${Kind[name]}.0`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uShape, uLook, uNoise, uNote;
/** What of the slopes the first pass covers: from, and how much. */
uniform vec4 uCover;
uniform vec2 uSize, uHand;
/** A stroke's unit, px. */
uniform float uUnit;
/** Another number, another drawing of the same. */
uniform float uTake;
uniform vec3 uInks[${INKS}];
/** Where a note is written: left, top, width, height (px); no width: nowhere. */
uniform vec4 uNoted;
in vec2 vRay; in vec2 vAt; out vec4 outColor;

// textureLod, not texture: inside branches there are no gradients to pick a
// level of detail by.

/** Four smooth noises at once, 0 to 1. */
vec4 noises(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); return textureLod(uNoise, (i + f + 0.5) / 256.0, 0.0); }
float noise(vec2 p) { return noises(p).r; }
float dice(float row, float seed) { return textureLod(uNoise, (vec2(row, seed) + 0.5) / 256.0, 0.0).g; }
float cloud(vec2 p) { return noise(p) * 0.5 + noise(p * 2.03 + 7.1) * 0.3 + noise(p * 4.1 + 3.7) * 0.2; }

vec2 acrossX, acrossY;
vec2 placeOf(vec2 off) { return (vRay + acrossX * off.x + acrossY * off.y - uCover.xy) / uCover.zw; }
struct Shape { vec3 faces; float near; float kind; };
Shape shapeAt(vec2 off) {
  vec4 s = textureLod(uShape, placeOf(off), 0.0);
  if (s.w < 0.5) return Shape(vec3(0.0, 0.0, -1.0), 1.0 / 1400.0, 0.0);
  vec3 n = vec3(s.xy, 1.0 - abs(s.x) - abs(s.y));
  float under = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -under : under;
  n.y += n.y >= 0.0 ? -under : under;
  return Shape(normalize(n), 1.0 / s.z, s.w);
}

/** What it's about: the print and the head. All else is drawn lighter. */
bool matters(float kind) { return kind >= ${is("print")} && kind != ${is("deep")}; }

/** How much of an outline is here: a fold, a step in depth, or something else beginning. */
float outlineAt(vec2 at, float w) {
  Shape c = shapeAt(at), l = shapeAt(at - vec2(w, 0)), r = shapeAt(at + vec2(w, 0)), u = shapeAt(at - vec2(0, w)), d = shapeAt(at + vec2(0, w));
  bool print = c.kind == ${is("print")};
  float step_ = (abs(l.near + r.near - 2.0 * c.near) + abs(u.near + d.near - 2.0 * c.near)) / c.near;
  float fold = (1.0 - dot(l.faces, r.faces)) + (1.0 - dot(u.faces, d.faces));
  float e = smoothstep(print ? 0.02 : 0.008, print ? 0.07 : 0.03, step_);
  e = max(e, (print ? 0.55 : 0.8) * smoothstep(print ? 0.35 : 0.18, print ? 1.1 : 0.7, fold));
  const float SHADOW = ${is("shadow")};
  if (c.kind == SHADOW || l.kind == SHADOW || r.kind == SHADOW || u.kind == SHADOW || d.kind == SHADOW) return e * 0.25;
  if (l.kind != r.kind || u.kind != d.kind) e = max(e, 0.9);
  return matters(c.kind) || matters(l.kind) || matters(r.kind) || matters(u.kind) || matters(d.kind) ? e : e * 0.6;
}

/** Strokes side by side, each of its own length, place and pressure. */
float hatch(vec2 p, float angle, float gap, float dark, float seed) {
  float s = sin(angle), c = cos(angle);
  vec2 q = vec2(c * p.x + s * p.y, c * p.y - s * p.x);
  q.y += (noise(vec2(q.x / 140.0, seed + floor(q.y / 90.0))) - 0.5) * 3.0;
  float row = floor(q.y / gap);
  float own = dice(row, seed);
  float off = fract(q.y / gap) - 0.5 + (own - 0.5) * 0.4;
  float part = fract(q.x / mix(90.0, 210.0, own) + own * 17.0);
  float press = smoothstep(0.0, 0.05, part) * (1.0 - smoothstep(0.55, 1.0, part) * 0.85);
  press *= 0.55 + 0.6 * noise(vec2(q.x / 22.0, row * 3.1 + seed));
  float w = mix(0.13, 0.46, dark);
  return (1.0 - smoothstep(w * 0.35, w, abs(off))) * press;
}

void main() {
  vec2 px = vAt * uSize / uUnit;
  acrossX = dFdx(vRay);
  acrossY = -dFdy(vRay);

  // A hand isn't steady: each outline is drawn twice, never quite the same.
  float line = 0.0;
  for (int i = 0; i < 2; i++) {
    bool first = i == 0;
    float s = float(i) * 31.0 + uTake * 5.0;
    vec2 off = (noises(px / 70.0 + s).rg - 0.5) * (first ? 4.0 : 8.0) + (noises(px / 14.0 + s).ba - 0.5) * 1.6;
    float e = outlineAt(off * uUnit, (first ? 1.15 : 0.75) * uUnit);
    line = max(line, e * (first ? 0.95 : 0.6) * (0.55 + 0.6 * noise(px / 38.0 + s + 20.0)));
  }

  // The shading doesn't keep quite inside the lines.
  vec2 sway = (noises(px / 40.0 + 3.0).rg - 0.5) * 5.0 * uUnit;
  float kind = shapeAt(sway).kind;
  vec4 look = textureLod(uLook, placeOf(sway), 0.0);
  float dark = kind > 0.5 ? 1.0 - look.x : 0.0;
  int ink = int(look.y * 255.0 + 0.5);
  bool colored = ink > 0;
  if (!matters(kind) && kind != ${is("shadow")}) dark *= 0.62;
  // What moves takes its strokes along.
  vec2 on = kind == ${is("head")} || kind == ${is("darkHead")} ? px - uHand / uUnit : px;
  float slant = kind == ${is("bed")} || kind == ${is("shadow")} ? -0.22 : -0.85 + 0.28 * sin(kind * 2.5);
  float shade = 0.0;
  if (dark > 0.06) shade = hatch(on, slant, 6.5, smoothstep(0.1, 0.8, dark), kind) * smoothstep(0.06, 0.34, dark) * 0.62;
  if (dark > 0.36) shade = max(shade, hatch(on, slant + 0.5, 6.0, smoothstep(0.35, 0.9, dark), kind + 40.0) * smoothstep(0.36, 0.62, dark) * 0.72);
  if (dark > 0.58) shade = max(shade, hatch(on, slant - 0.75, 5.5, smoothstep(0.5, 1.0, dark), kind + 80.0) * smoothstep(0.58, 0.82, dark) * 0.85);
  shade += dark * dark * 0.34;

  float grain = cloud(px * 0.55) * 0.65 + cloud(px * vec2(0.13, 0.31)) * 0.35;
  float rough = mix(1.0, smoothstep(0.24, 0.66, grain), 0.8);
  float fine = mix(1.0, smoothstep(0.16, 0.5, grain), 0.75);
  // It stops short of the paper's edge, unevenly.
  vec2 edge = min(px, uSize / uUnit - px);
  float inside = smoothstep(6.0, 46.0, min(edge.x, edge.y) + (cloud(px / 60.0) - 0.5) * 44.0);

  vec3 graphite = vec3(0.17, 0.17, 0.19);
  vec3 color = vec3(0.965, 0.949, 0.914) - (grain - 0.5) * 0.05;
  if (colored) {
    vec3 pencil = uInks[ink - 1];
    float fill = 0.26 + 0.42 * hatch(on, slant + 0.2, 5.0, 0.75, 7.0) + 0.6 * dark;
    shade += look.z * (0.35 + 0.5 * noise(px / vec2(60.0, 12.0) + 11.0)) * 0.85;
    color = mix(color, pencil, min(fill, 1.0) * rough * inside);
    color = mix(color, mix(pencil * 0.42, graphite, 0.35), min(shade, 1.0) * rough * inside * 0.62);
  } else {
    color = mix(color, graphite, min(shade, 1.0) * rough * inside * 0.86);
  }
  color = mix(color, graphite * 0.8, min(line, 1.0) * fine * inside);

  if (uNoted.z > 0.0) {
    vec2 at = (vAt * uSize - uNoted.xy) / uNoted.zw;
    if (all(greaterThan(at, vec2(0.0))) && all(lessThan(at, vec2(1.0)))) {
      // Rubbed out first, so it can be read.
      vec2 rim = min(at, 1.0 - at) * uNoted.zw / uUnit;
      float rubbed = smoothstep(0.0, 14.0, min(rim.x, rim.y) - 6.0 * noise(px / 20.0));
      color = mix(color, vec3(0.965, 0.949, 0.914) - (grain - 0.5) * 0.05, rubbed * 0.97);
      color = mix(color, graphite, (1.0 - textureLod(uNote, vec2(at.x, 1.0 - at.y), 0.0).r) * fine * 0.85);
    }
  }
  outColor = vec4(color, 1.0);
}`;

/** The same noise every time. */
function noiseTexture(): THREE.DataTexture {
  const data = new Uint8Array(256 * 256 * 4);
  let seed = 1;
  for (let i = 0; i < data.length; i++) {
    // Mulberry32.
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    data[i] = (t ^ (t >>> 14)) >>> 24;
  }
  const texture = new THREE.DataTexture(data, 256, 256);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export const pencilMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    depthTest: false,
    uniforms: {
      uShape: { value: null },
      uLook: { value: null },
      uNoise: { value: noiseTexture() },
      uNote: { value: null },
      uCover: { value: new THREE.Vector4() },
      uSize: { value: new THREE.Vector2() },
      uHand: { value: new THREE.Vector2() },
      uUnit: { value: 1 },
      uTake: { value: 0 },
      uInks: { value: Array.from({ length: INKS }, () => new THREE.Color()) },
      uNoted: { value: new THREE.Vector4() },
    },
  });

/** A stroke's unit in a picture this wide. */
export const unitOf = (width: number) => (width / DRAWN_AT) * (width < SMALL ? COARSER : 1);
