import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

/**
 * The intro dragon, in real 3D (Three.js) but drawn like the rest of the site:
 * flat, cel-shaded colour in the portfolio palette with black ink outlines
 * the same weight as the page's borders, so it reads as an illustration that
 * belongs on the paper, not a rendered model pasted on top of it.
 *
 * Design language, side-on and facing right (toward the wall it breaks):
 *  - body: one tapered form from the whip tail through strong hips, a deep chest
 *    and an S-curved neck; navy-blue back, paper-coloured belly plates with ink
 *    seams, and a faint printed scale pattern
 *  - dorsal ridge: a row of rounded-square plates set on their corners, coloured
 *    like the code tiles of the wall: the dragon is made of what it smashes
 *  - head: sculpted and angular (superellipse cross-sections), a heavy brow over
 *    a narrow glowing eye, a squared muzzle with an overbite and two fangs, and
 *    bone horns that sweep back in a ">" chevron
 *  - wings: navy arm and finger bones; sky-blue membranes printed with the
 *    page's blueprint dot grid, scalloped and inked along the trailing edge
 *  - tail: a long whip that sways, ending in a bone arrowhead
 *
 * The canvas is bigger than the dragon's box (see OVERSCAN) so wings never clip.
 * `mouth` gives where the mouth is, as a fraction of the dragon's box, so the
 * intro can aim the head at the wall. Call setFiring(bool), setActive(bool)
 * and dispose().
 */

export const OVERSCAN = 0.3; // canvas extends this fraction of the box on every side
const SPAN = 1 + OVERSCAN * 2;
const ASPECT = 1301 / 729; // the dragon's box (shared with the drawn fallback)
const INK_PX = 2.4; // outline width in CSS pixels (the page's borders are 2-3px)

const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (e0, e1, v) => {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

// The portfolio palette (global.css tokens) plus the intro's code-tile colours.
const PAL = {
  ink: "#000000",
  paper: "#efece3",
  paper2: "#e6e2d6",
  paper3: "#d9d4c5",
  sky: "#8fabd4",
  skySoft: "#c4d3e8",
  blue: "#4a70a9",
  blueDeep: "#3b5f96",
  tile: "#2f4f7a",
  navy: "#2a4466",
  night: "#213448",
};
const TILE_COLORS = [PAL.night, PAL.navy, PAL.blueDeep, PAL.blue, PAL.tile];
const color = (hex) => new THREE.Color(hex);
// seeded random, so the ridge tiles come out the same every visit
const rand = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

// ---------- shaders ----------
// The body and the wings bend in the vertex shader, so the colour pass and the
// ink pass always move together. The loop drives the uniforms.
//  BODY: vertices carry aT, where they sit along the spine (0 = tail tip,
//    1 = where the head sits). A wave travels from the chest to the tail tip
//    behind each wingbeat, the tail sways lazily side to side and lifts or
//    drags with the body's motion, the neck carries the head, and (BREATH)
//    the chest swells.
//  WING: the further from the shoulder, the more a vertex bends after the arm
//    (the tips trail each stroke), folds in toward it, and cups.
const DEFORM = /* glsl */ `
uniform float uTime;
#if defined(BODY)
attribute float aT;
uniform float uWavePhase;
uniform float uWaveAmp;
uniform float uSwayAmp;
uniform float uTailLift;
uniform vec3 uNeck;
uniform float uBreath;
vec3 deform(vec3 p, inout vec3 n) {
  float tail = smoothstep(TAIL_BASE, 0.0, aT);
  float w = tail * tail;
  float torso = 1.0 - smoothstep(0.7, 0.8, aT);
  p.y += uWaveAmp * (0.07 + 0.93 * w) * torso * sin(uWavePhase - (1.0 - aT) * 5.0);
  p.y += uTailLift * w;
  p.z += uSwayAmp * w * sin(uTime * 0.9 - (1.0 - aT) * 2.6 + 1.3);
  float nk = smoothstep(0.74, 1.0, aT);
  p += uNeck * (nk * nk);
  #ifdef BREATH
  float chest = smoothstep(0.46, 0.62, aT) * (1.0 - smoothstep(0.7, 0.8, aT));
  p += n * (uBreath * 0.035 * chest);
  #endif
  return p;
}
#elif defined(WING)
uniform float uBend;
uniform float uFold;
uniform float uCurl;
vec3 deform(vec3 p, inout vec3 n) {
  float u = clamp(-p.x / 7.7, 0.0, 1.0);
  p.x *= 1.0 - uFold * 0.32 * u;
  p.y *= 1.0 - uFold * 0.12 * u;
  float a = uBend * u * u;
  float c = cos(a), s = sin(a);
  p.xy = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  n.xy = vec2(c * n.x - s * n.y, s * n.x + c * n.y);
  p.z += uCurl * u * u;
  return p;
}
#else
vec3 deform(vec3 p, inout vec3 n) { return p; }
#endif
`;

const TOON_VERT = /* glsl */ `
${DEFORM}
varying vec3 vN;
varying vec3 vView;
varying vec2 vUv;
varying vec3 vCol;
void main() {
  vec3 nrm = normal;
  vec4 mv = modelViewMatrix * vec4(deform(position, nrm), 1.0);
  vN = normalize(normalMatrix * nrm);
  vView = -mv.xyz;
  vUv = uv;
  #ifdef USE_COLOR
  vCol = color;
  #else
  vCol = vec3(1.0);
  #endif
  gl_Position = projectionMatrix * mv;
}
`;

// Three hard bands: a cool shadow, the flat colour, and a lighter band facing
// the light; glossy parts (horns, claws, eye) also get a small hard glint.
const TOON_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uShadow;
uniform vec3 uHi;
uniform float uHiMix;
uniform float uHiAt;
uniform float uSpec;
uniform float uFlat;
uniform vec3 uEmissive;
uniform vec3 uLight;
#ifdef USE_MAP
uniform sampler2D uMap;
#endif
#ifdef SKIN
uniform vec3 uSeam;
uniform vec3 uBack;
uniform vec3 uFlank;
uniform vec3 uBelly;
#endif
varying vec3 vN;
varying vec3 vView;
varying vec2 vUv;
varying vec3 vCol;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(vView);
  float d = dot(n, uLight);
  float aa = max(fwidth(d), 1e-4);
  float lit = smoothstep(-aa, aa, d);
  #ifdef SKIN
  // Body skin. vCol carries (position round the body: 1 = spine, -1 = belly;
  // where the belly plates may show; 0). Colour fields are cut per pixel, so
  // the edges stay crisp: a darker saddle, lighter flanks, a pale belly.
  float cy = vCol.r;
  float ca = max(fwidth(cy), 1e-4);
  vec3 base = mix(uFlank, uBack, smoothstep(0.14 - ca, 0.14 + ca, cy));
  float edge = mix(-1.05, -0.42, vCol.g); // the belly field narrows to a point at the tail
  float belly = smoothstep(edge + ca, edge - ca, cy);
  base = mix(base, uBelly, belly);
  // the scale print shows in the shade and fades out in the light, the way an
  // illustrator hatches texture; the belly gets ink seams between its plates
  vec3 tex = texture2D(uMap, vUv).rgb;
  float f = abs(fract(vUv.x * 0.78) - 0.5);
  float seam = 1.0 - smoothstep(0.0, fwidth(vUv.x * 0.78) * 1.5, f - 0.012);
  base *= mix(mix(tex, vec3(1.0), lit * 0.75), mix(vec3(1.0), uSeam, seam), belly);
  #else
  vec3 base = uColor * vCol;
  #ifdef USE_MAP
  base *= texture2D(uMap, vUv).rgb;
  #endif
  #endif
  float hi = smoothstep(uHiAt - aa, uHiAt + aa, d);
  vec3 c = mix(base * uShadow, base, lit);
  c = mix(c, mix(base, uHi, uHiMix), hi);
  float s = dot(n, normalize(uLight + v));
  float sa = max(fwidth(s), 1e-4);
  c = mix(c, uHi, smoothstep(0.955 - sa, 0.955 + sa, s) * uSpec);
  c = mix(c, base, uFlat);
  gl_FragColor = vec4(c + uEmissive, 1.0);
  #include <colorspace_fragment>
}
`;

// Ink outline: the back faces, pushed out along the normal by a fixed number
// of screen pixels, so every edge gets the same pen width at any size.
const INK_VERT = /* glsl */ `
${DEFORM}
uniform float uWidth;
uniform vec2 uRes;
void main() {
  vec3 nrm = normal;
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(deform(position, nrm), 1.0);
  vec2 dir = (projectionMatrix * vec4(normalMatrix * nrm, 0.0)).xy * uRes;
  float l = length(dir);
  if (l > 1e-6) clip.xy += dir / l * (uWidth * 2.0 / uRes) * clip.w;
  gl_Position = clip;
}
`;
const INK_FRAG = /* glsl */ `
uniform vec3 uInk;
void main() {
  gl_FragColor = vec4(uInk, 1.0);
  #include <colorspace_fragment>
}
`;

// ---------- procedural textures ----------
/**
 * Scales, printed rather than modelled: offset rows of small rounded scales,
 * each just an ink arc on white (the texture multiplies the body colour), so
 * the skin reads as fine linework at a distance. Tiles seamlessly.
 */
function scaleTexture() {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const x = c.getContext("2d");
  x.fillStyle = "#ffffff";
  x.fillRect(0, 0, S, S);
  const COLS = 4, ROWS = 4;
  const w = S / COLS, h = S / ROWS;
  x.lineWidth = 5;
  x.strokeStyle = "rgba(20, 30, 60, 0.3)";
  for (let col = -1; col <= COLS; col++) {
    for (let row = -1; row <= ROWS; row++) {
      const cx = col * w + (row % 2 ? w / 2 : 0);
      const cy = row * h;
      for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
        // a "U" arc opening toward the head: the free edge of the scale
        x.beginPath();
        x.ellipse(cx + ox, cy + oy + h * 0.5, w * 0.42, h * 0.42, 0, Math.PI * 0.5, Math.PI * 1.5);
        x.stroke();
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * Wing membrane: sky-blue panels between the fingers (alternating a shade, like
 * folded paper), deepening toward the arm, printed with the page's blueprint
 * dot grid, with a thin pale band inside the trailing edge.
 */
function membraneTexture(shape, tips, wrist, bounds) {
  const W = 1024, H = 512;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const x = c.getContext("2d");
  const px = (p) => [((p.x - bounds.minX) / bounds.w) * W, (1 - (p.y - bounds.minY) / bounds.h) * H];
  x.fillStyle = PAL.sky;
  x.fillRect(0, 0, W, H);
  const [wx, wy] = px(wrist);
  // panels: wedges from the wrist between each pair of fingers
  const panel = ["#8fabd4", "#9ab4da", "#86a3cf", "#97b1d8", "#8aa7d1"];
  const fan = [...tips, { x: bounds.minX + bounds.w, y: bounds.minY }];
  for (let i = 0; i < fan.length - 1; i++) {
    const [ax, ay] = px(fan[i]);
    const [bx, by] = px(fan[i + 1]);
    x.beginPath();
    x.moveTo(wx, wy);
    x.lineTo(ax + (ax - wx) * 0.4, ay + (ay - wy) * 0.4);
    x.lineTo(bx + (bx - wx) * 0.4, by + (by - wy) * 0.4);
    x.closePath();
    x.fillStyle = panel[i % panel.length];
    x.fill();
  }
  // deeper toward the arm and body
  const g = x.createRadialGradient(wx, wy + H * 0.25, 10, wx, wy + H * 0.2, W * 0.55);
  g.addColorStop(0, "rgba(59, 95, 150, 0.55)");
  g.addColorStop(0.6, "rgba(74, 112, 169, 0.12)");
  g.addColorStop(1, "rgba(74, 112, 169, 0)");
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  // pale band just inside the trailing edge
  const edge = shape.getPoints(40).map((p) => px(p));
  x.save();
  x.beginPath();
  edge.forEach(([ex, ey], i) => (i ? x.lineTo(ex, ey) : x.moveTo(ex, ey)));
  x.closePath();
  x.clip();
  x.strokeStyle = "rgba(196, 211, 232, 0.9)";
  x.lineWidth = 16;
  x.lineJoin = "round";
  x.stroke();
  x.restore();
  // blueprint dot grid (as on the intro stage and the hero)
  x.fillStyle = "rgba(33, 52, 72, 0.32)";
  const step = 16;
  for (let yy = step / 2; yy < H; yy += step) for (let xx = step / 2; xx < W; xx += step) x.fillRect(xx - 1.5, yy - 1.5, 3, 3);
  // fine ink creases from the wrist along the middle of each panel
  x.strokeStyle = "rgba(33, 52, 72, 0.28)";
  x.lineWidth = 2;
  x.lineCap = "round";
  for (let i = 0; i < tips.length - 1; i++) {
    const [ax, ay] = px(tips[i]);
    const [bx, by] = px(tips[i + 1]);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    x.beginPath();
    x.moveTo(lerp(wx, mx, 0.18), lerp(wy, my, 0.18));
    x.quadraticCurveTo(lerp(wx, mx, 0.5) + 10, lerp(wy, my, 0.5) + 8, lerp(wx, mx, 0.72), lerp(wy, my, 0.72));
    x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// ---------- geometry ----------
/**
 * A tube along a curve whose cross-section is an ellipse that changes along it.
 * Frames use +Z as the side direction, so a curve drawn in the XY plane never
 * twists. radius(t) returns [up (toward the back), down (toward the belly),
 * depth]. Optional colorAt(t, cy, cz) gives vertex colours; with spine: true
 * each vertex also records t as aT (for the BODY bend).
 */
function taperedTube(points, radius, { segments = 160, radial = 28, colorAt = null, spine = false, uvRepeat = [8, 1] } = {}) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const pos = [], nor = [], uv = [], col = [], sw = [], idx = [];
  const side = V(0, 0, 1);
  const frames = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = curve.getPoint(t);
    const T = curve.getTangent(t).normalize();
    const B = side.clone().sub(T.clone().multiplyScalar(side.dot(T))).normalize();
    const N = new THREE.Vector3().crossVectors(B, T).normalize(); // in-plane, toward the back
    frames.push({ p, T, N, B });
    const [up, down, rz] = radius(t);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const cy = Math.cos(a), cz = Math.sin(a);
      const ry = cy > 0 ? up : down;
      const v = p.clone().add(N.clone().multiplyScalar(cy * ry)).add(B.clone().multiplyScalar(cz * rz));
      pos.push(v.x, v.y, v.z);
      const n = N.clone().multiplyScalar(cy / Math.max(ry, 1e-4)).add(B.clone().multiplyScalar(cz / Math.max(rz, 1e-4))).normalize();
      nor.push(n.x, n.y, n.z);
      uv.push(t * uvRepeat[0], (j / radial) * uvRepeat[1]);
      if (colorAt) {
        const c = colorAt(t, cy, cz);
        col.push(c.r, c.g, c.b);
      }
      if (spine) sw.push(t);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j, b = a + radial + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  // close both ends (no open pipe rims where limbs meet the body)
  for (const [ring, sign] of [[0, -1], [segments, 1]]) {
    const { p, T } = frames[ring];
    const centre = pos.length / 3;
    pos.push(p.x, p.y, p.z);
    nor.push(T.x * sign, T.y * sign, T.z * sign);
    uv.push(ring === 0 ? 0 : uvRepeat[0], 0.5);
    const base = ring * (radial + 1);
    if (colorAt) col.push(col[base * 3], col[base * 3 + 1], col[base * 3 + 2]);
    if (spine) sw.push(sw[base]);
    for (let j = 0; j < radial; j++) idx.push(centre, base + j, base + j + 1, centre, base + j + 1, base + j);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  if (colorAt) geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  if (spine) geo.setAttribute("aT", new THREE.Float32BufferAttribute(sw, 1));
  geo.setIndex(idx);
  return { geo, curve, frames };
}

/**
 * A closed, sculpted solid along +X: each row [x, centreY, up, down, halfWidth,
 * squareness] is a superellipse cross-section (2 = round, higher = boxier),
 * splined smoothly from row to row. Used for the skull, jaw, brows and blade.
 */
function loft(rows, { segs = 64, radial = 40 } = {}) {
  const N = rows.length;
  const at = (k, u) => {
    const i = Math.min(N - 2, Math.floor(u)), f = u - i;
    const p0 = rows[Math.max(0, i - 1)][k], p1 = rows[i][k], p2 = rows[i + 1][k], p3 = rows[Math.min(N - 1, i + 2)][k];
    return 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f);
  };
  const pos = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * (N - 1);
    const x = at(0, u), yc = at(1, u);
    const up = Math.max(1e-3, at(2, u)), dn = Math.max(1e-3, at(3, u)), w = Math.max(1e-3, at(4, u));
    const e = Math.max(1.6, at(5, u));
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const cy = Math.sign(c) * Math.abs(c) ** (2 / e);
      const cz = Math.sign(s) * Math.abs(s) ** (2 / e);
      pos.push(x, yc + cy * (cy > 0 ? up : dn), cz * w);
    }
  }
  const tip0 = pos.length / 3;
  pos.push(rows[0][0] - 0.004, rows[0][1], 0);
  const tip1 = tip0 + 1;
  pos.push(rows[N - 1][0] + 0.004, rows[N - 1][1], 0);
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j, b = i * radial + ((j + 1) % radial);
      const c = a + radial, d = b + radial;
      idx.push(a, b, c, b, d, c);
    }
  }
  const last = segs * radial;
  for (let j = 0; j < radial; j++) {
    const j1 = (j + 1) % radial;
    idx.push(tip0, j1, j);
    idx.push(tip1, last + j, last + j1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// A sphere with its seams welded, so the ink outline has no cracks. With
// `square` > 0 it becomes a rounded box (a superellipsoid).
function smoothSphere(square = 0, w = 24, h = 16) {
  let g = new THREE.SphereGeometry(1, w, h);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g, 1e-4);
  if (square > 0) {
    const a = g.attributes.position;
    const e = 1 - square;
    for (let i = 0; i < a.count; i++) {
      const f = (v) => Math.sign(v) * Math.abs(v) ** e;
      a.setXYZ(i, f(a.getX(i)), f(a.getY(i)), f(a.getZ(i)));
    }
  }
  g.computeVertexNormals();
  return g;
}

// A cone with its base at the origin, pointing +Y; the tip is welded so the
// outline closes there.
function coneGeo(r, len, radial = 12) {
  let g = new THREE.ConeGeometry(r, len, radial, 1, true);
  g.translate(0, len / 2, 0);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g, 1e-5);
  g.computeVertexNormals();
  return g;
}

// point an object's +Y along dir
function aim(obj, dir) {
  obj.quaternion.setFromUnitVectors(V(0, 1, 0), dir.clone().normalize());
  return obj;
}

// ---------- motion helpers ----------
/**
 * A damped spring: every moving part follows its target through one of these,
 * so motion eases in and out, carries momentum and settles (with a little
 * overshoot when damping < 1) instead of snapping. freq in Hz.
 */
class Spring {
  constructor(value = 0, freq = 2, damping = 1) {
    this.x = value;
    this.v = 0;
    this.w = 2 * Math.PI * freq;
    this.z = damping;
  }
  step(target, dt) {
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (this.w * this.w * (target - this.x) - 2 * this.z * this.w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}
// smooth, never-repeating drift in about [-1, 1] (a few incommensurate sines)
const drift = (t, seed) => 0.5 * Math.sin(t * 0.37 + seed) + 0.3 * Math.sin(t * 0.71 + seed * 2.1) + 0.2 * Math.sin(t * 1.33 + seed * 3.7);
const wrap = (p) => p - Math.floor(p);
// one wingbeat, phase 0..1 -> 0 (raised) .. 1 (down): a quick, strong
// downstroke and a slower recovery
const beatAt = (ph) => {
  ph = wrap(ph);
  return ph < 0.42 ? 0.5 - 0.5 * Math.cos((ph / 0.42) * Math.PI) : 0.5 + 0.5 * Math.cos(((ph - 0.42) / 0.58) * Math.PI);
};

// The spine curve parameter where the tail meets the hips (the 8th of the
// body's 17 spine points), shared by the build and the BODY bend.
const TAIL_T = 7 / 16;
const deformDefines = (mode) => {
  if (mode === "wing") return { WING: "" };
  if (mode === "body") return { BODY: "", TAIL_BASE: TAIL_T.toFixed(5) };
  if (mode === "breath") return { BODY: "", BREATH: "", TAIL_BASE: TAIL_T.toFixed(5) };
  return {};
};

export default class Dragon3D {
  constructor(host) {
    this.host = host;
    this.active = true;
    this.firing = false;
    this.mouth = { x: 0.93, y: 0.51 };
    this.t0 = performance.now();
    this.disposables = [];
    this.mats = [];
    this.uTime = { value: 0 };
    // shared by every material that bends (see DEFORM)
    this.U = {
      uWavePhase: { value: 0 },
      uWaveAmp: { value: 0 },
      uSwayAmp: { value: 0 },
      uTailLift: { value: 0 },
      uNeck: { value: new THREE.Vector3() },
      uBreath: { value: 0 },
      uBend: { value: 0 },
      uFold: { value: 0 },
      uCurl: { value: 0 },
    };
    this.motion = this.initMotion();
    this.uRes = { value: new THREE.Vector2(1, 1) };
    this.uWidth = { value: INK_PX };
    // light from the upper left, a little in front (like the Start button's shine)
    this.uLight = { value: V(-0.42, 0.78, 0.46).normalize() };

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping; // palette colours come out exact
    renderer.setClearColor(0x000000, 0);
    this.renderer = renderer;
    renderer.domElement.className = "intro__dragon-canvas";
    host.appendChild(renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, ASPECT, 0.1, 200);

    this.build();
    this.fit();
    this.resize();
    this.mouth = this.restMouth();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.loop = this.loop.bind(this);
    this.frame = requestAnimationFrame(this.loop);
  }

  // ---------- materials ----------
  // deform: null (rigid), "body", "breath" (body + chest swell) or "wing"
  toon({ base = "#ffffff", shadow = [0.6, 0.66, 0.82], hi = PAL.sky, hiMix = 0.3, hiAt = 0.74, spec = 0, flat = 0, emissive = "#000000", map = null, vertexColors = false, deform = null, skin = false, side = THREE.FrontSide } = {}) {
    const defines = deformDefines(deform);
    if (map) defines.USE_MAP = "";
    if (skin) defines.SKIN = "";
    const m = new THREE.ShaderMaterial({
      vertexShader: TOON_VERT,
      fragmentShader: TOON_FRAG,
      defines,
      vertexColors,
      side,
      uniforms: {
        ...this.U,
        uTime: this.uTime,
        uLight: this.uLight,
        uColor: { value: color(base) },
        uShadow: { value: new THREE.Vector3(...shadow) },
        uHi: { value: color(hi) },
        uHiMix: { value: hiMix },
        uHiAt: { value: hiAt },
        uSpec: { value: spec },
        uFlat: { value: flat },
        uEmissive: { value: color(emissive) },
        uMap: { value: map },
        uSeam: { value: color("#c2bcac") },
        uBack: { value: color(PAL.tile) },
        uFlank: { value: color(PAL.blueDeep) },
        uBelly: { value: color(PAL.paper) },
      },
    });
    this.mats.push(m);
    return m;
  }

  ink(deform = null) {
    this.inks ??= {};
    const key = deform ?? "rigid";
    if (this.inks[key]) return this.inks[key];
    const m = new THREE.ShaderMaterial({
      vertexShader: INK_VERT,
      fragmentShader: INK_FRAG,
      defines: deformDefines(deform),
      side: THREE.BackSide,
      uniforms: { ...this.U, uTime: this.uTime, uWidth: this.uWidth, uRes: this.uRes, uInk: { value: color(PAL.ink) } },
    });
    this.mats.push(m);
    this.inks[key] = m;
    return m;
  }

  // a mesh plus its ink outline (sharing the geometry)
  inked(geo, mat, { deform = null, outline = true } = {}) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(geo, mat));
    if (outline) g.add(new THREE.Mesh(geo, this.ink(deform)));
    this.disposables.push(geo);
    return g;
  }

  build() {
    const scales = scaleTexture();
    this.disposables.push(scales);
    const skin = this.toon({ vertexColors: true, map: scales, deform: "breath", skin: true, hiMix: 0.22 });
    const limb = this.toon({ base: PAL.tile });
    const head = this.toon({ base: PAL.tile, shadow: [0.58, 0.64, 0.8] });
    const throat = this.toon({ base: PAL.paper, shadow: [0.86, 0.85, 0.86], hi: "#ffffff", hiMix: 0.35 });
    const bone = this.toon({ base: PAL.paper, shadow: [0.84, 0.83, 0.85], hi: "#ffffff", hiMix: 0.45, hiAt: 0.7, spec: 0.9 });
    const boneBody = this.toon({ base: PAL.paper, shadow: [0.84, 0.83, 0.85], hi: "#ffffff", hiMix: 0.45, hiAt: 0.7, spec: 0.9, deform: "body" });
    const tiles = this.toon({ vertexColors: true, shadow: [0.62, 0.68, 0.82], hi: PAL.skySoft, hiMix: 0.32, hiAt: 0.62, deform: "body" });
    const wingLimb = this.toon({ base: PAL.tile, deform: "wing" });
    const wingBone = this.toon({ base: PAL.paper, shadow: [0.84, 0.83, 0.85], hi: "#ffffff", hiMix: 0.45, hiAt: 0.7, spec: 0.9, deform: "wing" });
    const eyeMat = this.toon({ base: PAL.skySoft, flat: 1, emissive: "#0b1626" });
    const inkFlat = this.toon({ base: PAL.ink, flat: 1 });
    const mouthMat = this.toon({ base: PAL.night, flat: 1 });

    const dragon = new THREE.Group();
    dragon.rotation.y = -0.2; // turned a little toward the camera
    this.scene.add(dragon);
    this.dragon = dragon;

    // ----- body: tail tip -> tail -> hips -> chest -> neck -> head -----
    const spine = [
      [-5.75, 0.05], [-5.2, 0.16], [-4.6, 0.06], [-4.0, -0.26], [-3.38, -0.64], [-2.7, -0.9], [-1.96, -0.98],
      [-1.26, -0.84], [-0.6, -0.6], [0.1, -0.47], [0.8, -0.37], [1.42, -0.2], [1.98, 0.1], [2.36, 0.52],
      [2.56, 1.0], [2.7, 1.42], [3.0, 1.7],
    ];
    const radii = [
      // [up, down]
      [0.02, 0.02], [0.035, 0.035], [0.055, 0.055], [0.08, 0.08], [0.11, 0.11], [0.15, 0.155], [0.2, 0.215],
      [0.29, 0.32], [0.42, 0.5], [0.4, 0.5], [0.46, 0.62], [0.5, 0.76], [0.42, 0.56], [0.33, 0.4],
      [0.29, 0.33], [0.27, 0.28], [0.25, 0.25],
    ];
    const n = spine.length - 1;
    const TAIL_BASE = TAIL_T; // where the tail joins the hips (curve parameter: 7 / n)
    const BELLY_FROM = 7.6 / n;
    const radiusAt = (t) => {
      const f = t * n, i = Math.min(n - 1, Math.floor(f)), k = smooth(0, 1, f - i) * 0.6 + (f - i) * 0.4;
      const up = lerp(radii[i][0], radii[i + 1][0], k);
      const dn = lerp(radii[i][1], radii[i + 1][1], k);
      const torso = smooth(0.4, 0.5, t) * (1 - smooth(0.8, 0.88, t)); // athletic: narrower side to side
      return [up, dn, Math.max(up, dn) * lerp(0.92, 0.74, torso)];
    };
    // the skin shader cuts the colour fields from these (see SKIN)
    const colorAt = (t, cy) => ({ r: cy, g: smooth(BELLY_FROM - 0.1, BELLY_FROM + 0.04, t), b: 0 });
    // (the belly seams in the shader count uv.x, so changing uvRepeat[0] respaces the plates)
    const body = taperedTube(spine.map(([x, y]) => V(x, y, 0)), radiusAt, { segments: 300, radial: 48, colorAt, spine: true, uvRepeat: [50, 14] });
    dragon.add(this.inked(body.geo, skin, { deform: "breath" }));
    this.spine = body.frames; // (the drawn fallback is cut into pieces along it)
    const frameAt = (t) => body.frames[Math.round(clamp01(t) * (body.frames.length - 1))];

    // ----- dorsal ridge: rounded-square tiles set on their corners -----
    {
      const unit = smoothSphere(0.62, 20, 14);
      const parts = [];
      const curveLen = body.curve.getLength();
      let s = 0.035 * curveLen, k = 0;
      const m4 = new THREE.Matrix4(), basis = new THREE.Matrix4(), local = new THREE.Matrix4();
      while (s < 0.985 * curveLen) {
        const t = body.curve.getUtoTmapping(s / curveLen);
        const [up] = radiusAt(t);
        // big over the shoulders, smaller down the tail and up toward the head
        const size = Math.min(0.27, Math.max(0.075, up * 0.85));
        const { p, T, N, B } = frameAt(t);
        const g = unit.clone();
        local.compose(V(0, 0, 0), new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), Math.PI / 4 + 0.32), V(size, size, size * 0.2));
        basis.makeBasis(T, N, B).setPosition(p.clone().add(N.clone().multiplyScalar(up * 0.95)));
        m4.multiplyMatrices(basis, local);
        g.applyMatrix4(m4);
        const count = g.attributes.position.count;
        const c = color(TILE_COLORS[Math.floor(rand(k + 3) * TILE_COLORS.length)]);
        g.setAttribute("color", new THREE.Float32BufferAttribute(new Array(count).fill(0).flatMap(() => [c.r, c.g, c.b]), 3));
        g.setAttribute("aT", new THREE.Float32BufferAttribute(new Array(count).fill(t), 1));
        parts.push(g);
        s += Math.max(0.17, size * 1.5); // gaps between tiles, like the wall
        k++;
      }
      const ridge = mergeGeometries(parts);
      parts.forEach((g) => g.dispose());
      unit.dispose();
      dragon.add(this.inked(ridge, tiles, { deform: "body" }));
    }

    // ----- tail tip: a bone arrowhead -----
    {
      const { p, T } = body.frames[0];
      const blade = loft([
        [0, 0, 0.03, 0.03, 0.03, 2],
        [0.05, 0.02, 0.24, 0.16, 0.035, 2.2],
        [0.14, 0.03, 0.2, 0.13, 0.03, 2.4],
        [0.36, 0.02, 0.09, 0.06, 0.02, 2.4],
        [0.58, 0.0, 0.01, 0.01, 0.006, 2],
      ], { segs: 40, radial: 24 });
      // it points back along the tail (-T)
      const q = new THREE.Quaternion().setFromUnitVectors(V(1, 0, 0), T.clone().negate());
      blade.applyQuaternion(q);
      blade.translate(p.x + T.x * 0.06, p.y + T.y * 0.06, p.z);
      blade.setAttribute("aT", new THREE.Float32BufferAttribute(new Array(blade.attributes.position.count).fill(0), 1));
      dragon.add(this.inked(blade, boneBody, { deform: "body" }));
    }

    // ----- head -----
    const headG = new THREE.Group();
    const neckEnd = body.frames[body.frames.length - 1];
    headG.position.copy(neckEnd.p).add(V(-0.02, 0.02, 0));
    headG.rotation.z = -0.2; // nose a little down, eyes on the target
    headG.scale.setScalar(1.3);
    dragon.add(headG);
    this.head = headG;
    this.headRest = headG.position.clone(); // the neck bend moves it from here
    this.eyes = [];

    // skull: rounded at the back, widest at the cheekbones, a hard brow line,
    // then a long squared muzzle with a nasal bump, ending in a blunt tip
    const skull = loft([
      [-0.46, 0.04, 0.03, 0.03, 0.03, 2],
      [-0.4, 0.05, 0.17, 0.13, 0.17, 2.2],
      [-0.22, 0.06, 0.27, 0.16, 0.25, 2.5],
      [0.02, 0.07, 0.29, 0.15, 0.27, 2.8],
      [0.26, 0.06, 0.24, 0.13, 0.22, 3.2],
      [0.5, 0.05, 0.19, 0.11, 0.17, 3.4],
      [0.74, 0.04, 0.17, 0.1, 0.145, 3.4],
      [0.94, 0.035, 0.165, 0.09, 0.13, 3.0],
      [1.08, 0.03, 0.12, 0.08, 0.105, 2.6],
      [1.15, 0.03, 0.04, 0.04, 0.04, 2.2],
    ]);
    headG.add(this.inked(skull, head));

    for (const s of [1, -1]) {
      // brow ridge: a heavy blade over the eye that dips toward the nose
      const brow = loft([
        [-0.32, 0, 0.01, 0.01, 0.01, 2],
        [-0.24, 0, 0.06, 0.03, 0.055, 2.4],
        [0.1, 0, 0.075, 0.03, 0.06, 2.8],
        [0.4, 0, 0.04, 0.02, 0.045, 2.6],
        [0.52, 0, 0.005, 0.005, 0.005, 2],
      ], { segs: 30, radial: 20 });
      const browG = this.inked(brow, head);
      browG.position.set(0.08, 0.26, 0.19 * s);
      browG.rotation.set(0.3 * s, 0.34 * s, -0.2);
      headG.add(browG);

      // the eye: a narrow, glowing almond under the brow, a black slit pupil
      const eye = this.inked(smoothSphere(0, 24, 16), eyeMat);
      eye.scale.set(0.095, 0.026, 0.03);
      eye.position.set(0.3, 0.15, 0.198 * s);
      eye.rotation.set(0, 0.38 * s, -0.3);
      headG.add(eye);
      const pupil = new THREE.Mesh(smoothSphere(0, 12, 10), inkFlat);
      this.disposables.push(pupil.geometry);
      pupil.scale.set(0.008, 0.024, 0.01);
      pupil.position.set(0.32, 0.146, 0.222 * s);
      headG.add(pupil);
      this.eyes.push({ eye, pupil, brow: browG });

      // nostril: a small inked slit near the tip
      const nos = new THREE.Mesh(smoothSphere(0, 12, 8), inkFlat);
      this.disposables.push(nos.geometry);
      nos.scale.set(0.035, 0.012, 0.012);
      nos.position.set(1.0, 0.16, 0.085 * s);
      nos.rotation.z = 0.25;
      headG.add(nos);

      // horns: a long pair sweeping back and up, a short pair below them;
      // together they make a ">" chevron behind the head
      const horn = (pts, r0) => {
        const tube = taperedTube(pts.map(([x, y, z]) => V(x, y, z * s)), (t) => {
          const r = r0 * (1 - t) ** 0.85 + 0.004;
          return [r, r, r];
        }, { segments: 48, radial: 14 });
        return this.inked(tube.geo, bone);
      };
      headG.add(horn([[0.0, 0.25, 0.13], [-0.4, 0.38, 0.18], [-0.86, 0.48, 0.21], [-1.3, 0.52, 0.2], [-1.66, 0.64, 0.17]], 0.095));
      headG.add(horn([[-0.14, 0.04, 0.2], [-0.5, -0.02, 0.26], [-0.84, -0.06, 0.28], [-1.08, 0.0, 0.27]], 0.06));

      // cheek blades framing the jaw
      for (let k = 0; k < 2; k++) {
        const c = this.inked(coneGeo(0.03, 0.26 - k * 0.07, 12), bone);
        aim(c, V(-1, -0.25 - k * 0.35, 0.32 * s));
        c.position.set(-0.22 - k * 0.02, -0.08 - k * 0.04, 0.15 * s);
        headG.add(c);
      }

      // two fangs that hang over the lower jaw even with the mouth shut
      const fang = this.inked(coneGeo(0.03, 0.12, 10), bone);
      aim(fang, V(0.15, -1, 0));
      fang.position.set(0.84, -0.02, 0.1 * s);
      headG.add(fang);
      // small upper teeth (seen when the jaw opens)
      for (let k = 0; k < 5; k++) {
        const tooth = new THREE.Mesh(coneGeo(0.014, 0.05, 8), bone);
        this.disposables.push(tooth.geometry);
        aim(tooth, V(0, -1, 0));
        tooth.position.set(0.28 + k * 0.11, -0.02, 0.1 * s * (1 - k * 0.07));
        headG.add(tooth);
      }
    }

    // inside of the mouth, kept within the muzzle
    const mouthIn = new THREE.Mesh(smoothSphere(0, 24, 12), mouthMat);
    this.disposables.push(mouthIn.geometry);
    mouthIn.scale.set(0.5, 0.03, 0.09);
    mouthIn.position.set(0.5, -0.03, 0);
    headG.add(mouthIn);

    // lower jaw on a hinge below the back of the skull
    const jawPivot = new THREE.Group();
    jawPivot.position.set(-0.22, -0.05, 0);
    headG.add(jawPivot);
    const jaw = loft([
      [0, -0.01, 0.03, 0.03, 0.05, 2],
      [0.06, -0.02, 0.08, 0.08, 0.19, 2.4],
      [0.38, -0.03, 0.07, 0.09, 0.17, 2.8],
      [0.74, -0.03, 0.05, 0.075, 0.13, 3.0],
      [1.02, -0.025, 0.045, 0.06, 0.1, 2.8],
      [1.16, -0.02, 0.035, 0.04, 0.075, 2.4],
      [1.2, -0.02, 0.01, 0.01, 0.01, 2],
    ]);
    jawPivot.add(this.inked(jaw, head));
    // pale throat line under the jaw
    const chin = loft([
      [0.1, -0.07, 0.01, 0.01, 0.01, 2],
      [0.2, -0.08, 0.03, 0.04, 0.13, 2.4],
      [0.62, -0.08, 0.03, 0.035, 0.1, 2.6],
      [1.04, -0.06, 0.02, 0.02, 0.06, 2.4],
      [1.12, -0.06, 0.005, 0.005, 0.005, 2],
    ], { segs: 30, radial: 20 });
    const chinG = this.inked(chin, throat, { outline: false });
    jawPivot.add(chinG);
    for (const s of [1, -1])
      for (let k = 0; k < 5; k++) {
        const tooth = new THREE.Mesh(coneGeo(0.014, 0.05, 8), bone);
        this.disposables.push(tooth.geometry);
        aim(tooth, V(0, 1, 0));
        tooth.position.set(0.46 + k * 0.12, 0.0, 0.085 * s * (1 - k * 0.08));
        jawPivot.add(tooth);
      }
    // dark inside of the open mouth: hinged at the jaw joint, it opens half as
    // far as the jaw so the gap between the jaws is filled
    const mouthFill = new THREE.Group();
    mouthFill.position.copy(jawPivot.position);
    headG.add(mouthFill);
    const fill = new THREE.Mesh(smoothSphere(0, 24, 12), mouthMat);
    this.disposables.push(fill.geometry);
    fill.scale.set(0.52, 0.05, 0.09);
    fill.position.set(0.58, 0.0, 0);
    mouthFill.add(fill);
    this.mouthFill = mouthFill;
    this.jawPivot = jawPivot;

    // where the mouth is (the intro aims it at the wall)
    this.mouthAnchor = new THREE.Object3D();
    this.mouthAnchor.position.set(1.12, -0.04, 0);
    headG.add(this.mouthAnchor);

    // ----- legs: tucked forelegs, hind legs drawn up for flight -----
    const foot = (parent, at, dir, s, size) => {
      const f = new THREE.Group();
      f.position.copy(at);
      f.rotation.z = Math.atan2(dir[1], dir[0]);
      parent.add(f);
      for (const [spread, len] of [[-0.5, 0.2], [0, 0.24], [0.5, 0.2]]) {
        const dz = Math.sin(spread) * s;
        const a = V(0, 0, 0);
        const b = V(len * 0.55 * size, 0.02 * size, dz * len * 0.5 * size);
        const c = V(len * size, -0.06 * size, dz * len * size);
        const toe = taperedTube([a, b, c], (t) => {
          const r = lerp(0.055, 0.03, t) * size;
          return [r, r, r];
        }, { segments: 16, radial: 12 });
        f.add(this.inked(toe.geo, limb));
        // curved bone claw hooking down
        const claw = this.inked(coneGeo(0.03 * size, 0.13 * size, 10), bone);
        aim(claw, c.clone().sub(b).normalize().add(V(0, -0.9, 0)));
        claw.position.copy(c);
        f.add(claw);
      }
    };
    this.legs = [];
    for (const s of [1, -1]) {
      const z = 0.3 * s;
      // hind leg: heavy thigh at the hip, knee forward, shin back, foot down
      const hip = new THREE.Group();
      hip.position.set(-0.55, -0.5, 0);
      dragon.add(hip);
      const hind = taperedTube([V(0, 0, z * 0.3), V(0.26, -0.56, z), V(-0.2, -0.9, z * 1.1), V(-0.04, -1.2, z * 1.12)], (t) => {
        const r = t < 0.36 ? lerp(0.42, 0.19, smooth(0, 0.36, t)) : lerp(0.17, 0.085, (t - 0.36) / 0.64);
        return [r, r, r * 0.85];
      }, { segments: 50, radial: 20, uvRepeat: [6, 2] });
      hip.add(this.inked(hind.geo, limb));
      foot(hip, V(-0.04, -1.22, z * 1.12), [0.55, -1], s, 1.15);
      // foreleg: from the chest, elbow back, forearm forward, claws curled
      const shoulder = new THREE.Group();
      shoulder.position.set(1.4, -0.42, 0);
      dragon.add(shoulder);
      const fore = taperedTube([V(0, 0, z * 0.2), V(-0.2, -0.52, z * 1.05), V(0.28, -0.76, z * 1.1), V(0.5, -0.72, z * 1.1)], (t) => {
        const r = t < 0.4 ? lerp(0.3, 0.13, smooth(0, 0.4, t)) : lerp(0.12, 0.07, (t - 0.4) / 0.6);
        return [r, r, r * 0.85];
      }, { segments: 40, radial: 18, uvRepeat: [5, 2] });
      shoulder.add(this.inked(fore.geo, limb));
      foot(shoulder, V(0.52, -0.72, z * 1.1), [1, -0.7], s, 1.0);
      this.legs.push({ hip, shoulder, s });
    }

    // ----- wings: navy bones, sky membrane printed with the dot grid -----
    const shoulderPt = V(1.15, 0.4, 0);
    const P = (x, y) => new THREE.Vector2(x, y);
    const elbow = P(-0.86, 0.78), wrist = P(-1.4, 2.82);
    const tips = [P(-7.7, 2.95), P(-6.75, 1.5), P(-5.45, 0.45), P(-3.7, -0.4)];
    const root = P(-1.7, -0.62);
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.quadraticCurveTo(elbow.x / 2 + 0.05, elbow.y / 2 - 0.07, elbow.x, elbow.y);
    shape.quadraticCurveTo((elbow.x + wrist.x) / 2 + 0.12, (elbow.y + wrist.y) / 2, wrist.x, wrist.y);
    shape.quadraticCurveTo((wrist.x + tips[0].x) / 2, (wrist.y + tips[0].y) / 2 + 0.5, tips[0].x, tips[0].y);
    for (let i = 1; i < tips.length; i++) {
      const a = tips[i - 1], b = tips[i];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      shape.quadraticCurveTo(lerp(mx, wrist.x, 0.5), lerp(my, wrist.y, 0.5), b.x, b.y); // deep scallops
    }
    const last = tips[tips.length - 1];
    shape.quadraticCurveTo(lerp((last.x + root.x) / 2, wrist.x, 0.35), lerp((last.y + root.y) / 2, wrist.y, 0.35), root.x, root.y);
    shape.quadraticCurveTo(root.x / 2, root.y / 2 - 0.05, 0, 0);
    const memGeo = new THREE.ShapeGeometry(shape, 28);
    memGeo.computeBoundingBox();
    const bb = memGeo.boundingBox;
    const bounds = { minX: bb.min.x, minY: bb.min.y, w: bb.max.x - bb.min.x, h: bb.max.y - bb.min.y };
    const billow = (x, y) => 0.14 * Math.sin(((x - bounds.minX) / bounds.w) * Math.PI) * Math.sin(((y - bounds.minY) / bounds.h) * Math.PI);
    {
      const a = memGeo.attributes.position, u = memGeo.attributes.uv;
      for (let i = 0; i < a.count; i++) {
        u.setXY(i, (a.getX(i) - bounds.minX) / bounds.w, (a.getY(i) - bounds.minY) / bounds.h);
        a.setZ(i, billow(a.getX(i), a.getY(i)));
      }
      memGeo.computeVertexNormals();
    }
    const memTex = membraneTexture(shape, tips, wrist, bounds);
    const memMat = this.toon({ map: memTex, shadow: [0.74, 0.78, 0.9], hi: PAL.skySoft, hiMix: 0.4, hiAt: 0.7, side: THREE.DoubleSide, deform: "wing" });
    const farMemMat = this.toon({ base: "#c6cfdf", map: memTex, shadow: [0.7, 0.74, 0.86], hi: PAL.sky, hiMix: 0.2, hiAt: 0.8, side: THREE.DoubleSide, deform: "wing" });
    this.disposables.push(memGeo, memTex);
    // the ink line along the trailing edge (the bones ink the leading edge),
    // traced as straight pieces so the sharp finger tips don't overshoot
    const trailing = new THREE.CurvePath();
    shape.curves.slice(3, shape.curves.length - 1).forEach((c) => {
      const pts = c.getPoints(24).map((p) => V(p.x, p.y, billow(p.x, p.y)));
      for (let i = 1; i < pts.length; i++) trailing.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
    });
    const edgeGeo = new THREE.TubeGeometry(trailing, 900, 0.026, 6, false);
    const edgeMat = this.toon({ base: PAL.ink, flat: 1, deform: "wing" });
    this.disposables.push(edgeGeo);

    const makeWing = (s) => {
      const pivot = new THREE.Group();
      pivot.position.copy(shoulderPt).add(V(0, 0, 0.34 * s));
      const wing = new THREE.Group();
      pivot.add(wing);
      const mem = new THREE.Mesh(memGeo, s < 0 ? farMemMat : memMat);
      wing.add(mem);
      wing.add(new THREE.Mesh(edgeGeo, edgeMat));
      const addBone = (a, b, r0, r1, mid) => {
        const pts = [V(a.x, a.y, 0.02), mid ? V(mid.x, mid.y, 0.03) : V((a.x + b.x) / 2, (a.y + b.y) / 2, 0.03), V(b.x, b.y, 0.02)];
        const tube = taperedTube(pts, (t) => {
          const r = lerp(r0, r1, t);
          return [r, r, r];
        }, { segments: 36, radial: 12 });
        wing.add(this.inked(tube.geo, wingLimb, { deform: "wing" }));
      };
      addBone(P(0, 0), elbow, 0.13, 0.075);
      addBone(elbow, wrist, 0.075, 0.05, P((elbow.x + wrist.x) / 2 + 0.16, (elbow.y + wrist.y) / 2));
      tips.forEach((t, i) => {
        // each finger bows outward in a long curve
        const dx = t.x - wrist.x, dy = t.y - wrist.y, L = Math.hypot(dx, dy);
        const mid = P((wrist.x + t.x) / 2 + (dy / L) * 0.12, (wrist.y + t.y) / 2 - (dx / L) * 0.12 + (i === 0 ? 0.22 : 0));
        addBone(wrist, t, i === 0 ? 0.05 : 0.036, 0.008, mid);
      });
      for (const [p, r] of [[elbow, 0.1], [wrist, 0.08]]) {
        // baked into wing space (not a scaled object) so the WING bend
        // reads true wing positions
        const g = smoothSphere(0, 16, 12);
        g.scale(r, r, r);
        g.translate(p.x, p.y, 0.02);
        wing.add(this.inked(g, wingLimb, { deform: "wing" }));
      }
      // hooked bone thumb-claw at the wrist
      const tg = coneGeo(0.045, 0.3, 12);
      tg.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), V(0.5, 1, 0).normalize()));
      tg.translate(wrist.x, wrist.y, 0.03);
      wing.add(this.inked(tg, wingBone, { deform: "wing" }));
      if (s < 0) wing.scale.z = -1; // the far wing is a mirror image
      dragon.add(pivot);
      return wing;
    };
    this.wingFar = makeWing(-1);
    this.wingNear = makeWing(1);
  }

  // Frame the camera so the dragon (wings raised) fills its box.
  fit() {
    this.wingNear.rotation.set(0.14, 0, -0.2);
    this.wingFar.rotation.set(-0.14, 0, -0.2);
    this.dragon.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.dragon);
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    const w = Math.max(size.x, size.y * ASPECT) * 1.0;
    const viewH = (w / ASPECT) * SPAN;
    const dist = viewH / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) + c.z;
    this.camera.position.set(c.x, c.y + 0.6, dist);
    this.camera.lookAt(c.x, c.y, c.z);
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.uRes.value.set(w * pr, h * pr);
    // the pen gets a touch thinner when the dragon is drawn small (phones)
    this.uWidth.value = INK_PX * pr * Math.min(1, Math.max(0.7, w / 900));
  }

  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    if (on) this.frame = requestAnimationFrame(this.loop);
    else cancelAnimationFrame(this.frame);
  }

  setFiring(on) {
    if (on && !this.firing) this.motion.roarAge = 0;
    this.firing = on;
  }

  /**
   * Where the page has put the dragon, in dragon-widths (x right, y down).
   * Call it whenever the dragon is moved; from the change over time the dragon
   * knows how it is travelling and its body reacts: harder beats to climb,
   * wings tucked and tail streaming in a fast charge, legs swinging with it.
   */
  follow(x, y) {
    const m = this.motion, now = performance.now();
    const dt = (now - m.lastFollow) / 1000;
    if (m.lastFollow && dt > 0.004 && dt < 0.25) {
      const dx = x - m.fx, dy = y - m.fy;
      // a jump (skip, resize, scene change) is not flight
      if (Math.hypot(dx, dy) < 0.6) m.rawVel.set(dx / dt, -dy / dt);
    }
    if (!m.lastFollow || dt > 0.004) {
      m.fx = x;
      m.fy = y;
      m.lastFollow = now;
    }
  }

  // A look straight at the viewer, and a blink (its goodbye before it dives).
  glance() {
    const m = this.motion;
    m.target = { yaw: -0.45, pitch: 0.08, roll: 0.06 };
    m.lookTimer = 1.5;
    m.blinkAt = Math.min(m.blinkAt, 0.6);
  }

  // The dragon has just hit something hard (the wall).
  hit() {
    this.motion.hitAge = 0;
    this.motion.exertion = Math.min(1.5, this.motion.exertion + 0.9);
  }

  initMotion() {
    return {
      last: 0,
      phase: 0.15,
      breathPhase: 0,
      exertion: 0,
      hitAge: Infinity,
      roarAge: Infinity,
      fx: 0,
      fy: 0,
      lastFollow: 0,
      rawVel: new THREE.Vector2(),
      velX: new Spring(0, 1.1, 1),
      velY: new Spring(0, 1.1, 1),
      tuck: new Spring(0, 0.9, 1),
      lift: new Spring(0, 1.15, 0.5), // body rides each beat with weight, a little behind it
      pitch: new Spring(0.02, 0.8, 0.8),
      tail: new Spring(0, 1.1, 0.35), // whippy: overshoots and swings back
      legs: new Spring(0, 1.4, 0.3),
      yaw: new Spring(0, 1.3, 0.72),
      look: new Spring(0, 1.2, 0.72),
      roll: new Spring(0, 1.0, 0.6),
      gaze: new Spring(0, 6, 0.9), // the eyes lead, the head follows
      jaw: new Spring(0, 3.2, 0.5),
      squint: new Spring(0, 4, 1),
      target: { yaw: 0, pitch: 0, roll: 0 },
      lookTimer: 1.2,
      blinkAt: 1.5 + Math.random() * 2,
      blinkT: Infinity,
      blinkTwice: false,
    };
  }

  // Pick where the dragon looks next: mostly ahead (at the wall, the button),
  // sometimes a glance at the viewer, a look up, or a curious head tilt.
  chooseLook() {
    const m = this.motion, r = Math.random();
    const prev = m.target;
    if (r < 0.4) m.target = { yaw: 0.04 * (Math.random() - 0.5), pitch: 0.03 * (Math.random() - 0.5), roll: 0 };
    else if (r < 0.66) m.target = { yaw: -0.42, pitch: 0.06, roll: 0.05 }; // at the viewer
    else if (r < 0.8) m.target = { yaw: -0.12, pitch: 0.2, roll: -0.04 }; // up and ahead
    else if (r < 0.92) m.target = { yaw: -0.3, pitch: -0.02, roll: (Math.random() < 0.5 ? -1 : 1) * 0.16 }; // curious tilt
    else m.target = { yaw: 0.22, pitch: -0.1, roll: 0.06 }; // down and back, over the shoulder
    m.lookTimer = 1.4 + Math.random() * 3.2;
    // big gaze shifts often come with a blink, as in real eyes
    if (Math.abs(m.target.yaw - prev.yaw) + Math.abs(m.target.pitch - prev.pitch) > 0.3 && Math.random() < 0.6) m.blinkAt = 0;
  }

  // Rest pose mouth position, as a fraction of the dragon's box (for aiming).
  restMouth() {
    this.dragon.updateMatrixWorld(true);
    this.camera.updateMatrixWorld();
    const v = new THREE.Vector3();
    this.mouthAnchor.getWorldPosition(v);
    v.project(this.camera);
    return { x: ((v.x + 1) / 2) * SPAN - OVERSCAN, y: ((1 - v.y) / 2) * SPAN - OVERSCAN };
  }

  loop(now) {
    if (!this.active) return;
    this.frame = requestAnimationFrame(this.loop);
    const m = this.motion, U = this.U, rad = THREE.MathUtils.degToRad;
    const dt = m.last ? Math.min(0.05, Math.max(0.001, (now - m.last) / 1000)) : 1 / 60;
    m.last = now;
    const t = (now - this.t0) / 1000;
    this.uTime.value = t;

    // ---- how it is travelling (from follow), smoothed
    if (performance.now() - m.lastFollow > 120) m.rawVel.set(0, 0);
    const vx = m.velX.step(Math.max(-6, Math.min(6, m.rawVel.x)), dt);
    const vy = m.velY.step(Math.max(-6, Math.min(6, m.rawVel.y)), dt);
    const climb = Math.max(-1, Math.min(1, vy / 1.2));
    // fast charge or steep dive: wings drawn in
    const tuck = m.tuck.step(Math.max(smooth(0.7, 2.2, vx) * (this.firing ? 1 : 0.85), smooth(0.9, 2.6, -vy) * 0.95), dt);
    m.hitAge += dt;
    m.roarAge += dt;
    const hit = m.hitAge;
    const recoil = hit < 3 ? Math.exp(-hit * 5) * Math.cos(hit * 9) : 0;
    // effort: climbing, charging and the hit leave it breathing hard for a while
    m.exertion = Math.max(m.exertion - dt * 0.18, Math.max(0, climb) * 0.8, tuck * 0.7);

    // ---- wingbeat: the phase runs faster when working, slower when coasting,
    // and the rate changes smoothly, so there are never jumps between beats
    // (plus a slow drift, so no two beats are quite alike)
    const freq = 0.68 * (1 + 0.07 * drift(t * 0.31, 17)) * (1 + 0.45 * Math.max(0, climb) + 0.3 * Math.min(1, m.exertion)) * (1 - 0.3 * tuck);
    m.phase = wrap(m.phase + dt * freq);
    const amp = lerp(1, 0.38, tuck);
    const swingDeg = (ph) => lerp(-14, 17, beatAt(ph)) * amp + 8 * tuck;
    const b = beatAt(m.phase);
    // the arm leads and the fingertips trail it (bend), the wing folds in on
    // the recovery, and the membrane cups while it pushes air
    const swing = rad(swingDeg(m.phase));
    const bend = (rad(swingDeg(m.phase - 0.12)) - swing) * 0.9;
    const recovering = wrap(m.phase) > 0.42 ? Math.sin((Math.PI * (wrap(m.phase) - 0.42)) / 0.58) : 0;
    const flare = hit < 2 ? Math.exp(-hit * 3.5) : 0; // wings thrown wide by the impact
    U.uBend.value = bend - 0.25 * flare;
    U.uFold.value = 0.06 + 0.22 * recovering * amp + 0.5 * tuck - 0.25 * flare;
    U.uCurl.value = 0.32 * (beatAt(m.phase) - beatAt(m.phase - 0.03)) / 0.11;
    const tilt = rad(lerp(6, 21, b) * amp + 5 * tuck);
    this.wingNear.rotation.set(tilt, 0, swing);
    this.wingFar.rotation.set(-tilt, 0, rad(swingDeg(m.phase - 0.025)) - rad(6)); // a hair behind

    // ---- body: lifted by each downstroke, riding a spring so it has weight
    // a slow rise and fall under it all, as if riding the air
    const hover = 0.12 * drift(t * 0.45, 23) * (1 - tuck);
    const y = m.lift.step(lerp(-0.1, 0.16, b) * lerp(1, 0.4, tuck) + 0.05 * climb + hover, dt);
    const bodyVy = m.lift.v;
    this.dragon.position.y = y;
    // pitch: nose up to climb, level in the charge, a rock with each beat, a jolt on impact
    const pitch = m.pitch.step(0.02 + 0.09 * climb - 0.05 * tuck + 0.025 * (0.5 - b) + 0.1 * recoil, dt);
    this.dragon.rotation.z = pitch;
    this.dragon.rotation.y = -0.2 + 0.035 * drift(t * 0.5, 2); // drifts, never quite still
    this.dragon.rotation.x = 0.02 * drift(t * 0.4, 5);

    // ---- spine: a wave rolls from the chest down the tail behind each beat;
    // the tail lags the body's rise and fall, trails a climb and whips on impact
    U.uWavePhase.value = m.phase * Math.PI * 2 - 0.7;
    U.uWaveAmp.value = (0.13 + 0.08 * Math.min(1, m.exertion)) * lerp(1, 0.45, tuck);
    U.uSwayAmp.value = 0.24 * lerp(1, 0.35, tuck);
    const whip = hit < 3 ? 0.55 * Math.exp(-hit * 2.2) * Math.sin(hit * 11) : 0;
    U.uTailLift.value = m.tail.step(-0.45 * bodyVy - 0.22 * climb + 0.12 * tuck, dt) + whip;

    // ---- breathing: slow at rest, quick after effort; the chest swells and
    // the neck rises a touch on each breath
    m.breathPhase = wrap(m.breathPhase + dt * lerp(0.24, 0.62, Math.min(1, m.exertion)));
    const breath = Math.sin(m.breathPhase * Math.PI * 2);
    U.uBreath.value = breath * (1 - 0.5 * tuck);

    // ---- attention: pick something to look at every few seconds; in a charge
    // or a roar it stares straight at the target
    m.lookTimer -= dt;
    const focused = tuck > 0.25 || this.firing || hit < 1.4;
    if (focused) {
      m.target = { yaw: 0, pitch: -0.04, roll: 0 };
      m.lookTimer = Math.max(m.lookTimer, 0.6);
    } else if (m.lookTimer <= 0) this.chooseLook();
    const tg = m.target;
    const gaze = m.gaze.step(tg.yaw * 0.5 - tg.pitch * 0.4, dt); // eyes get there first
    let yaw = m.yaw.step(tg.yaw, dt) + 0.04 * drift(t * 0.8, 7);
    let headPitch = m.look.step(tg.pitch, dt) + 0.03 * drift(t * 0.9, 11);
    let roll = m.roll.step(tg.roll, dt) + 0.025 * drift(t * 0.7, 13);
    // impact: snaps back, then shakes it off
    headPitch += 0.3 * recoil;
    if (hit > 0.5 && hit < 1.3) {
      const env = Math.sin((Math.PI * (hit - 0.5)) / 0.8);
      roll += 0.17 * env * Math.sin((hit - 0.5) * 30);
      yaw += 0.07 * env * Math.sin((hit - 0.5) * 30 + 1.2);
    }
    // roar: a short duck (anticipation), then the head rears and the jaw drops
    let jawTarget = 0;
    if (this.firing) {
      const ra = m.roarAge;
      headPitch += ra < 0.16 ? -0.07 * Math.sin((Math.PI * ra) / 0.16) : 0.1;
      jawTarget = ra < 0.12 ? -0.02 : 0.5;
      roll += 0.015 * Math.sin(t * 31); // a tremble while it roars
    }
    // the head stays steady while the body bobs (like a bird's), the neck
    // carries part of every look, and it reaches forward into a charge
    const neck = U.uNeck.value;
    neck.set(
      0.1 * tuck + (this.firing ? 0.08 : 0) - 0.14 * Math.max(0, recoil),
      -0.55 * (y - 0.03) + 0.35 * headPitch + 0.02 * breath,
      -0.45 * yaw,
    );
    this.head.position.copy(this.headRest).add(neck);
    this.head.rotation.set(roll, yaw * 0.7, -0.2 + headPitch * 0.75);
    const jaw = Math.max(-0.02, m.jaw.step(jawTarget, dt)) + (this.firing ? 0.025 * Math.sin(t * 38) : 0);
    this.jawPivot.rotation.z = -jaw;
    this.mouthFill.rotation.z = -jaw * 0.5;

    // ---- eyes: blinks (now and then a double), squeezed shut by the impact,
    // narrowed in a roar or a charge; the pupils lead every look
    m.blinkAt -= dt;
    if (m.blinkAt <= 0 && m.blinkT === Infinity) {
      m.blinkT = 0;
      m.blinkTwice = Math.random() < 0.2;
      m.blinkAt = 2.2 + Math.random() * 4.5;
    }
    let lid = 0;
    if (m.blinkT !== Infinity) {
      m.blinkT += dt;
      const bt = m.blinkT;
      // closes fast (60ms), opens slower (110ms)
      lid = bt < 0.06 ? bt / 0.06 : Math.max(0, 1 - (bt - 0.06) / 0.11);
      if (bt > 0.17) {
        if (m.blinkTwice) {
          m.blinkTwice = false;
          m.blinkT = -0.08; // a short pause, then again
        } else m.blinkT = Infinity;
      }
      lid = Math.max(0, lid);
    }
    if (hit < 0.3) lid = 1;
    else if (hit < 0.45) lid = Math.max(lid, 1 - (hit - 0.3) / 0.15);
    const squint = m.squint.step(this.firing ? 0.5 : tuck * 0.35, dt);
    lid = Math.max(lid, squint);
    for (const { eye, pupil, brow } of this.eyes) {
      eye.scale.y = 0.026 * (1 - 0.9 * lid);
      pupil.scale.y = 0.024 * Math.max(0, 1 - 1.3 * lid);
      pupil.position.x = 0.32 + Math.max(-0.03, Math.min(0.03, -gaze * 0.06));
      brow.position.y = 0.26 - 0.014 * lid;
    }

    // ---- legs: swing behind the body's rise and fall, draw up for speed,
    // and never move quite in step with each other
    const legSwing = m.legs.step(-0.35 * bodyVy, dt);
    for (const { hip, shoulder, s } of this.legs) {
      hip.rotation.z = legSwing - 0.32 * tuck + 0.03 * Math.sin(t * 1.3 + s) - 0.15 * recoil;
      shoulder.rotation.z = -0.6 * legSwing + 0.28 * tuck + 0.03 * Math.sin(t * 1.1 + s * 2) + (this.firing ? 0.08 : 0);
    }

    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.active = false;
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    for (const d of this.disposables) d.dispose?.();
    for (const m of this.mats) m.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

// three.js r163+ draws with WebGL 2 only
export function webglAvailable() {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}
