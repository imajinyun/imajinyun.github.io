/*
 * solar.js — minimal WebGL solar system for the Hugo shortcode `solar`.
 *
 * Eight planets orbit a sun that drifts through interstellar space; the
 * camera follows the sun while a two-layer starfield streams past. Drag or
 * arrow keys orbit the camera, wheel / buttons zoom, Space pauses, Home
 * resets the view. No dependencies beyond gl.js.
 */
import {
  clamp,
  createProgram,
  buildSphere,
  buildRing,
  buildCircle,
  multiply,
  perspective,
  translation,
  scaling,
  rotationX,
  rotationY,
  rotationZ,
  lookAt,
  project,
  getAnisotropy,
  createTexture,
  uploadTexture,
  loadImage
} from '../gl/gl.js?v=1';

var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var MAX_DPR = 2;
var FOV = (46 * Math.PI) / 180;
var FIT_RADIUS = 11.8; // outer orbit plus room for the planet and camera lag
var ZOOM_MIN = 0.5;
var ZOOM_MAX = 3.5;
var PITCH_LIMIT = 1.45;
var SUN_RADIUS = 0.95;
var EARTH_YEAR = 12; // seconds per earth orbit
var SPIN_PERIOD = 8; // seconds per earth rotation
var DRIFT_RADIUS = 60; // radius of the sun's path through space
var DRIFT_SPEED = 0.9; // units per second along that path
var STAR_COUNT = 9000;
var STAR_SPREAD = 40; // starfield box half-size (the box is centred on the camera)
var ORBIT_SEGMENTS = 180;
var DEG = Math.PI / 180;

// Display units: orbits follow 2.4 * a^0.45 (a in AU), radii follow
// 0.13 * (R / R_earth)^0.5 and periods follow Kepler's law on the display
// orbits. Tilts, nodes and inclinations are real values in degrees; spin is
// the rotation period in earth days. Tilts above 90° give retrograde spin. Phases are
// chosen so the opening view has every planet sunlit and clear of the corona.
var PLANETS = [
  { name: 'mercury', radius: 0.081, orbit: 1.56, period: 0.524, tilt: 0.03, node: 48, incl: 7.0, spin: 58.6, phase: 3.88, color: [0.55, 0.52, 0.49] },
  { name: 'venus', radius: 0.127, orbit: 2.07, period: 0.801, tilt: 177.4, node: 76, incl: 3.4, spin: 243, phase: 6.71, color: [0.85, 0.71, 0.49] },
  { name: 'earth', radius: 0.130, orbit: 2.40, period: 1.0, tilt: 23.4, node: 0, incl: 0.0, spin: 1, phase: 3.44, color: [0.23, 0.43, 0.65] },
  { name: 'mars', radius: 0.095, orbit: 2.90, period: 1.328, tilt: 25.2, node: 49, incl: 1.85, spin: 1.03, phase: 6.19, color: [0.71, 0.33, 0.17] },
  { name: 'jupiter', radius: 0.435, orbit: 5.03, period: 3.034, tilt: 3.1, node: 100, incl: 1.3, spin: 0.41, phase: 5.36, color: [0.79, 0.64, 0.48] },
  { name: 'saturn', radius: 0.400, orbit: 6.57, period: 4.529, tilt: 26.7, node: 113, incl: 2.5, spin: 0.45, phase: 4.97, color: [0.85, 0.75, 0.54], ring: { inner: 1.24, outer: 2.27 } },
  { name: 'uranus', radius: 0.260, orbit: 8.89, period: 7.13, tilt: 97.8, node: 74, incl: 0.77, spin: 0.72, phase: 6.67, color: [0.62, 0.84, 0.85] },
  { name: 'neptune', radius: 0.256, orbit: 10.76, period: 9.49, tilt: 28.3, node: 131, incl: 1.77, spin: 0.67, phase: 1.0, color: [0.27, 0.40, 0.82] }
];

var STARS_VERT = [
  'attribute vec3 aPos;',
  'attribute vec2 aMeta;',
  'attribute float aLayer;',
  'uniform mat4 uVP;',
  'uniform vec3 uTarget;',
  'uniform vec3 uEye;',
  'uniform float uTime;',
  'uniform float uDpr;',
  'uniform float uSpread;',
  'varying float vAlpha;',
  'void main() {',
  // Each layer scrolls at its own fraction of the sun's drift (parallax)
  // and wraps around inside a box centred on the camera, so the field never
  // runs out and its density stays the same wherever the sun travels.
  '  float k = mix(0.12, 0.4, aLayer);',
  '  vec3 p = uEye + mod(aPos - uTarget * k + uSpread, 2.0 * uSpread) - uSpread;',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '  float tw = 0.7 + 0.3 * sin(uTime * 1.3 + aMeta.y);',
  '  gl_PointSize = aMeta.x * uDpr;',
  '  float fade = 1.0 - smoothstep(uSpread * 0.4, uSpread * 0.95, length(p - uEye));',
  '  vAlpha = mix(0.5, 0.95, aLayer) * tw * fade;',
  '}'
].join('\n');

var STARS_FRAG = [
  'precision mediump float;',
  'varying float vAlpha;',
  'uniform vec3 uColor;',
  'void main() {',
  '  float a = 1.0 - smoothstep(0.1, 0.5, length(gl_PointCoord - vec2(0.5)));',
  '  gl_FragColor = vec4(uColor * a * vAlpha, a * vAlpha);',
  '}'
].join('\n');

var ORBIT_VERT = [
  'attribute vec3 aPos;',
  'uniform mat4 uMVP;',
  'void main() {',
  '  gl_Position = uMVP * vec4(aPos, 1.0);',
  '}'
].join('\n');

var ORBIT_FRAG = [
  'precision mediump float;',
  'uniform vec4 uColor;',
  'void main() {',
  '  gl_FragColor = uColor;',
  '}'
].join('\n');

var PLANET_VERT = [
  'attribute vec3 aPos;',
  'attribute vec2 aUV;',
  'uniform mat4 uModel;',
  'uniform mat4 uVP;',
  'varying vec2 vUV;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'void main() {',
  '  vec4 w = uModel * vec4(aPos, 1.0);',
  '  vWorld = w.xyz;',
  '  vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aPos;',
  '  vUV = aUV;',
  '  gl_Position = uVP * w;',
  '}'
].join('\n');

var PLANET_FRAG = [
  'precision mediump float;',
  'varying vec2 vUV;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'uniform sampler2D uTex;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uCamPos;',
  'void main() {',
  '  vec3 n = normalize(vN);',
  '  vec3 l = normalize(uSunPos - vWorld);',
  '  float ndl = dot(n, l);',
  '  float diff = smoothstep(-0.05, 0.55, ndl);',
  '  vec3 col = texture2D(uTex, vUV).rgb * (0.06 + 0.94 * diff);',
  // Warm scatter right along the day/night terminator.
  '  float t = ndl / 0.16;',
  '  col += vec3(0.6, 0.3, 0.1) * exp(-t * t) * 0.05;',
  // Thin cool rim on the sunlit limb.
  '  vec3 v = normalize(uCamPos - vWorld);',
  '  float fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 5.0);',
  '  col += vec3(0.5, 0.62, 0.9) * fres * 0.14 * smoothstep(-0.1, 0.5, ndl);',
  '  gl_FragColor = vec4(col, 1.0);',
  '}'
].join('\n');

var SUN_VERT = [
  'attribute vec3 aPos;',
  'uniform mat4 uModel;',
  'uniform mat4 uVP;',
  'varying vec3 vObj;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'void main() {',
  '  vec4 w = uModel * vec4(aPos, 1.0);',
  '  vWorld = w.xyz;',
  '  vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aPos;',
  '  vObj = aPos;',
  '  gl_Position = uVP * w;',
  '}'
].join('\n');

var SUN_FRAG = [
  '#ifdef GL_FRAGMENT_PRECISION_HIGH',
  'precision highp float;',
  '#else',
  'precision mediump float;',
  '#endif',
  'varying vec3 vObj;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'uniform float uTime;',
  'uniform vec3 uCamPos;',
  'float hash(vec3 p) {',
  '  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));',
  '  p *= 17.0;',
  '  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));',
  '}',
  'float noise(vec3 x) {',
  '  vec3 i = floor(x);',
  '  vec3 f = fract(x);',
  '  f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x),',
  '                 mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),',
  '             mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),',
  '                 mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);',
  '}',
  'float fbm(vec3 p) {',
  '  float v = 0.0;',
  '  float a = 0.5;',
  '  for (int i = 0; i < 4; i++) {',
  '    v += a * noise(p);',
  '    p = p * 2.03 + vec3(1.7, 9.2, 3.1);',
  '    a *= 0.5;',
  '  }',
  '  return v;',
  '}',
  'void main() {',
  '  vec3 n = normalize(vN);',
  '  vec3 p = normalize(vObj);',
  '  float t = uTime * 0.05;',
  // Domain-warped fbm gives the churning granulation.
  '  vec3 q = p * 4.0 + vec3(t, -t * 0.7, t * 0.3);',
  '  float w = fbm(q + fbm(q + vec3(t * 0.6)) * 0.9);',
  '  vec3 col = mix(vec3(0.95, 0.30, 0.04), vec3(1.0, 0.62, 0.12), smoothstep(0.2, 0.55, w));',
  '  col = mix(col, vec3(1.0, 0.95, 0.75), smoothstep(0.55, 0.8, w));',
  // Limb darkening with a hot orange edge.
  '  vec3 v = normalize(uCamPos - vWorld);',
  '  float mu = clamp(dot(n, v), 0.0, 1.0);',
  '  col *= 0.6 + 0.4 * mu;',
  '  col += vec3(1.0, 0.45, 0.12) * pow(1.0 - mu, 3.0) * 0.7;',
  '  gl_FragColor = vec4(col, 1.0);',
  '}'
].join('\n');

var RING_VERT = [
  'attribute vec3 aPos;',
  'attribute vec2 aUV;',
  'uniform mat4 uModel;',
  'uniform mat4 uVP;',
  'varying vec2 vUV;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'void main() {',
  '  vec4 w = uModel * vec4(aPos, 1.0);',
  '  vWorld = w.xyz;',
  '  vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * vec3(0.0, 1.0, 0.0);',
  '  vUV = aUV;',
  '  gl_Position = uVP * w;',
  '}'
].join('\n');

var RING_FRAG = [
  'precision mediump float;',
  'varying vec2 vUV;',
  'varying vec3 vN;',
  'varying vec3 vWorld;',
  'uniform sampler2D uRing;',
  'uniform vec3 uSunPos;',
  'uniform vec3 uPlanetPos;',
  'uniform float uPlanetRadius;',
  'void main() {',
  '  vec4 c = texture2D(uRing, vec2(vUV.x, 0.5));',
  '  if (c.a < 0.02) discard;',
  '  vec3 n = normalize(vN);',
  '  vec3 l = normalize(uSunPos - vWorld);',
  '  float lit = 0.6 + 0.8 * abs(dot(n, l));',
  // Ring particles behind the planet as seen from the sun fall in its shadow.
  '  vec3 toPlanet = uPlanetPos - vWorld;',
  '  float along = dot(toPlanet, l);',
  '  float perp = length(toPlanet - l * along);',
  '  float shadow = along > 0.0 ? smoothstep(uPlanetRadius * 0.95, uPlanetRadius * 1.2, perp) : 1.0;',
  '  gl_FragColor = vec4(c.rgb * lit * 1.5 * shadow, min(1.0, c.a * 1.3));',
  '}'
].join('\n');

var GLOW_VERT = [
  'attribute vec2 aQuad;',
  'uniform float uSunDepth;',
  'varying vec2 vP;',
  'void main() {',
  '  vP = aQuad;',
  '  gl_Position = vec4(aQuad, uSunDepth, 1.0);',
  '}'
].join('\n');

var GLOW_FRAG = [
  'precision mediump float;',
  'varying vec2 vP;',
  'uniform float uAspect;',
  'uniform vec2 uCenter;',
  'uniform float uRadius;',
  'void main() {',
  '  vec2 p = vec2(vP.x * uAspect, vP.y) - uCenter;',
  '  float d = length(p);',
  '  float r = uRadius;',
  '  float outD = max(d - r, 0.0);',
  '  float limb = exp(-abs(d - r) / (r * 0.05));',
  '  float bloomNear = exp(-outD / (r * 0.35));',
  '  float bloomWide = exp(-outD / (r * 1.1));',
  '  float outside = smoothstep(r * 0.97, r * 1.02, d);',
  '  float glow = limb * 0.9 + outside * (bloomNear * 0.4 + bloomWide * 0.15);',
  '  vec3 col = mix(vec3(1.0, 0.42, 0.08), vec3(1.0, 0.86, 0.55), exp(-outD / (r * 0.45)));',
  '  gl_FragColor = vec4(col * glow, glow);',
  '}'
].join('\n');

function locate(gl, program, attributes, uniforms) {
  var out = { a: {}, u: {} };
  attributes.forEach(function (name) {
    out.a[name] = gl.getAttribLocation(program, name);
  });
  uniforms.forEach(function (name) {
    out.u[name] = gl.getUniformLocation(program, name);
  });
  return out;
}

// Deterministic PRNG so the starfield is identical on every load.
function buildStars(count) {
  var data = new Float32Array(count * 6);
  var seed = 7;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  }
  for (var i = 0; i < count; i++) {
    var o = i * 6;
    var layer = i < count * 0.62 ? 0 : 1;
    data[o] = (rand() * 2 - 1) * STAR_SPREAD;
    data[o + 1] = (rand() * 2 - 1) * STAR_SPREAD;
    data[o + 2] = (rand() * 2 - 1) * STAR_SPREAD;
    data[o + 3] = layer ? 1.6 + rand() * 1.2 : 0.7 + rand() * 0.9; // size in px
    data[o + 4] = rand() * 6.283; // twinkle phase
    data[o + 5] = layer;
  }
  return data;
}

// Fit the scene's bounding sphere against the narrower half field of view.
function fitDistance(aspect) {
  var halfFov = Math.atan(Math.tan(FOV / 2) * Math.min(aspect, 1));
  return FIT_RADIUS / Math.sin(halfFov);
}

// The sun's path through interstellar space: a huge slow circle with a
// gentle vertical bob, so the lagging camera shows it as alive.
function sunPosition(t, out) {
  var a = (DRIFT_SPEED * t) / DRIFT_RADIUS;
  out[0] = DRIFT_RADIUS * Math.cos(a);
  out[1] = 0.8 * Math.sin(a * 3);
  out[2] = DRIFT_RADIUS * Math.sin(a);
  return out;
}

function init(root, savedState) {
  var canvas = root.querySelector('.solar-canvas');
  if (!canvas) return;

  var gl = null;
  try {
    gl = canvas.getContext('webgl', { alpha: true, antialias: true }) ||
      canvas.getContext('experimental-webgl');
  } catch (err) {
    gl = null;
  }
  if (!gl) {
    root.classList.add('is-fallback');
    return;
  }

  var starsProgram = createProgram(gl, STARS_VERT, STARS_FRAG);
  var orbitProgram = createProgram(gl, ORBIT_VERT, ORBIT_FRAG);
  var planetProgram = createProgram(gl, PLANET_VERT, PLANET_FRAG);
  var sunProgram = createProgram(gl, SUN_VERT, SUN_FRAG);
  var ringProgram = createProgram(gl, RING_VERT, RING_FRAG);
  var glowProgram = createProgram(gl, GLOW_VERT, GLOW_FRAG);
  if (!starsProgram || !orbitProgram || !planetProgram || !sunProgram || !ringProgram || !glowProgram) {
    root.classList.add('is-fallback');
    return;
  }

  var stars = locate(gl, starsProgram, ['aPos', 'aMeta', 'aLayer'],
    ['uVP', 'uTarget', 'uEye', 'uTime', 'uDpr', 'uSpread', 'uColor']);
  var orbit = locate(gl, orbitProgram, ['aPos'], ['uMVP', 'uColor']);
  var planet = locate(gl, planetProgram, ['aPos', 'aUV'],
    ['uModel', 'uVP', 'uTex', 'uSunPos', 'uCamPos']);
  var sun = locate(gl, sunProgram, ['aPos'], ['uModel', 'uVP', 'uTime', 'uCamPos']);
  var ring = locate(gl, ringProgram, ['aPos', 'aUV'],
    ['uModel', 'uVP', 'uRing', 'uSunPos', 'uPlanetPos', 'uPlanetRadius']);
  var glow = locate(gl, glowProgram, ['aQuad'], ['uAspect', 'uCenter', 'uRadius', 'uSunDepth']);

  var aniso = getAnisotropy(gl);
  var textureBase = root.dataset.textures || '';
  // A texture belongs to the context that created it.
  var planets = PLANETS.map(function (p) {
    var orbitMatrix = multiply(rotationY(p.node * DEG), rotationX(p.incl * DEG));
    var color = p.color.map(function (component) { return Math.round(component * 255); });
    return {
      ...p,
      texture: createTexture(gl, [...color, 255], gl.REPEAT),
      orbitModel: multiply(orbitMatrix, scaling(p.orbit, p.orbit, p.orbit)),
      tiltMatrix: rotationZ(p.tilt * DEG)
    };
  });
  var saturn = planets.find(function (p) { return p.ring; });

  var sphere = buildSphere(48, 96);
  var posBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, sphere.positions, gl.STATIC_DRAW);
  var uvBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, sphere.uvs, gl.STATIC_DRAW);
  var idxBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sphere.indices, gl.STATIC_DRAW);
  var indexCount = sphere.indices.length;

  var ringMesh = buildRing(saturn.ring.inner, saturn.ring.outer, 128);
  var ringPosBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ringPosBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, ringMesh.positions, gl.STATIC_DRAW);
  var ringUvBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ringUvBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, ringMesh.uvs, gl.STATIC_DRAW);
  var ringIdxBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ringIdxBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ringMesh.indices, gl.STATIC_DRAW);
  var ringIndexCount = ringMesh.indices.length;

  var circleBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, circleBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, buildCircle(1, ORBIT_SEGMENTS), gl.STATIC_DRAW);

  var quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  var starBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, starBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, buildStars(STAR_COUNT), gl.STATIC_DRAW);

  var ringTexture = createTexture(gl, [0, 0, 0, 0]);
  var ringReady = false;
  var texturesLoading = false;
  var listeners = new AbortController();
  var listenerOptions = { signal: listeners.signal };

  // Maps are fetched the first time the scene scrolls into view.
  function loadTextures() {
    if (texturesLoading || gl.isContextLost()) return;
    texturesLoading = true;
    planets.forEach(function (p) {
      loadImage(textureBase + p.name + '.webp', function (img) {
        if (listeners.signal.aborted || gl.isContextLost()) return;
        uploadTexture(gl, p.texture, img, aniso);
        requestFrame();
      });
    });
    loadImage(textureBase + 'saturn-ring.webp', function (img) {
      if (listeners.signal.aborted || gl.isContextLost()) return;
      uploadTexture(gl, ringTexture, img, aniso);
      ringReady = true;
      requestFrame();
    });
  }

  var initialYaw = parseFloat(root.dataset.yaw);
  if (!isFinite(initialYaw)) initialYaw = 0.6;
  var initialPitch = parseFloat(root.dataset.pitch);
  if (!isFinite(initialPitch)) initialPitch = 0.55;
  var initialZoom = parseFloat(root.dataset.scale);
  if (!isFinite(initialZoom)) initialZoom = 1;
  initialZoom = clamp(initialZoom, ZOOM_MIN, ZOOM_MAX);

  var state = savedState || {
    yaw: initialYaw,
    pitch: clamp(initialPitch, -PITCH_LIMIT, PITCH_LIMIT),
    zoom: initialZoom,
    velocity: 0,
    auto: root.dataset.autorotate !== 'false' && !REDUCED,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    pointers: new Map(),
    pinchDistance: 0,
    simTime: 0,
    target: sunPosition(0, [0, 0, 0])
  };

  var visible = false;
  var frameId = null;
  var lastFrame = null;
  var ready = false;
  var sunPos = sunPosition(state.simTime, [0, 0, 0]);

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var width = Math.round(canvas.clientWidth * dpr);
    var height = Math.round(canvas.clientHeight * dpr);
    if (!width || !height) return false;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return true;
  }

  function bindSphere(loc) {
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.enableVertexAttribArray(loc.aPos);
    gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);
    if (loc.aUV >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.enableVertexAttribArray(loc.aUV);
      gl.vertexAttribPointer(loc.aUV, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
  }

  // Planet position relative to the camera target (the smoothed sun position).
  function planetRel(p, sunRel) {
    // Prograde motion is counterclockwise when viewed from the north (+Y).
    var a = p.phase - (2 * Math.PI * state.simTime) / (p.period * EARTH_YEAR);
    var x = Math.cos(a);
    var z = Math.sin(a);
    var m = p.orbitModel;
    return [
      sunRel[0] + m[0] * x + m[8] * z,
      sunRel[1] + m[1] * x + m[9] * z,
      sunRel[2] + m[2] * x + m[10] * z
    ];
  }

  function planetModel(p, rel, spinAngle) {
    var model = multiply(translation(rel[0], rel[1], rel[2]), p.tiltMatrix);
    model = multiply(model, rotationY(spinAngle));
    return multiply(model, scaling(p.radius, p.radius, p.radius));
  }

  function draw() {
    if (!resize()) return;
    var width = canvas.width;
    var height = canvas.height;

    var aspect = width / height;
    var dist = fitDistance(aspect) / state.zoom;
    var cp = Math.cos(state.pitch);
    var eye = [
      dist * cp * Math.sin(state.yaw),
      dist * Math.sin(state.pitch),
      dist * cp * Math.cos(state.yaw)
    ];
    var view = lookAt(eye, [0, 0, 0], [0, 1, 0]);
    var vp = multiply(perspective(FOV, aspect, 0.1, dist + FIT_RADIUS + STAR_SPREAD), view);

    var sunRel = [
      sunPos[0] - state.target[0],
      sunPos[1] - state.target[1],
      sunPos[2] - state.target[2]
    ];

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.CULL_FACE);

    // Starfield: additive points, no depth.
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(starsProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, starBuffer);
    gl.enableVertexAttribArray(stars.a.aPos);
    gl.vertexAttribPointer(stars.a.aPos, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(stars.a.aMeta);
    gl.vertexAttribPointer(stars.a.aMeta, 2, gl.FLOAT, false, 24, 12);
    gl.enableVertexAttribArray(stars.a.aLayer);
    gl.vertexAttribPointer(stars.a.aLayer, 1, gl.FLOAT, false, 24, 20);
    gl.uniformMatrix4fv(stars.u.uVP, false, vp);
    gl.uniform3fv(stars.u.uTarget, state.target);
    gl.uniform3fv(stars.u.uEye, eye);
    gl.uniform1f(stars.u.uTime, state.simTime);
    gl.uniform1f(stars.u.uDpr, Math.min(window.devicePixelRatio || 1, MAX_DPR));
    gl.uniform1f(stars.u.uSpread, STAR_SPREAD);
    gl.uniform3f(stars.u.uColor, 0.85, 0.9, 1.0);
    gl.drawArrays(gl.POINTS, 0, STAR_COUNT);
    gl.disableVertexAttribArray(stars.a.aMeta);
    gl.disableVertexAttribArray(stars.a.aLayer);

    // Sun: opaque, drawn first so orbits and planets depth-sort against it.
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(sunProgram);
    bindSphere(sun.a);
    var sunModel = multiply(translation(sunRel[0], sunRel[1], sunRel[2]),
      rotationY(state.simTime * 0.03));
    sunModel = multiply(sunModel, scaling(SUN_RADIUS, SUN_RADIUS, SUN_RADIUS));
    gl.uniformMatrix4fv(sun.u.uModel, false, sunModel);
    gl.uniformMatrix4fv(sun.u.uVP, false, vp);
    gl.uniform1f(sun.u.uTime, state.simTime);
    gl.uniform3fv(sun.u.uCamPos, eye);
    gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);

    // Planets: one shared sphere, lit from the sun's current position.
    gl.useProgram(planetProgram);
    bindSphere(planet.a);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(planet.u.uTex, 0);
    gl.uniformMatrix4fv(planet.u.uVP, false, vp);
    gl.uniform3fv(planet.u.uCamPos, eye);
    gl.uniform3fv(planet.u.uSunPos, sunRel);
    planets.forEach(function (p) {
      var rel = planetRel(p, sunRel);
      var spinAngle = (2 * Math.PI * state.simTime) / (SPIN_PERIOD * p.spin);
      gl.bindTexture(gl.TEXTURE_2D, p.texture);
      gl.uniformMatrix4fv(planet.u.uModel, false, planetModel(p, rel, spinAngle));
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    });

    // Saturn's rings: alpha blended, depth tested against the planet.
    if (ringReady) {
      var saturnRel = planetRel(saturn, sunRel);
      var ringModel = planetModel(saturn, saturnRel, 0);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(ringProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER, ringPosBuffer);
      gl.enableVertexAttribArray(ring.a.aPos);
      gl.vertexAttribPointer(ring.a.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ringUvBuffer);
      gl.enableVertexAttribArray(ring.a.aUV);
      gl.vertexAttribPointer(ring.a.aUV, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ringIdxBuffer);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ringTexture);
      gl.uniform1i(ring.u.uRing, 1);
      gl.uniformMatrix4fv(ring.u.uModel, false, ringModel);
      gl.uniformMatrix4fv(ring.u.uVP, false, vp);
      gl.uniform3fv(ring.u.uSunPos, sunRel);
      gl.uniform3fv(ring.u.uPlanetPos, saturnRel);
      gl.uniform1f(ring.u.uPlanetRadius, saturn.radius);
      gl.drawElements(gl.TRIANGLES, ringIndexCount, gl.UNSIGNED_SHORT, 0);
    }

    // Orbit lines: drawn late so they show in front of planets but stay
    // hidden behind the sun and the planets they pass.
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(orbitProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, circleBuffer);
    gl.enableVertexAttribArray(orbit.a.aPos);
    gl.vertexAttribPointer(orbit.a.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4f(orbit.u.uColor, 0.62, 0.72, 0.95, 0.22);
    var orbitVP = multiply(vp, translation(sunRel[0], sunRel[1], sunRel[2]));
    planets.forEach(function (p) {
      gl.uniformMatrix4fv(orbit.u.uMVP, false, multiply(orbitVP, p.orbitModel));
      gl.drawArrays(gl.LINE_LOOP, 0, ORBIT_SEGMENTS);
    });
    // Draw the corona at the sun's depth so foreground planets occlude it.
    var sunScreen = project(vp, sunRel, width, height);
    if (sunScreen.w > 0) {
      var distToSun = Math.hypot(eye[0] - sunRel[0], eye[1] - sunRel[1], eye[2] - sunRel[2]);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(glowProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
      gl.enableVertexAttribArray(glow.a.aQuad);
      gl.vertexAttribPointer(glow.a.aQuad, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(glow.u.uSunDepth, sunScreen.z);
      gl.uniform1f(glow.u.uAspect, aspect);
      gl.uniform2f(glow.u.uCenter,
        (sunScreen.x / width * 2 - 1) * aspect, 1 - sunScreen.y / height * 2);
      gl.uniform1f(glow.u.uRadius,
        Math.tan(Math.asin(Math.min(1, SUN_RADIUS / distToSun))) / Math.tan(FOV / 2));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    if (!ready) {
      ready = true;
      root.tabIndex = 0;
      root.classList.remove('is-fallback');
      root.classList.add('is-ready');
    }
  }

  function frame(now) {
    frameId = null;
    if (!visible || document.hidden || gl.isContextLost()) {
      lastFrame = null;
      return;
    }

    var dt = lastFrame === null ? 0 : clamp((now - lastFrame) / 1000, 0, 0.05);
    lastFrame = now;
    var animating = false;

    if (state.pointers.size === 0) {
      if (Math.abs(state.velocity) > 0.0005) {
        state.yaw += state.velocity * dt;
        state.velocity *= Math.exp(-4 * dt);
        animating = true;
      } else {
        state.velocity = 0;
      }
      if (state.auto) {
        state.simTime += dt;
        sunPosition(state.simTime, sunPos);
        // The camera follows with a short lag while simulation time advances.
        var k = 1 - Math.exp(-4 * dt);
        for (var i = 0; i < 3; i++) {
          state.target[i] += (sunPos[i] - state.target[i]) * k;
        }
        animating = true;
      }
    }

    draw();
    if (animating) requestFrame();
    else lastFrame = null;
  }

  function requestFrame() {
    if (frameId !== null || !visible || document.hidden || gl.isContextLost()) return;
    frameId = requestAnimationFrame(frame);
  }

  function stopFrames() {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    lastFrame = null;
  }

  function resetView() {
    state.yaw = initialYaw;
    state.pitch = clamp(initialPitch, -PITCH_LIMIT, PITCH_LIMIT);
    state.zoom = initialZoom;
    state.velocity = 0;
    requestFrame();
  }

  function updateToggleButton() {
    root.classList.toggle('is-paused', !state.auto);
    var button = root.querySelector('[data-solar-action="toggle"]');
    if (!button) return;
    var label = state.auto ? '暂停动画' : '开始动画';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }

  function zoomBy(factor) {
    var zoom = clamp(state.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    if (zoom === state.zoom) return false;
    state.zoom = zoom;
    requestFrame();
    return true;
  }

  function pointerDistance() {
    var [first, second] = state.pointers.values();
    return Math.hypot(first.x - second.x, first.y - second.y);
  }

  function anchorDrag(point) {
    state.lastX = point.x;
    state.lastY = point.y;
    state.lastTime = performance.now();
    state.velocity = 0;
  }

  canvas.addEventListener('pointerdown', function (event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (state.pointers.size === 2) return;
    canvas.setPointerCapture(event.pointerId);
    var point = { x: event.clientX, y: event.clientY };
    state.pointers.set(event.pointerId, point);
    if (state.pointers.size === 1) {
      anchorDrag(point);
      root.focus({ preventScroll: true });
    } else {
      state.pinchDistance = pointerDistance();
    }
  }, listenerOptions);

  canvas.addEventListener('pointermove', function (event) {
    var point = state.pointers.get(event.pointerId);
    if (!point) return;
    point.x = event.clientX;
    point.y = event.clientY;

    if (state.pointers.size === 2) {
      var distance = pointerDistance();
      if (state.pinchDistance > 0 && distance > 0) {
        state.zoom = clamp(state.zoom * (distance / state.pinchDistance),
          ZOOM_MIN, ZOOM_MAX);
      }
      state.pinchDistance = distance;
      requestFrame();
      return;
    }

    var now = performance.now();
    var dt = Math.max((now - state.lastTime) / 1000, 0.008);
    var dx = event.clientX - state.lastX;
    var dy = event.clientY - state.lastY;
    var deltaYaw = dx * 0.0045;
    state.yaw += deltaYaw;
    state.pitch = clamp(state.pitch + dy * 0.0035, -PITCH_LIMIT, PITCH_LIMIT);
    state.velocity = REDUCED ? 0 : deltaYaw / dt;
    state.lastX = event.clientX;
    state.lastY = event.clientY;
    state.lastTime = now;
    requestFrame();
  }, listenerOptions);

  function endPointer(event) {
    if (!state.pointers.delete(event.pointerId)) return;
    if (state.pointers.size === 1) {
      state.pinchDistance = 0;
      anchorDrag(state.pointers.values().next().value);
      return;
    }
    if (event.type !== 'pointerup' || performance.now() - state.lastTime > 120) {
      state.velocity = 0;
    }
    requestFrame();
  }

  canvas.addEventListener('pointerup', endPointer, listenerOptions);
  canvas.addEventListener('pointercancel', endPointer, listenerOptions);
  canvas.addEventListener('lostpointercapture', endPointer, listenerOptions);

  canvas.addEventListener('wheel', function (event) {
    var delta = event.deltaMode === 1 ? event.deltaY * 20 : event.deltaY;
    if (zoomBy(Math.exp(-delta * 0.0012))) event.preventDefault();
  }, { passive: false, signal: listeners.signal });

  root.addEventListener('keydown', function (event) {
    if (!ready || event.target !== root) return;
    var handled = true;
    switch (event.key) {
      case 'ArrowLeft':
        state.yaw -= 0.12;
        break;
      case 'ArrowRight':
        state.yaw += 0.12;
        break;
      case 'ArrowUp':
        state.pitch = clamp(state.pitch + 0.08, -PITCH_LIMIT, PITCH_LIMIT);
        break;
      case 'ArrowDown':
        state.pitch = clamp(state.pitch - 0.08, -PITCH_LIMIT, PITCH_LIMIT);
        break;
      case '+':
      case '=':
        zoomBy(1.2);
        break;
      case '-':
      case '_':
        zoomBy(1 / 1.2);
        break;
      case ' ':
        state.auto = !state.auto;
        updateToggleButton();
        break;
      case 'Home':
        resetView();
        break;
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      requestFrame();
    }
  }, listenerOptions);

  root.querySelectorAll('[data-solar-action]').forEach(function (button) {
    button.addEventListener('click', function () {
      var action = button.dataset.solarAction;
      if (action === 'toggle') {
        state.auto = !state.auto;
        updateToggleButton();
      } else if (action === 'zoom-in') {
        zoomBy(1.25);
      } else if (action === 'zoom-out') {
        zoomBy(1 / 1.25);
      } else if (action === 'reset') {
        resetView();
      }
      requestFrame();
    }, listenerOptions);
  });

  updateToggleButton();

  function setVisible(value) {
    if (visible === value) return;
    visible = value;
    if (visible) {
      loadTextures();
      requestFrame();
    } else {
      stopFrames();
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopFrames();
    else requestFrame();
  }, listenerOptions);

  var resizeObserver;
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(requestFrame);
    resizeObserver.observe(canvas);
  } else {
    window.addEventListener('resize', requestFrame, listenerOptions);
  }

  canvas.addEventListener('webglcontextlost', function () {
    stopFrames();
    ready = false;
    root.removeAttribute('tabindex');
    root.classList.remove('is-ready');
    root.classList.add('is-fallback');
  }, listenerOptions);

  function release() {
    setVisible(false);
    listeners.abort();
    if (resizeObserver) resizeObserver.disconnect();
    root.removeAttribute('tabindex');
    root.classList.remove('is-ready');
    state.pointers.clear();
    state.pinchDistance = 0;
    state.velocity = 0;
    // A deliberately lost context belongs to this canvas. Revisit on a fresh canvas.
    var ext = gl.getExtension('WEBGL_lose_context');
    if (ext && !gl.isContextLost()) ext.loseContext();
    canvas.replaceWith(canvas.cloneNode(false));
    return state;
  }

  return { setVisible: setVisible, release: release };
}

function boot() {
  var roots = document.querySelectorAll('.solar-hero');
  var scenes = new Map();
  var savedStates = new WeakMap();
  var idleRoot = null;

  function update(root, visible) {
    var scene = scenes.get(root);
    if (!scene) {
      if (!visible || root.classList.contains('is-fallback')) return;
      scene = init(root, savedStates.get(root));
      if (!scene) return;
      scenes.set(root, scene);
      savedStates.delete(root);
    }
    scene.setVisible(visible);
    if (visible) {
      if (idleRoot === root) idleRoot = null;
    } else if (idleRoot !== root) {
      // Keep one offscreen scene warm for scrolling back across an edge.
      if (idleRoot) {
        savedStates.set(idleRoot, scenes.get(idleRoot).release());
        scenes.delete(idleRoot);
      }
      idleRoot = root;
    }
  }

  if ('IntersectionObserver' in window) {
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) { update(entry.target, entry.isIntersecting); });
    });
    roots.forEach(function (root) { observer.observe(root); });
  } else {
    function checkBounds() {
      roots.forEach(function (root) {
        var box = root.getBoundingClientRect();
        update(root, box.width > 0 && box.height > 0 && box.bottom > 0 &&
          box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth);
      });
    }
    document.addEventListener('scroll', checkBounds, { capture: true, passive: true });
    window.addEventListener('resize', checkBounds);
    checkBounds();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
