#!/usr/bin/env node
/**
 * Builds a completely self-contained, zero-dependency, offline-capable
 * interactive WebGL2 3D architecture viewer at architecture-viz/viewer/index.html.
 * Opens cleanly directly via file:// in Firefox or any local HTTP server.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(VIZ_ROOT, "data");
const VIEWER_DIR = path.join(VIZ_ROOT, "viewer");

fs.mkdirSync(VIEWER_DIR, { recursive: true });

const arch = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, "architecture.json"), "utf8"),
);
const scenes = {};
for (const name of ["citadel", "motherboard", "reactor"]) {
    scenes[name] = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, `scene-${name}.json`), "utf8"),
    );
}

const payload = JSON.stringify({ archMeta: arch.meta, zones: arch.zones, scenes });

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ArtGod — 3D Internal Architecture Studio</title>
<style>
  :root {
    --c-bg: #292726;
    --c-bg-deep: #181616;
    --c-cyan: #93d1de;
    --c-blue: #718dbc;
    --c-pink: #f9a4cb;
    --c-sand: #dad7cc;
    --c-ice: #f8fefe;
    --c-yellow: #f6e518;
    --c-orange: #ec7e15;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: var(--c-bg-deep); color: var(--c-ice);
    font-family: "Courier New", Menlo, Monaco, "DejaVu Sans Mono", monospace;
    user-select: none;
  }
  #gl { display: block; width: 100vw; height: 100vh; cursor: grab; }
  #gl:active { cursor: grabbing; }
  #labels-layer {
    position: fixed; inset: 0; pointer-events: none; overflow: hidden;
  }
  .label-pin {
    position: absolute; transform: translate(-50%, -100%);
    background: rgba(24, 22, 22, 0.84);
    border: 1px solid var(--c-blue);
    border-left-width: 3px;
    padding: 3px 6px;
    font-size: 10px;
    line-height: 1.25;
    white-space: nowrap;
    pointer-events: auto;
    cursor: pointer;
  }
  .label-pin:hover { border-color: var(--c-yellow); }
  .label-pin .lt { font-weight: 700; letter-spacing: 0.05em; }
  .label-pin .ls { color: var(--c-sand); font-size: 9px; }

  .hud-top {
    position: fixed; top: 12px; left: 12px; right: 12px;
    display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start;
    justify-content: space-between; pointer-events: none;
  }
  .panel {
    background: rgba(25, 23, 23, 0.88);
    border: 1px solid var(--c-blue);
    padding: 8px 10px;
    pointer-events: auto;
  }
  .title-panel { border-left: 3px solid var(--c-yellow); }
  .title { margin: 0; font-size: 13px; color: var(--c-yellow); letter-spacing: 0.1em; }
  .subtitle { margin: 3px 0 0; font-size: 10px; color: var(--c-sand); }

  .controls { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  button {
    background: var(--c-bg); color: var(--c-cyan);
    border: 1px solid var(--c-blue);
    font: inherit; font-size: 11px; text-transform: uppercase;
    letter-spacing: 0.06em; padding: 4px 8px; cursor: pointer;
  }
  button:hover { color: var(--c-yellow); border-color: var(--c-yellow); }
  button.active { color: var(--c-bg); background: var(--c-orange); border-color: var(--c-orange); font-weight: 700; }
  label.slider {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: 10px; color: var(--c-sand); text-transform: uppercase;
    border: 1px solid var(--c-blue); padding: 3px 7px; background: var(--c-bg);
  }
  input[type="range"] { width: 78px; accent-color: var(--c-orange); }

  .inspector {
    position: fixed; bottom: 12px; left: 12px; max-width: 440px;
    border-left: 3px solid var(--c-cyan);
    font-size: 11px; line-height: 1.4;
  }
  .inspector h3 { margin: 0 0 4px; font-size: 12px; color: var(--c-yellow); text-transform: uppercase; }
  .inspector p { margin: 0; color: var(--c-sand); font-size: 10px; }
  .cam-readout {
    position: fixed; bottom: 12px; right: 12px;
    font-size: 10px; color: var(--c-sand);
  }
  .toast {
    position: fixed; bottom: 54px; right: 12px;
    background: var(--c-orange); color: var(--c-bg);
    padding: 4px 8px; font-size: 10px; font-weight: 700;
    opacity: 0; transition: opacity 0.2s; pointer-events: none;
  }
  .toast.show { opacity: 1; }
</style>
</head>
<body>
<canvas id="gl"></canvas>
<div id="labels-layer"></div>

<div class="hud-top">
  <div class="panel title-panel">
    <h1 class="title" id="scene-title">ARTGOD // 3D ARCHITECTURE</h1>
    <div class="subtitle" id="scene-subtitle"></div>
  </div>
  <div class="panel controls">
    <button data-scene="citadel" class="active">01 Citadel</button>
    <button data-scene="motherboard">02 Motherboard</button>
    <button data-scene="reactor">03 Reactor</button>
    <label class="slider">Explode <input id="explode" type="range" min="0" max="1" step="0.01" value="0" /></label>
    <button id="btn-orbit">Orbit</button>
    <button id="btn-labels" class="active">Labels</button>
    <button id="btn-reset">Reset Cam</button>
    <button id="btn-copy">Copy Cam JSON</button>
  </div>
</div>

<div class="panel inspector" id="inspector">
  <h3 id="ins-title">DRAG TO ORBIT · SHIFT+DRAG PAN · SCROLL ZOOM</h3>
  <p id="ins-body">Click any label pin to inspect its real ArtGod subsystem contract, port, or security boundary. Use Copy Cam JSON to bring custom viewpoints back to the Rust PBR raytracer or Blender RTX exporter.</p>
</div>

<div class="panel cam-readout" id="cam-readout"></div>
<div class="toast" id="toast">COPIED CAMERA JSON</div>

<script id="scene-data" type="application/json">${payload}</script>
<script>
(() => {
  const DATA = JSON.parse(document.getElementById("scene-data").textContent);
  const canvas = document.getElementById("gl");
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) {
    document.getElementById("ins-title").textContent = "WEBGL2 UNAVAILABLE";
    document.getElementById("ins-body").textContent = "Open in Firefox with WebGL enabled, or view the pre-rendered Rust PBR PNGs under architecture-viz/renders/.";
    return;
  }

  // Shaders: PBR-inspired directional + rim + emissive + translucent Fresnel glass
  const VS = \`#version 300 es
  precision highp float;
  layout(location=0) in vec3 aPos;
  layout(location=1) in vec3 aNorm;
  uniform mat4 uProj, uView, uModel;
  uniform mat3 uNormalMat;
  out vec3 vWorldPos;
  out vec3 vNormal;
  void main() {
    vec4 wp = uModel * vec4(aPos, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(uNormalMat * aNorm);
    gl_Position = uProj * uView * wp;
  }\`;

  const FS = \`#version 300 es
  precision highp float;
  in vec3 vWorldPos;
  in vec3 vNormal;
  uniform vec3 uCamPos;
  uniform vec3 uAlbedo;
  uniform vec3 uEmission;
  uniform vec3 uEdgeCol;
  uniform float uMetallic;
  uniform float uRoughness;
  uniform float uOpacity;
  out vec4 outColor;

  void main() {
    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(uCamPos - vWorldPos);
    float ndv = max(dot(N, V), 0.0);

    vec3 L1 = normalize(vec3(0.62, 0.88, 0.42));
    vec3 L2 = normalize(vec3(-0.75, 0.44, 0.55));
    vec3 L3 = normalize(vec3(-0.25, 0.55, -0.88));

    float d1 = max(dot(N, L1), 0.0);
    float d2 = max(dot(N, L2), 0.0);
    float d3 = max(dot(N, L3), 0.0);

    vec3 H1 = normalize(L1 + V);
    float shininess = mix(96.0, 12.0, uRoughness);
    float sp1 = pow(max(dot(N, H1), 0.0), shininess) * mix(0.25, 0.9, uMetallic);

    vec3 hemi = mix(vec3(0.08, 0.11, 0.14), vec3(0.22, 0.21, 0.20), N.y * 0.5 + 0.5);
    vec3 col = uAlbedo * (hemi + d1 * vec3(1.12, 1.06, 0.98) + d2 * vec3(0.38, 0.55, 0.62) + d3 * vec3(0.32, 0.22, 0.28));
    col += vec3(sp1) * mix(vec3(1.0), uAlbedo, uMetallic);
    col += uEmission;

    float fres = pow(1.0 - ndv, 3.0);
    col += uEdgeCol * fres * (uOpacity < 0.99 ? 0.85 : 0.28);

    // Subtle tone compression
    col = col / (col + vec3(0.75)) * 1.35;
    float alpha = uOpacity < 0.99 ? clamp(uOpacity + fres * 0.45, 0.15, 0.85) : 1.0;
    outColor = vec4(col, alpha);
  }\`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const U = {};
  for (const name of ["uProj","uView","uModel","uNormalMat","uCamPos","uAlbedo","uEmission","uEdgeCol","uMetallic","uRoughness","uOpacity"]) {
    U[name] = gl.getUniformLocation(prog, name);
  }

  // Procedural geometry generators (unit box, unit prism-N, unit sphere)
  function makeVao(positions, normals) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(normals), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    return { vao, count: positions.length / 3 };
  }

  function makeBoxMesh() {
    const p = [], n = [];
    const faces = [
      [[ 1,0,0], [1,-1,-1],[1,1,-1],[1,1,1],[1,-1,1]],
      [[-1,0,0], [-1,-1,1],[-1,1,1],[-1,1,-1],[-1,-1,-1]],
      [[0, 1,0], [-1,1,-1],[-1,1,1],[1,1,1],[1,1,-1]],
      [[0,-1,0], [-1,-1,1],[-1,-1,-1],[1,-1,-1],[1,-1,1]],
      [[0,0, 1], [-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]],
      [[0,0,-1], [1,-1,-1],[-1,-1,-1],[-1,1,-1],[1,1,-1]],
    ];
    for (const [norm, a, b, c, d] of faces) {
      for (const v of [a,b,c, a,c,d]) { p.push(...v); n.push(...norm); }
    }
    return makeVao(p, n);
  }

  function makePrismMesh(sides, rotOff = 0) {
    const p = [], n = [];
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2 + rotOff;
      const a1 = ((i + 1) / sides) * Math.PI * 2 + rotOff;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const mid = (a0 + a1) * 0.5;
      const nx = Math.cos(mid), nz = Math.sin(mid);
      // side quad
      const v0 = [c0,-1,s0], v1 = [c1,-1,s1], v2 = [c1,1,s1], v3 = [c0,1,s0];
      for (const v of [v0,v1,v2, v0,v2,v3]) { p.push(...v); n.push(nx, 0, nz); }
      // top cap
      for (const v of [[0,1,0], v3, v2]) { p.push(...v); n.push(0, 1, 0); }
      // bottom cap
      for (const v of [[0,-1,0], v1, v0]) { p.push(...v); n.push(0, -1, 0); }
    }
    return makeVao(p, n);
  }

  function makeSphereMesh(lat = 10, lon = 16) {
    const p = [], n = [];
    const pt = (i, j) => {
      const th = (i / lat) * Math.PI;
      const ph = (j / lon) * Math.PI * 2;
      return [Math.sin(th)*Math.cos(ph), Math.cos(th), Math.sin(th)*Math.sin(ph)];
    };
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const a = pt(i,j), b = pt(i+1,j), c = pt(i+1,j+1), d = pt(i,j+1);
        for (const v of [a,b,c, a,c,d]) { p.push(...v); n.push(...v); }
      }
    }
    return makeVao(p, n);
  }

  const MESH = {
    box: makeBoxMesh(),
    hex: makePrismMesh(6, Math.PI / 6),
    cyl: makePrismMesh(20, 0),
    sphere: makeSphereMesh(10, 16),
  };

  // Minimal 4x4 matrix math (column-major for WebGL)
  const sub = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const add = (a,b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
  const mul = (a,s) => [a[0]*s, a[1]*s, a[2]*s];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0]/l, a[1]/l, a[2]/l]; };

  function mat4Perspective(fovDeg, aspect, near, far) {
    const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, target, up) {
    const z = norm(sub(eye, target));
    const x = norm(cross(up, z));
    const y = cross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
    ]);
  }

  function mat4TRS(t, rotYDeg, s) {
    const r = (rotYDeg * Math.PI) / 180;
    const c = Math.cos(r), si = Math.sin(r);
    return new Float32Array([
      c*s[0], 0, -si*s[0], 0,
      0, s[1], 0, 0,
      si*s[2], 0, c*s[2], 0,
      t[0], t[1], t[2], 1,
    ]);
  }

  function mat4Tube(a, b, r) {
    const d = sub(b, a);
    const len = Math.hypot(...d);
    const mid = mul(add(a, b), 0.5);
    const y = len > 1e-6 ? mul(d, 1 / len) : [0,1,0];
    const ref = Math.abs(y[1]) < 0.99 ? [0,1,0] : [1,0,0];
    const x = norm(cross(ref, y));
    const z = cross(x, y);
    const hh = len * 0.5;
    return new Float32Array([
      x[0]*r, x[1]*r, x[2]*r, 0,
      y[0]*hh, y[1]*hh, y[2]*hh, 0,
      z[0]*r, z[1]*r, z[2]*r, 0,
      mid[0], mid[1], mid[2], 1,
    ]);
  }

  function normalMat3(m) {
    // Inverse transpose of upper-left 3x3 for non-uniform scale
    const a00=m[0], a01=m[1], a02=m[2];
    const a10=m[4], a11=m[5], a12=m[6];
    const a20=m[8], a21=m[9], a22=m[10];
    const b01 = a22*a11 - a12*a21;
    const b11 = -a22*a10 + a12*a20;
    const b21 = a21*a10 - a11*a20;
    const det = a00*b01 + a01*b11 + a02*b21 || 1;
    const inv = 1 / det;
    return new Float32Array([
      b01*inv, (-a22*a01 + a02*a21)*inv, (a12*a01 - a02*a11)*inv,
      b11*inv, (a22*a00 - a02*a20)*inv, (-a12*a00 + a02*a10)*inv,
      b21*inv, (-a21*a00 + a01*a20)*inv, (a11*a00 - a01*a10)*inv,
    ]);
  }

  function mulMat4Vec4(m, v) {
    return [
      m[0]*v[0] + m[4]*v[1] + m[8]*v[2] + m[12]*v[3],
      m[1]*v[0] + m[5]*v[1] + m[9]*v[2] + m[13]*v[3],
      m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14]*v[3],
      m[3]*v[0] + m[7]*v[1] + m[11]*v[2] + m[15]*v[3],
    ];
  }

  let currentName = "citadel";
  let scene = DATA.scenes[currentName];
  let camTarget = [...scene.camera.target];
  let camYaw = 0, camPitch = 0, camDist = 30, camFov = scene.camera.fov;
  let explode = 0, autoOrbit = false, showLabels = true;

  function loadCameraFromScene(sc) {
    camTarget = [...sc.camera.target];
    const rel = sub(sc.camera.pos, sc.camera.target);
    camDist = Math.hypot(...rel);
    camYaw = Math.atan2(rel[0], rel[2]);
    camPitch = Math.asin(Math.max(-0.98, Math.min(0.98, rel[1] / camDist)));
    camFov = sc.camera.fov;
  }

  function getCamPos() {
    const cp = Math.cos(camPitch);
    return [
      camTarget[0] + Math.sin(camYaw) * cp * camDist,
      camTarget[1] + Math.sin(camPitch) * camDist,
      camTarget[2] + Math.cos(camYaw) * cp * camDist,
    ];
  }

  // Build clickable label pins
  const labelsLayer = document.getElementById("labels-layer");
  let pinElems = [];
  function rebuildPins() {
    labelsLayer.innerHTML = "";
    pinElems = [];
    for (const a of scene.anchors) {
      const el = document.createElement("div");
      el.className = "label-pin";
      el.style.borderColor = a.colorHex;
      el.innerHTML = \`<div class="lt" style="color:\${a.colorHex}">\${a.label}</div><div class="ls">\${a.sublabel}</div>\`;
      el.addEventListener("click", () => {
        document.getElementById("ins-title").textContent = a.label;
        document.getElementById("ins-title").style.color = a.colorHex;
        document.getElementById("ins-body").textContent = a.sublabel + " — Focus camera shifted toward this subsystem.";
        camTarget = [a.pos[0] * 0.55, a.pos[1] * 0.7 + 1.5, a.pos[2] * 0.55];
      });
      labelsLayer.appendChild(el);
      pinElems.push({ a, el });
    }
  }

  function selectScene(name) {
    currentName = name;
    scene = DATA.scenes[name];
    document.getElementById("scene-title").textContent = scene.title;
    document.getElementById("scene-subtitle").textContent = scene.subtitle;
    document.querySelectorAll("button[data-scene]").forEach((b) => {
      b.classList.toggle("active", b.dataset.scene === name);
    });
    loadCameraFromScene(scene);
    rebuildPins();
  }

  // UI listeners
  document.querySelectorAll("button[data-scene]").forEach((b) => {
    b.addEventListener("click", () => selectScene(b.dataset.scene));
  });
  document.getElementById("explode").addEventListener("input", (e) => {
    explode = parseFloat(e.target.value);
  });
  document.getElementById("btn-orbit").addEventListener("click", (e) => {
    autoOrbit = !autoOrbit;
    e.target.classList.toggle("active", autoOrbit);
  });
  document.getElementById("btn-labels").addEventListener("click", (e) => {
    showLabels = !showLabels;
    e.target.classList.toggle("active", showLabels);
    labelsLayer.style.display = showLabels ? "block" : "none";
  });
  document.getElementById("btn-reset").addEventListener("click", () => {
    loadCameraFromScene(scene);
    explode = 0;
    document.getElementById("explode").value = "0";
  });
  document.getElementById("btn-copy").addEventListener("click", () => {
    const pos = getCamPos().map((n) => Number(n.toFixed(2)));
    const target = camTarget.map((n) => Number(n.toFixed(2)));
    const txt = JSON.stringify({ pos, target, fov: camFov }, null, 2);
    navigator.clipboard?.writeText(txt).catch(() => {});
    const toast = document.getElementById("toast");
    toast.classList.add("show");
    setTimeout(() => toast.classList.remove("show"), 1400);
  });

  // Mouse orbit & pan
  let dragging = false, panning = false, lastX = 0, lastY = 0;
  canvas.addEventListener("mousedown", (e) => {
    dragging = true;
    panning = e.button === 2 || e.shiftKey;
    lastX = e.clientX; lastY = e.clientY;
  });
  window.addEventListener("mouseup", () => { dragging = false; });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    if (panning) {
      const right = [Math.cos(camYaw), 0, -Math.sin(camYaw)];
      const up = [0, 1, 0];
      const s = camDist * 0.0014;
      camTarget = add(camTarget, add(mul(right, -dx * s), mul(up, dy * s)));
    } else {
      camYaw -= dx * 0.0065;
      camPitch = Math.max(-0.2, Math.min(1.42, camPitch + dy * 0.0065));
    }
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    camDist = Math.max(8, Math.min(75, camDist * (1 + e.deltaY * 0.001)));
  }, { passive: false });

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  window.addEventListener("resize", resize);
  resize();

  selectScene("citadel");

  function drawPrim(p, mats, yLift) {
    const m = mats[p.mat];
    gl.uniform3fv(U.uAlbedo, m.albedo);
    gl.uniform3fv(U.uEmission, mul(m.emission, m.emissionStrength * 0.75));
    gl.uniform3fv(U.uEdgeCol, m.edgeColor);
    gl.uniform1f(U.uMetallic, m.metallic);
    gl.uniform1f(U.uRoughness, m.roughness);
    gl.uniform1f(U.uOpacity, m.opacity);

    let model, mesh;
    if (p.type === "box") {
      model = mat4TRS([p.c[0], p.c[1] + yLift, p.c[2]], p.rotY || 0, p.h);
      mesh = MESH.box;
    } else if (p.type === "hex") {
      model = mat4TRS([p.c[0], p.c[1] + yLift, p.c[2]], p.rotY || 0, [p.r, p.hh, p.r]);
      mesh = MESH.hex;
    } else if (p.type === "cyl") {
      model = mat4TRS([p.c[0], p.c[1] + yLift, p.c[2]], 0, [p.r, p.hh, p.r]);
      mesh = MESH.cyl;
    } else if (p.type === "tube") {
      model = mat4Tube([p.a[0], p.a[1] + yLift, p.a[2]], [p.b[0], p.b[1] + yLift, p.b[2]], p.r);
      mesh = MESH.cyl;
    } else if (p.type === "sphere") {
      model = mat4TRS([p.c[0], p.c[1] + yLift, p.c[2]], 0, [p.r, p.r, p.r]);
      mesh = MESH.sphere;
    } else return;

    gl.uniformMatrix4fv(U.uModel, false, model);
    gl.uniformMatrix3fv(U.uNormalMat, false, normalMat3(model));
    gl.bindVertexArray(mesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
  }

  function frame() {
    if (autoOrbit && !dragging) camYaw += 0.004;

    gl.clearColor(0.105, 0.10, 0.098, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    const camPos = getCamPos();
    const aspect = canvas.width / canvas.height;
    const proj = mat4Perspective(camFov, aspect, 0.2, 240.0);
    const view = mat4LookAt(camPos, camTarget, [0, 1, 0]);
    gl.uniformMatrix4fv(U.uProj, false, proj);
    gl.uniformMatrix4fv(U.uView, false, view);
    gl.uniform3fv(U.uCamPos, camPos);

    // Subtle dark architectural floor plate
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.uniform3fv(U.uAlbedo, [0.09, 0.088, 0.085]);
    gl.uniform3fv(U.uEmission, [0, 0, 0]);
    gl.uniform3fv(U.uEdgeCol, [0.22, 0.3, 0.42]);
    gl.uniform1f(U.uMetallic, 0.15);
    gl.uniform1f(U.uRoughness, 0.55);
    gl.uniform1f(U.uOpacity, 1.0);
    const floorM = mat4TRS([0, -0.04, 0], 0, [14, 0.02, 14]);
    gl.uniformMatrix4fv(U.uModel, false, floorM);
    gl.uniformMatrix3fv(U.uNormalMat, false, normalMat3(floorM));
    gl.bindVertexArray(MESH.box.vao);
    gl.drawArrays(gl.TRIANGLES, 0, MESH.box.count);

    // Pass 1: Opaque geometry
    const glassPrims = [];
    for (const p of scene.prims) {
      const m = scene.materials[p.mat];
      const avgY = p.type === "tube" ? (p.a[1] + p.b[1]) * 0.5 : p.c[1];
      const yLift = explode * Math.max(0, avgY - 0.5) * 0.65;
      if (m.opacity < 0.99) {
        glassPrims.push({ p, yLift });
      } else {
        drawPrim(p, scene.materials, yLift);
      }
    }

    // Pass 2: Translucent glass containment shells
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const g of glassPrims) {
      drawPrim(g.p, scene.materials, g.yLift);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // Project 3D label anchors onto screen
    if (showLabels) {
      const W = window.innerWidth, H = window.innerHeight;
      for (const item of pinElems) {
        const yLift = explode * Math.max(0, item.a.pos[1] - 0.5) * 0.65;
        const v4 = mulMat4Vec4(view, [item.a.pos[0], item.a.pos[1] + yLift, item.a.pos[2], 1]);
        const clip = mulMat4Vec4(proj, v4);
        if (clip[3] <= 0.01) {
          item.el.style.display = "none";
          continue;
        }
        const sx = (clip[0] / clip[3] * 0.5 + 0.5) * W;
        const sy = (0.5 - clip[1] / clip[3] * 0.5) * H;
        item.el.style.display = "block";
        item.el.style.left = sx.toFixed(1) + "px";
        item.el.style.top = sy.toFixed(1) + "px";
      }
    }

    document.getElementById("cam-readout").textContent =
      \`CAM [\${camPos.map(v=>v.toFixed(1)).join(", ")}] -> [\${camTarget.map(v=>v.toFixed(1)).join(", ")}] FOV \${camFov}\`;

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
</script>
</body>
</html>
`;

const outHtml = path.join(VIEWER_DIR, "index.html");
fs.writeFileSync(outHtml, html, "utf8");
console.log(`Built self-contained interactive WebGL2 viewer -> ${path.relative(VIZ_ROOT, outHtml)}`);
