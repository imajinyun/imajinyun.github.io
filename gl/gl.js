/*
 * gl.js — tiny dependency-free WebGL 1 helpers shared by the Hugo shortcodes
 * (`earth`, `solar`). Matrices are column-major Float32Array(16).
 */

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function isPowerOfTwo(value) {
  return (value & (value - 1)) === 0;
}

function compileShader(gl, type, source) {
  var shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error('Shader compile failed:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vertexSource, fragmentSource) {
  var vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  var fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vs || !fs) return null;
  var program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error('Program link failed:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

// Unit sphere with equirectangular UVs; u is flipped so east points right
// when the globe is viewed from +z.
function buildSphere(latSegments, lonSegments) {
  var positions = [];
  var uvs = [];
  var indices = [];
  var i;
  var j;

  for (i = 0; i <= latSegments; i++) {
    var phi = (i / latSegments) * Math.PI;
    var y = Math.cos(phi);
    var r = Math.sin(phi);
    for (j = 0; j <= lonSegments; j++) {
      var theta = (j / lonSegments) * Math.PI * 2;
      positions.push(r * Math.cos(theta), y, r * Math.sin(theta));
      uvs.push(1 - j / lonSegments, i / latSegments);
    }
  }

  for (i = 0; i < latSegments; i++) {
    for (j = 0; j < lonSegments; j++) {
      var a = i * (lonSegments + 1) + j;
      var b = a + lonSegments + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices)
  };
}

// Flat annulus in the XZ plane; u runs from the inner edge (0) to the outer edge (1).
function buildRing(inner, outer, segments) {
  var positions = [];
  var uvs = [];
  var indices = [];
  var i;

  for (i = 0; i <= segments; i++) {
    var angle = (i / segments) * Math.PI * 2;
    var c = Math.cos(angle);
    var s = Math.sin(angle);
    positions.push(inner * c, 0, inner * s, outer * c, 0, outer * s);
    uvs.push(0, 0.5, 1, 0.5);
  }

  for (i = 0; i < segments; i++) {
    var a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }

  return {
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices)
  };
}

// Closed loop in the XZ plane, for gl.LINE_LOOP.
function buildCircle(radius, segments) {
  var positions = new Float32Array(segments * 3);
  for (var i = 0; i < segments; i++) {
    var angle = (i / segments) * Math.PI * 2;
    positions[i * 3] = radius * Math.cos(angle);
    positions[i * 3 + 2] = radius * Math.sin(angle);
  }
  return positions;
}

function identity() {
  var m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

function multiply(a, b) {
  var out = new Float32Array(16);
  var c;
  var r;
  for (c = 0; c < 4; c++) {
    for (r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function perspective(fovy, aspect, near, far) {
  var f = 1 / Math.tan(fovy / 2);
  var nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}

function translation(x, y, z) {
  var m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

function scaling(x, y, z) {
  var m = identity();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
}

function rotationX(angle) {
  var c = Math.cos(angle);
  var s = Math.sin(angle);
  var m = identity();
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

function rotationY(angle) {
  var c = Math.cos(angle);
  var s = Math.sin(angle);
  var m = identity();
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

function rotationZ(angle) {
  var c = Math.cos(angle);
  var s = Math.sin(angle);
  var m = identity();
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

function lookAt(eye, target, up) {
  var zx = eye[0] - target[0];
  var zy = eye[1] - target[1];
  var zz = eye[2] - target[2];
  var zl = Math.hypot(zx, zy, zz);
  zx /= zl;
  zy /= zl;
  zz /= zl;
  var xx = up[1] * zz - up[2] * zy;
  var xy = up[2] * zx - up[0] * zz;
  var xz = up[0] * zy - up[1] * zx;
  var xl = Math.hypot(xx, xy, xz);
  xx /= xl;
  xy /= xl;
  xz /= xl;
  var yx = zy * xz - zz * xy;
  var yy = zz * xx - zx * xz;
  var yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1
  ]);
}

// Clip-space → device pixels (origin top-left). `w` is returned so callers
// can reject points behind the camera.
function project(m, v, width, height) {
  var x = v[0];
  var y = v[1];
  var z = v[2];
  var cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  var cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  var cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  return {
    x: (cx / cw * 0.5 + 0.5) * width,
    y: (0.5 - cy / cw * 0.5) * height,
    z: cz / cw,
    w: cw
  };
}

function getAnisotropy(gl) {
  var ext = gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  return {
    ext: ext,
    max: ext ? gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1
  };
}

function createTexture(gl, rgba, wrapS) {
  var texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array(rgba));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS || gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return texture;
}

function uploadTexture(gl, texture, image, aniso) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  var pot = isPowerOfTwo(image.width) && isPowerOfTwo(image.height);
  if (pot) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER,
    pot ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (aniso.ext) {
    gl.texParameterf(gl.TEXTURE_2D, aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(aniso.max, 16));
  }
}

function loadImage(url, onLoad, onError) {
  if (!url) {
    if (onError) onError();
    return;
  }
  var img = new Image();
  img.decoding = 'async';
  img.onload = function () { onLoad(img); };
  img.onerror = function () { if (onError) onError(); };
  img.src = url;
}

export {
  clamp,
  isPowerOfTwo,
  compileShader,
  createProgram,
  buildSphere,
  buildRing,
  buildCircle,
  identity,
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
};
