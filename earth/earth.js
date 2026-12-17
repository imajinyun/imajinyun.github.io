/*
 * earth.js — minimal WebGL globe for the Hugo shortcode `earth`.
 *
 * Drag or arrow keys rotate, wheel / buttons zoom, Space toggles
 * auto-rotation, Home resets the view. No external dependencies.
 */
(function () {
  'use strict';

  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var MAX_DPR = 2;
  var FOV = (42 * Math.PI) / 180;
  var BASE_DIST = 3.6;
  var ZOOM_MIN = 0.7;
  var ZOOM_MAX = 2.4;
  var SPIN_SPEED = 0.14;

  var VERT = [
    'attribute vec3 aPos;',
    'attribute vec2 aUV;',
    'uniform mat4 uMVP;',
    'uniform mat3 uRot;',
    'varying vec2 vUV;',
    'varying vec3 vN;',
    'varying vec3 vWorld;',
    'void main() {',
    '  vec3 p = uRot * aPos;',
    '  vN = p;',
    '  vWorld = p;',
    '  vUV = aUV;',
    '  gl_Position = uMVP * vec4(p, 1.0);',
    '}'
  ].join('\n');

  var FRAG = [
    'precision mediump float;',
    'varying vec2 vUV;',
    'varying vec3 vN;',
    'varying vec3 vWorld;',
    'uniform sampler2D uTex;',
    'uniform vec3 uCam;',
    'uniform vec3 uLightDir;',
    'void main() {',
    '  vec3 n = normalize(vN);',
    '  float ndl = dot(n, uLightDir);',
    '  float diff = smoothstep(-0.26, 0.42, ndl);',
    '  vec3 tex = texture2D(uTex, vUV).rgb;',
    // Contrast/saturation lift keeps land detail crisp in daylight.
    '  vec3 col = (tex - 0.5) * 1.08 + 0.5;',
    // Deep, near-black night side with a faint cold ambient.
    '  col *= 0.05 + 1.05 * diff;',
    '  col += vec3(0.010, 0.018, 0.042) * (1.0 - diff);',
    // Subtle warm scatter right at the day/night terminator.
    '  float t = (ndl - 0.02) / 0.22;',
    '  float term = exp(-t * t);',
    '  col += vec3(0.55, 0.27, 0.10) * term * 0.06;',
    '  vec3 viewDir = normalize(uCam - vWorld);',
    '  float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 6.0);',
    '  float lit = smoothstep(-0.25, 0.55, ndl);',
    // Thin golden atmospheric edge on the sunlit limb; cool on the dark side.
    '  vec3 rimCol = mix(vec3(0.10, 0.26, 0.55), vec3(1.0, 0.60, 0.28), lit);',
    '  col += rimCol * fres * (0.10 + 0.40 * lit);',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var CLOUD_VERT = [
    'attribute vec3 aPos;',
    'attribute vec2 aUV;',
    'uniform mat4 uMVP;',
    'uniform mat3 uRot;',
    'uniform float uScale;',
    'varying vec2 vUV;',
    'varying vec3 vN;',
    'varying vec3 vWorld;',
    'void main() {',
    '  vec3 p = uRot * (aPos * uScale);',
    '  vN = p;',
    '  vWorld = p;',
    '  vUV = aUV;',
    '  gl_Position = uMVP * vec4(p, 1.0);',
    '}'
  ].join('\n');

  var CLOUD_FRAG = [
    'precision mediump float;',
    'varying vec2 vUV;',
    'varying vec3 vN;',
    'varying vec3 vWorld;',
    'uniform sampler2D uCloud;',
    'uniform vec3 uCam;',
    'uniform vec3 uLightDir;',
    'uniform float uOpacity;',
    'void main() {',
    '  vec4 c = texture2D(uCloud, vUV);',
    '  float alpha = c.a * uOpacity;',
    '  if (alpha < 0.012) discard;',
    '  vec3 n = normalize(vN);',
    '  float ndl = dot(n, uLightDir);',
    '  float diff = smoothstep(-0.24, 0.5, ndl);',
    '  vec3 col = mix(vec3(0.018, 0.035, 0.085), vec3(0.99, 0.98, 0.96), 0.05 + 1.02 * diff);',
    '  vec3 viewDir = normalize(uCam - vWorld);',
    '  float limb = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);',
    '  col += vec3(0.95, 0.50, 0.20) * limb * smoothstep(-0.15, 0.5, ndl) * 0.18;',
    '  gl_FragColor = vec4(col, alpha);',
    '}'
  ].join('\n');

  var HALO_VERT = [
    'attribute vec2 aQuad;',
    'varying vec2 vP;',
    'void main() {',
    '  vP = aQuad;',
    '  gl_Position = vec4(aQuad, 0.0, 1.0);',
    '}'
  ].join('\n');

  var HALO_FRAG = [
    'precision mediump float;',
    'varying vec2 vP;',
    'uniform float uAspect;',
    'uniform float uRadius;',
    'uniform vec2 uLightScreen;',
    'uniform vec3 uColorWarm;',
    'uniform vec3 uColorCool;',
    'void main() {',
    '  vec2 p = vec2(vP.x * uAspect, vP.y);',
    '  float d = length(p);',
    '  float r = uRadius;',
    '  vec2 dir = normalize(p + vec2(1e-5));',
    '  float sun = clamp(dot(dir, uLightScreen) * 0.5 + 0.5, 0.0, 1.0);',
    '  sun = pow(sun, 1.35);',
    // Soft bright limb line.
    '  float limb = exp(-abs(d - r) / (r * 0.045));',
    // Broad warm blooms outside the silhouette.
    '  float outD = max(d - r, 0.0);',
    '  float bloomNear = exp(-outD / (r * 0.30));',
    '  float bloomWide = exp(-outD / (r * 0.95));',
    '  float outside = smoothstep(r * 0.985, r * 1.01, d);',
    '  float glow = limb * 0.85 + outside * (bloomNear * 0.60 + bloomWide * 0.42);',
    // Sun-side is warm gold; the far limb keeps a faint cool blue.
    '  vec3 col = mix(uColorCool, uColorWarm, sun);',
    '  float strength = glow * mix(0.20, 1.0, sun) * 0.9;',
    '  gl_FragColor = vec4(col * strength, strength);',
    '}'
  ].join('\n');

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function compileShader(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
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
      gl.deleteProgram(program);
      return null;
    }
    return program;
  }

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
        // Flip u so that east points right when the globe is viewed from +z.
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

  function perspective(aspect) {
    var f = 1 / Math.tan(FOV / 2);
    var near = 0.1;
    var far = 50;
    var nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ]);
  }

  // R = Rx(pitch) * Ry(yaw), column-major mat3.
  function rotation(yaw, pitch) {
    var cy = Math.cos(yaw);
    var sy = Math.sin(yaw);
    var cp = Math.cos(pitch);
    var sp = Math.sin(pitch);
    return new Float32Array([
      cy, sp * sy, -cp * sy,
      0, cp, sp,
      sy, -sp * cy, cp * cy
    ]);
  }

  function multiply4(a, b) {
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

  function toMat4(rot) {
    var m = new Float32Array(16);
    m[0] = rot[0]; m[1] = rot[1]; m[2] = rot[2];
    m[4] = rot[3]; m[5] = rot[4]; m[6] = rot[5];
    m[8] = rot[6]; m[9] = rot[7]; m[10] = rot[8];
    m[15] = 1;
    return m;
  }

  function isPowerOfTwo(value) {
    return (value & (value - 1)) === 0;
  }

  function init(root) {
    var canvas = root.querySelector('.earth-canvas');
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

    var program = createProgram(gl, VERT, FRAG);
    var cloudProgram = createProgram(gl, CLOUD_VERT, CLOUD_FRAG);
    var haloProgram = createProgram(gl, HALO_VERT, HALO_FRAG);
    if (!program || !cloudProgram || !haloProgram) {
      root.classList.add('is-fallback');
      return;
    }

    var aPos = gl.getAttribLocation(program, 'aPos');
    var aUV = gl.getAttribLocation(program, 'aUV');
    var uMVP = gl.getUniformLocation(program, 'uMVP');
    var uRot = gl.getUniformLocation(program, 'uRot');
    var uCam = gl.getUniformLocation(program, 'uCam');
    var uTex = gl.getUniformLocation(program, 'uTex');
    var uLightDir = gl.getUniformLocation(program, 'uLightDir');

    var cPos = gl.getAttribLocation(cloudProgram, 'aPos');
    var cUV = gl.getAttribLocation(cloudProgram, 'aUV');
    var cMVP = gl.getUniformLocation(cloudProgram, 'uMVP');
    var cRot = gl.getUniformLocation(cloudProgram, 'uRot');
    var cScale = gl.getUniformLocation(cloudProgram, 'uScale');
    var cCam = gl.getUniformLocation(cloudProgram, 'uCam');
    var cLight = gl.getUniformLocation(cloudProgram, 'uLightDir');
    var cTex = gl.getUniformLocation(cloudProgram, 'uCloud');
    var cOpacity = gl.getUniformLocation(cloudProgram, 'uOpacity');

    var aQuad = gl.getAttribLocation(haloProgram, 'aQuad');
    var uHaloAspect = gl.getUniformLocation(haloProgram, 'uAspect');
    var uHaloRadius = gl.getUniformLocation(haloProgram, 'uRadius');
    var uHaloLight = gl.getUniformLocation(haloProgram, 'uLightScreen');
    var uHaloWarm = gl.getUniformLocation(haloProgram, 'uColorWarm');
    var uHaloCool = gl.getUniformLocation(haloProgram, 'uColorCool');

    // Sun fixed in world space, upper-left of the camera; the rotating
    // earth carries surface features through the day/night terminator.
    var LIGHT_DIR = [-0.8, 0.3, 0.45];
    var lightScreenLength = Math.hypot(LIGHT_DIR[0], LIGHT_DIR[1]);
    var LIGHT_SCREEN = [LIGHT_DIR[0] / lightScreenLength, LIGHT_DIR[1] / lightScreenLength];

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

    var quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    var texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([8, 14, 28, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);

    var cloudTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, cloudTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);

    var textureReady = false;
    var cloudReady = false;

    var anisoExt = gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    var maxAniso = anisoExt
      ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)
      : 1;

    function uploadTo(target, image, onDone) {
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      var pot = isPowerOfTwo(image.width) && isPowerOfTwo(image.height);
      if (pot) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER,
        pot ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (anisoExt) {
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(maxAniso, 16));
      }
      if (onDone) onDone();
      requestFrame();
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

    // Pick the tier by the device pixels the globe actually occupies:
    // high-DPR wide viewports get the 4K map, phones get the 2K map.
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    var saveData = conn && conn.saveData;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cssWidth = root.clientWidth || 800;
    // Retina desktop/tablet viewports resolve the globe to ~1100+ device
    // px, where the 4K map pays off; phones stay on the lighter 2K map.
    var wantHD = !saveData && dpr >= 1.5 && cssWidth >= 560;

    var sdUrl = root.dataset.textureSd || root.dataset.texture || '';
    var hdUrl = root.dataset.textureHd || '';
    var cloudUrl = root.dataset.cloud || '';

    function onEarthUploaded() {
      textureReady = true;
      root.classList.add('is-ready');
    }

    // Paint the SD map immediately, then swap in HD when it is ready.
    loadImage(sdUrl, function (img) {
      uploadTo(texture, img, onEarthUploaded);
    }, function () {
      if (hdUrl && hdUrl !== sdUrl) {
        loadImage(hdUrl, function (img) {
          uploadTo(texture, img, function () {
            textureReady = true;
            root.classList.add('is-ready');
          });
        }, function () { root.classList.add('is-fallback'); });
      } else {
        root.classList.add('is-fallback');
      }
    });
    if (wantHD && hdUrl && hdUrl !== sdUrl) {
      loadImage(hdUrl, function (img) {
        uploadTo(texture, img, function () {
          textureReady = true;
          root.classList.add('is-ready');
        });
      });
    }

    // Cloud shell loads independently and never blocks the earth.
    loadImage(cloudUrl, function (img) {
      uploadTo(cloudTexture, img, function () { cloudReady = true; });
    });

    var initialYaw = parseFloat(root.dataset.yaw);
    if (!isFinite(initialYaw)) initialYaw = -0.26;
    var initialZoom = parseFloat(root.dataset.scale);
    if (!isFinite(initialZoom)) initialZoom = 1;
    initialZoom = clamp(initialZoom, ZOOM_MIN, ZOOM_MAX);

    var state = {
      yaw: initialYaw,
      cloudYaw: 0,
      pitch: 0.12,
      zoom: initialZoom,
      velocity: 0,
      auto: root.dataset.autorotate !== 'false' && !REDUCED,
      dragging: false,
      lastX: 0,
      lastY: 0,
      lastTime: 0,
      pointers: new Map(),
      pinchDistance: 0
    };

    var visible = true;
    var running = false;
    var lastFrame = 0;

    if (!state.auto) root.classList.add('is-paused');

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      var width = Math.round(canvas.clientWidth * dpr);
      var height = Math.round(canvas.clientHeight * dpr);
      if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
      }
    }

    function draw() {
      if (!textureReady) return;
      resize();
      var width = canvas.width;
      var height = canvas.height;
      if (!width || !height) return;

      var camZ = BASE_DIST / state.zoom;
      var projection = perspective(width / height);
      var rot = rotation(state.yaw, state.pitch);
      var model = toMat4(rot);
      model[14] = -camZ; // move the sphere in front of the camera
      var mvp = multiply4(projection, model);

      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(program);

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.enableVertexAttribArray(aUV);
      gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);

      gl.uniformMatrix4fv(uMVP, false, mvp);
      gl.uniformMatrix3fv(uRot, false, rot);
      gl.uniform3f(uCam, 0, 0, camZ);
      gl.uniform3f(uLightDir, LIGHT_DIR[0], LIGHT_DIR[1], LIGHT_DIR[2]);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uTex, 0);

      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);

      // Cloud shell: a slightly larger sphere with its own drift.
      if (cloudReady) {
        var cloudRot = rotation(state.yaw + state.cloudYaw, state.pitch);
        var cloudModel = toMat4(cloudRot);
        cloudModel[14] = -camZ;
        var cloudMvp = multiply4(projection, cloudModel);

        gl.useProgram(cloudProgram);
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
        gl.enableVertexAttribArray(cPos);
        gl.vertexAttribPointer(cPos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
        gl.enableVertexAttribArray(cUV);
        gl.vertexAttribPointer(cUV, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);

        gl.uniformMatrix4fv(cMVP, false, cloudMvp);
        gl.uniformMatrix3fv(cRot, false, cloudRot);
        gl.uniform1f(cScale, 1.014);
        gl.uniform3f(cCam, 0, 0, camZ);
        gl.uniform3f(cLight, LIGHT_DIR[0], LIGHT_DIR[1], LIGHT_DIR[2]);
        gl.uniform1f(cOpacity, 0.92);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, cloudTexture);
        gl.uniform1i(cTex, 1);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      // Atmospheric halo around the silhouette (screen-space additive pass).
      var projectedRadius = Math.tan(Math.asin(1 / camZ)) / Math.tan(FOV / 2);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(haloProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
      gl.enableVertexAttribArray(aQuad);
      gl.vertexAttribPointer(aQuad, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(uHaloAspect, width / height);
      gl.uniform1f(uHaloRadius, projectedRadius);
      gl.uniform2f(uHaloLight, LIGHT_SCREEN[0], LIGHT_SCREEN[1]);
      gl.uniform3f(uHaloWarm, 1.0, 0.58, 0.26);
      gl.uniform3f(uHaloCool, 0.22, 0.42, 0.85);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }

    function frame(now) {
      running = false;
      var dt = clamp((now - lastFrame) / 1000, 0, 0.05);
      lastFrame = now;
      var animating = state.dragging;

      if (!state.dragging) {
        if (Math.abs(state.velocity) > 0.0005) {
          state.yaw += state.velocity * dt;
          state.velocity *= Math.exp(-4 * dt);
          animating = true;
        } else {
          state.velocity = 0;
        }
        if (state.auto) {
          state.yaw += SPIN_SPEED * dt;
          state.cloudYaw += 0.018 * dt; // clouds drift a touch faster
          animating = true;
        }
      }

      draw();
      if (animating) requestFrame();
    }

    function requestFrame() {
      if (running || !visible || document.hidden) return;
      running = true;
      lastFrame = performance.now();
      requestAnimationFrame(frame);
    }

    function resetView() {
      state.yaw = initialYaw;
      state.pitch = 0.12;
      state.zoom = initialZoom;
      state.velocity = 0;
      requestFrame();
    }

    function updateToggleButton() {
      root.classList.toggle('is-paused', !state.auto);
      var button = root.querySelector('[data-earth-action="toggle"]');
      if (!button) return;
      var label = state.auto ? '暂停自动旋转' : '开始自动旋转';
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
    }

    function zoomBy(factor) {
      state.zoom = clamp(state.zoom * factor, ZOOM_MIN, ZOOM_MAX);
      requestFrame();
    }

    function pointerDistance() {
      var points = Array.from(state.pointers.values());
      var dx = points[0].x - points[1].x;
      var dy = points[0].y - points[1].y;
      return Math.hypot(dx, dy);
    }

    canvas.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (state.pointers.size === 1) {
        state.dragging = true;
        state.lastX = event.clientX;
        state.lastY = event.clientY;
        state.lastTime = performance.now();
        state.velocity = 0;
        root.focus({ preventScroll: true });
      } else if (state.pointers.size === 2) {
        state.dragging = false;
        state.pinchDistance = pointerDistance();
      }
    });

    canvas.addEventListener('pointermove', function (event) {
      if (!state.pointers.has(event.pointerId)) return;
      state.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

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

      if (!state.dragging) return;
      var now = performance.now();
      var dt = Math.max((now - state.lastTime) / 1000, 0.008);
      var dx = event.clientX - state.lastX;
      var dy = event.clientY - state.lastY;
      var deltaYaw = dx * 0.0045;
      state.yaw += deltaYaw;
      state.pitch = clamp(state.pitch + dy * 0.0035, -1.05, 1.05);
      state.velocity = deltaYaw / dt;
      state.lastX = event.clientX;
      state.lastY = event.clientY;
      state.lastTime = now;
      requestFrame();
    });

    function endPointer(event) {
      if (!state.pointers.has(event.pointerId)) return;
      state.pointers.delete(event.pointerId);
      if (state.pointers.size < 2) state.pinchDistance = 0;
      if (state.pointers.size === 0) {
        state.dragging = false;
        if (performance.now() - state.lastTime > 120) state.velocity = 0;
        requestFrame();
      }
    }

    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('lostpointercapture', endPointer);

    canvas.addEventListener('wheel', function (event) {
      event.preventDefault();
      var delta = event.deltaMode === 1 ? event.deltaY * 20 : event.deltaY;
      zoomBy(Math.exp(-delta * 0.0012));
    }, { passive: false });

    root.addEventListener('keydown', function (event) {
      if (event.target.tagName === 'BUTTON') return; // buttons handle their own keys
      var handled = true;
      switch (event.key) {
        case 'ArrowLeft':
          state.yaw -= 0.12;
          break;
        case 'ArrowRight':
          state.yaw += 0.12;
          break;
        case 'ArrowUp':
          state.pitch = clamp(state.pitch + 0.08, -1.05, 1.05);
          break;
        case 'ArrowDown':
          state.pitch = clamp(state.pitch - 0.08, -1.05, 1.05);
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
    });

    root.querySelectorAll('[data-earth-action]').forEach(function (button) {
      button.addEventListener('click', function () {
        var action = button.dataset.earthAction;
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
      });
    });

    updateToggleButton();

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) requestFrame();
      }, { threshold: 0.05 }).observe(root);
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) requestFrame();
    });

    if ('ResizeObserver' in window) {
      new ResizeObserver(function () {
        requestFrame();
      }).observe(canvas);
    } else {
      window.addEventListener('resize', requestFrame);
    }

    canvas.addEventListener('webglcontextlost', function (event) {
      event.preventDefault();
      root.classList.add('is-fallback');
    });

    // Paint the static frame as soon as the texture is available.
    if (textureReady) requestFrame();
  }

  function boot() {
    document.querySelectorAll('.earth-hero').forEach(init);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
