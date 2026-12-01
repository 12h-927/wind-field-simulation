/* =========================================================
 *  scene3d.js — 成都低空三维风场渲染
 *  30 层体渲染（50m × 10m 网格量化）+ 体素立方体 + 粒子 + 风矢
 * ========================================================= */
(function (global) {
  'use strict';

  var THREE = global.THREE;
  var WF = global.WF;

  var renderer, scene, camera, canvasEl, labelsEl;
  var slices = [], sliceMat = [];
  var voxelMesh = null, voxelCells = [], voxelMaterial = null;
  var arrowMesh = null, arrowCount = 0;
  var particles, particleGeo, particlePos, particleColor, particleAlt, particleN = 1800;
  var cursorGroup, cursorLine, pickLabelEl;
  var labels = [];
  var clock, hour = 0;
  var mode = 'volume';
  var renderOpacity = 0.55;
  var showAll = true;
  var selectedAlt = 120;
  var showParticles = true;
  var showArrows = true;
  var activeBasemap = 'sat';
  var voxelClock = 0;

  var view = {
    target: new THREE.Vector3(0, 900, 0),
    theta: 0.72, phi: 0.92, radius: 21000,
    tTheta: 0.72, tPhi: 0.92, tRadius: 21000,
    tTarget: new THREE.Vector3(0, 900, 0),
    auto: false
  };
  var pointer = { down: false, button: 0, x: 0, y: 0, moved: 0 };
  var onPick = null;

  var DOMAIN = WF.DOMAIN;
  var NX = WF.NX;
  var LAYERS = WF.LAYERS;
  var LAYER_H = WF.LAYER_H;
  var EXAG = 8;                // 垂直方向显示放大倍数（数据仍为真实 0–300m）
  var VIS = DOMAIN;            // 三维体渲染范围与监测域一致（20km）
  var MAP_SPAN = 31560;        // 底图覆盖约 31.6km（成都主城）

  /* ---------------- 着色器 ---------------- */
  var VERT = [
    'varying vec3 vWorld;',
    'void main() {',
    '  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var FRAG = [
    'precision highp float;',
    'varying vec3 vWorld;',
    'uniform float uHour;',
    'uniform float uBaseDir;',
    'uniform float uBaseSpeed;',
    'uniform float uTurb;',
    'uniform float uAlt;',
    'uniform float uQuant;',
    'uniform float uSel;',
    'uniform float uOpacity;',
    'const float DOMAIN = 20000.0;',
    'float noise3(vec3 p, float t) {',
    '  return 0.42 * sin(p.x * 11.0 + t * 1.2) * cos(p.y * 9.0 - t * 0.9)',
    '       + 0.23 * sin((p.x + p.y) * 17.0 + p.z * 6.0 + t * 1.7)',
    '       + 0.15 * cos(p.y * 23.0 - p.x * 8.0 - t * 2.2 + p.z * 9.0)',
    '       + 0.12 * sin(p.x * 37.0 + p.y * 31.0 + p.z * 18.0 + t * 2.9) * cos(p.y * 27.0 - p.x * 23.0 - t * 1.9)',
    '       + 0.08 * cos(p.x * 61.0 - p.y * 53.0 + p.z * 33.0 + t * 3.7);',
    '}',
    'vec3 ramp(float t) {',
    '  vec3 c0 = vec3(0.169, 0.424, 1.000);',
    '  vec3 c1 = vec3(0.024, 0.714, 0.831);',
    '  vec3 c2 = vec3(0.133, 0.773, 0.369);',
    '  vec3 c3 = vec3(0.980, 0.800, 0.082);',
    '  vec3 c4 = vec3(0.976, 0.451, 0.086);',
    '  vec3 c5 = vec3(0.937, 0.267, 0.267);',
    '  if (t < 0.26) return mix(c0, c1, t / 0.26);',
    '  if (t < 0.46) return mix(c1, c2, (t - 0.26) / 0.20);',
    '  if (t < 0.68) return mix(c2, c3, (t - 0.46) / 0.22);',
    '  if (t < 0.84) return mix(c3, c4, (t - 0.68) / 0.16);',
    '  return mix(c4, c5, (t - 0.84) / 0.16);',
    '}',
    'void main() {',
    '  float t = uHour;',
    '  vec2 p = vWorld.xz;',
    '  if (uQuant > 0.5) p = floor(p / 50.0) * 50.0 + 25.0;',
    '  float u = p.x / DOMAIN + 0.5;',
    '  float v = p.y / DOMAIN + 0.5;',
    '  float h = uAlt / 300.0;',
    '  float turb = uTurb;',
    '  float warp = noise3(vec3(u * 0.55 + 1.7, v * 0.55 - 0.9, 0.3), t * 0.25);',
    '  float hp = 0.55 + 0.17 * warp;',
    '  float hw = 0.27 + 0.025 * (1.0 - warp);',
    '  float hh = (h - hp) / hw;',
    '  float env = 0.30 + 0.70 * exp(-hh * hh);',
    '  float du1 = u - 0.53, dv1 = v - 0.47;',
    '  float du2 = u - 0.25, dv2 = v - 0.61;',
    '  float du3 = u - 0.73, dv3 = v - 0.35;',
    '  float g1 = exp(-((du1 * du1 + dv1 * dv1) / 0.018));',
    '  float g2 = exp(-((du2 * du2 + dv2 * dv2) / 0.010));',
    '  float g3 = exp(-((du3 * du3 + dv3 * dv3) / 0.011));',
    '  float n = noise3(vec3(u, v, h), t);',
    '  float streak = pow(abs(sin(u * 15.0 + v * 7.0 + t * 1.3)), 4.0) * env;',
    '  float baseVar = 0.06 + 0.10 * (0.5 + 0.5 * sin(u * 4.0 + v * 3.0 + t * 0.4));',
    '  float r = clamp(baseVar + (0.75 * turb + 0.05) * (0.25 + 0.75 * abs(n)) * env',
    '        + 0.55 * g1 * env + 0.40 * g2 * env + 0.34 * g3 * env',
    '        + 0.18 * streak + 0.08 * max(n, 0.0), 0.0, 1.0);',
    '  vec3 col = ramp(r);',
    '  if (uQuant > 0.5) {',
    '    vec2 f = abs(fract(p / 50.0) - 0.5);',
    '    float edge = smoothstep(0.42, 0.50, max(f.x, f.y));',
    '    col += vec3(0.15, 0.35, 0.45) * edge * 0.25;',
    '  }',
    '  float a = (0.004 + 0.080 * pow(r, 1.5)) * (0.55 + 0.45 * env) * uOpacity;',
    '  if (uSel > 0.5) a *= 1.8;',
    '  float ex = smoothstep(0.0, 0.015, u) * smoothstep(0.0, 0.015, 1.0 - u);',
    '  float ez = smoothstep(0.0, 0.015, v) * smoothstep(0.0, 0.015, 1.0 - v);',
    '  a *= ex * ez;',
    '  gl_FragColor = vec4(col, a);',
    '}'
  ].join('\n');

  var FRAG_WALL = [
    'precision highp float;',
    'varying vec3 vWorld;',
    'uniform float uHour;',
    'uniform float uTurb;',
    'uniform float uOpacity;',
    'const float DOMAIN = 20000.0;',
    'float noise3(vec3 p, float t) {',
    '  return 0.42 * sin(p.x * 11.0 + t * 1.2) * cos(p.y * 9.0 - t * 0.9)',
    '       + 0.23 * sin((p.x + p.y) * 17.0 + p.z * 6.0 + t * 1.7)',
    '       + 0.15 * cos(p.y * 23.0 - p.x * 8.0 - t * 2.2 + p.z * 9.0)',
    '       + 0.12 * sin(p.x * 37.0 + p.y * 31.0 + p.z * 18.0 + t * 2.9) * cos(p.y * 27.0 - p.x * 23.0 - t * 1.9)',
    '       + 0.08 * cos(p.x * 61.0 - p.y * 53.0 + p.z * 33.0 + t * 3.7);',
    '}',
    'vec3 ramp(float t) {',
    '  vec3 c0 = vec3(0.169, 0.424, 1.000);',
    '  vec3 c1 = vec3(0.024, 0.714, 0.831);',
    '  vec3 c2 = vec3(0.133, 0.773, 0.369);',
    '  vec3 c3 = vec3(0.980, 0.800, 0.082);',
    '  vec3 c4 = vec3(0.976, 0.451, 0.086);',
    '  vec3 c5 = vec3(0.937, 0.267, 0.267);',
    '  if (t < 0.26) return mix(c0, c1, t / 0.26);',
    '  if (t < 0.46) return mix(c1, c2, (t - 0.26) / 0.20);',
    '  if (t < 0.68) return mix(c2, c3, (t - 0.46) / 0.22);',
    '  if (t < 0.84) return mix(c3, c4, (t - 0.68) / 0.16);',
    '  return mix(c4, c5, (t - 0.84) / 0.16);',
    '}',
    'void main() {',
    '  float t = uHour;',
    '  vec3 w = vWorld;',
    '  float h = clamp(w.y / (300.0 * 8.0), 0.0, 1.0);',
    '  float u = w.x / DOMAIN + 0.5;',
    '  float v = w.z / DOMAIN + 0.5;',
    '  float warp = noise3(vec3(u * 0.55 + 1.7, v * 0.55 - 0.9, 0.3), t * 0.25);',
    '  float hp = 0.55 + 0.17 * warp;',
    '  float hw = 0.27 + 0.025 * (1.0 - warp);',
    '  float hh = (h - hp) / hw;',
    '  float env = 0.30 + 0.70 * exp(-hh * hh);',
    '  float du1 = u - 0.53, dv1 = v - 0.47;',
    '  float du2 = u - 0.25, dv2 = v - 0.61;',
    '  float du3 = u - 0.73, dv3 = v - 0.35;',
    '  float g1 = exp(-((du1 * du1 + dv1 * dv1) / 0.018));',
    '  float g2 = exp(-((du2 * du2 + dv2 * dv2) / 0.010));',
    '  float g3 = exp(-((du3 * du3 + dv3 * dv3) / 0.011));',
    '  float n = noise3(vec3(u, v, h), t);',
    '  float streak = pow(abs(sin(u * 15.0 + v * 7.0 + t * 1.3)), 4.0) * env;',
    '  float baseVar = 0.06 + 0.10 * (0.5 + 0.5 * sin(u * 4.0 + v * 3.0 + t * 0.4));',
    '  float r = clamp(baseVar + (0.75 * uTurb + 0.05) * (0.25 + 0.75 * abs(n)) * env',
    '        + 0.55 * g1 * env + 0.40 * g2 * env + 0.34 * g3 * env',
    '        + 0.18 * streak + 0.08 * max(n, 0.0), 0.0, 1.0);',
    '  vec3 col = ramp(r);',
    '  float a = (0.05 + 0.26 * pow(r, 1.5)) * uOpacity;',
    '  a *= smoothstep(0.0, 0.04, h) * smoothstep(0.0, 0.06, 1.0 - h);',
    '  gl_FragColor = vec4(col, a);',
    '}'
  ].join('\n');

  var walls = [], wallMat = [];

  /* ---------------- 真体积渲染 ---------------- */
  var FRAG_VOLUME = [
    'precision highp float;',
    'varying vec3 vWorld;',
    'uniform float uHour;',
    'uniform float uTurb;',
    'uniform float uBaseSpeed;',
    'uniform float uOpacity;',
    'const float DOMAIN = 20000.0;',
    'const float HALF = 10000.0;',
    'const float HEIGHT = 4800.0;',
    'float noise3(vec3 p, float t) {',
    '  return 0.42 * sin(p.x * 11.0 + t * 1.2) * cos(p.y * 9.0 - t * 0.9)',
    '       + 0.23 * sin((p.x + p.y) * 17.0 + p.z * 6.0 + t * 1.7)',
    '       + 0.15 * cos(p.y * 23.0 - p.x * 8.0 - t * 2.2 + p.z * 9.0)',
    '       + 0.12 * sin(p.x * 37.0 + p.y * 31.0 + p.z * 18.0 + t * 2.9) * cos(p.y * 27.0 - p.x * 23.0 - t * 1.9)',
    '       + 0.08 * cos(p.x * 61.0 - p.y * 53.0 + p.z * 33.0 + t * 3.7);',
    '}',
    'vec3 ramp(float t) {',
    '  vec3 c0 = vec3(0.169, 0.424, 1.000);',
    '  vec3 c1 = vec3(0.024, 0.714, 0.831);',
    '  vec3 c2 = vec3(0.133, 0.773, 0.369);',
    '  vec3 c3 = vec3(0.980, 0.800, 0.082);',
    '  vec3 c4 = vec3(0.976, 0.451, 0.086);',
    '  vec3 c5 = vec3(0.937, 0.267, 0.267);',
    '  if (t < 0.26) return mix(c0, c1, t / 0.26);',
    '  if (t < 0.46) return mix(c1, c2, (t - 0.26) / 0.20);',
    '  if (t < 0.68) return mix(c2, c3, (t - 0.46) / 0.22);',
    '  if (t < 0.84) return mix(c3, c4, (t - 0.68) / 0.16);',
    '  return mix(c4, c5, (t - 0.84) / 0.16);',
    '}',
    'float riskAt(vec2 q, float alt, float t) {',
    '  float h = clamp(alt / 300.0, 0.0, 1.0);',
    '  float u = q.x / DOMAIN + 0.5;',
    '  float v = q.y / DOMAIN + 0.5;',
    '  float warp = noise3(vec3(u * 0.55 + 1.7, v * 0.55 - 0.9, 0.3), t * 0.25);',
    '  float hp = 0.55 + 0.17 * warp;',
    '  float hw = 0.27 + 0.025 * (1.0 - warp);',
    '  float hh = (h - hp) / hw;',
    '  float env = 0.30 + 0.70 * exp(-hh * hh);',
    '  float du1 = u - 0.53, dv1 = v - 0.47;',
    '  float du2 = u - 0.25, dv2 = v - 0.61;',
    '  float du3 = u - 0.73, dv3 = v - 0.35;',
    '  float g1 = exp(-((du1 * du1 + dv1 * dv1) / 0.018));',
    '  float g2 = exp(-((du2 * du2 + dv2 * dv2) / 0.010));',
    '  float g3 = exp(-((du3 * du3 + dv3 * dv3) / 0.011));',
    '  float n = noise3(vec3(u, v, h), t);',
    '  float ca = cos(1.95), sa = sin(1.95);',
    '  float aa = u * ca + v * sa;',
    '  float bb = -u * sa + v * ca;',
    '  float low = noise3(vec3(aa * 0.42 + 0.2, bb * 1.6 - 0.1, 0.25), t * 0.45);',
    '  float gust = pow(abs(noise3(vec3(aa * 1.1 + 4.0, bb * 3.8 - 2.0, 0.15), t * 0.8)), 2.0) * env;',
    '  float baseVar = 0.03 + 0.06 * (0.5 + 0.5 * low);',
    '  return clamp(baseVar + (0.75 * uTurb + 0.05) * (0.25 + 0.75 * abs(n)) * env',
    '        + 0.55 * g1 * env + 0.40 * g2 * env + 0.34 * g3 * env',
    '        + 0.26 * gust + 0.08 * max(n, 0.0), 0.0, 1.0);',
    '}',
    'void main() {',
    '  vec3 ro = cameraPosition;',
    '  vec3 rd = normalize(vWorld - ro);',
    '  vec3 bmin = vec3(-HALF, 0.0, -HALF);',
    '  vec3 bmax = vec3(HALF, HEIGHT, HALF);',
    '  vec3 inv = 1.0 / rd;',
    '  vec3 ta = (bmin - ro) * inv;',
    '  vec3 tb = (bmax - ro) * inv;',
    '  vec3 tmin = min(ta, tb);',
    '  vec3 tmax = max(ta, tb);',
    '  float tn = max(max(tmin.x, tmin.y), tmin.z);',
    '  float tf = min(min(tmax.x, tmax.y), tmax.z);',
    '  tn = max(tn, 0.0);',
    '  if (tf <= tn) discard;',
    '  float span = tf - tn;',
    '  const int STEPS = 64;',
    '  float dt = span / float(STEPS);',
    '  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);',
    '  float t = tn + jitter * dt;',
    '  vec3 acc = vec3(0.0);',
    '  float trans = 1.0;',
    '  for (int i = 0; i < STEPS; i++) {',
    '    vec3 pos = ro + rd * t;',
    '    vec2 q = floor(pos.xz / 50.0) * 50.0 + 25.0;',
    '    float alt = clamp(pos.y / 8.0, 0.0, 300.0);',
    '    float r = riskAt(q, alt, uHour);',
    '    float tNow = uHour;',
    '    float spd10 = uBaseSpeed * (1.0 + 0.12 * sin(tNow * 0.9 + 0.3) + 0.05 * sin(tNow * 2.7));',
    '    float prof = log(1.0 + alt / 1.2) / log(1.0 + 10.0 / 1.2);',
    '    float speed = spd10 * prof;',
    '    float val = clamp((0.78 * r + 0.22 * (speed / 22.0) - 0.20) * 2.0, 0.0, 1.0);',
    '    vec3 col = ramp(val);',
    '    float cloud = smoothstep(0.26, 0.60, r);',
    '    float density = 0.000008 + 0.00016 * cloud;',
    '    density *= 0.38 + 0.62 * smoothstep(0.0, 130.0, alt);',
    '    density *= 0.74 + 0.26 * sin(pos.y * 0.012 + pos.x * 0.0005 + tNow * 0.7);',
    '    float a = 1.0 - exp(-density * dt);',
    '    a = min(a * uOpacity, 1.0);',
    '    acc += trans * col * a;',
    '    trans *= (1.0 - a);',
    '    if (trans < 0.02) break;',
    '    t += dt;',
    '  }',
    '  gl_FragColor = vec4(acc, 1.0 - trans);',
    '}'
  ].join('\n');

  var volumeMesh, volumeMat;

  function buildVolume() {
    var geo = new THREE.BoxGeometry(VIS, WF.TOP * EXAG, VIS);
    volumeMat = new THREE.ShaderMaterial({
      uniforms: {
        uHour: { value: 0 },
        uTurb: { value: 0.58 },
        uBaseSpeed: { value: 7.2 },
        uOpacity: { value: 0.55 }
      },
      vertexShader: VERT,
      fragmentShader: FRAG_VOLUME,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.BackSide,
      premultipliedAlpha: true,
      blending: THREE.NormalBlending
    });
    volumeMesh = new THREE.Mesh(geo, volumeMat);
    volumeMesh.position.y = WF.TOP * EXAG / 2;
    volumeMesh.frustumCulled = false;
    scene.add(volumeMesh);
  }

  function buildVolumeWalls() {
    var half = DOMAIN / 2;
    var H = WF.TOP * EXAG;
    var geo = new THREE.PlaneGeometry(DOMAIN, H);
    var defs = [
      { x: 0, z: half, ry: 0 },
      { x: 0, z: -half, ry: 0 },
      { x: half, z: 0, ry: Math.PI / 2 },
      { x: -half, z: 0, ry: Math.PI / 2 }
    ];
    defs.forEach(function (d) {
      var mat = new THREE.ShaderMaterial({
        uniforms: {
          uHour: { value: 0 },
          uTurb: { value: 0.58 },
          uOpacity: { value: 0.7 }
        },
        vertexShader: VERT,
        fragmentShader: FRAG_WALL,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide
      });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(d.x, H / 2, d.z);
      mesh.rotation.y = d.ry;
      mesh.frustumCulled = false;
      scene.add(mesh);
      walls.push(mesh);
      wallMat.push(mat);
    });
  }

  /* ---------------- 初始化 ---------------- */
  function init(canvas, labelsContainer) {
    canvasEl = canvas;
    labelsEl = labelsContainer;
    clock = new THREE.Clock();

    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.setClearColor(0x040a12, 1);

    scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x050b13, 0.000018);

    camera = new THREE.PerspectiveCamera(46, 1, 30, 150000);

    buildGround();
    buildAirspace();
    buildVolume();
    buildVoxelMesh();
    buildArrows();
    buildParticles();
    buildLabels();
    buildCursor();
    bindEvents();

    resize();
    animate();
  }

  /* ---------------- 底图 ---------------- */
  var mapLoader = null;
  var mapGroups = { sat: null, road: null };
  var coreGroups = { sat: null, road: null };
  var coreLoading = { sat: false, road: false };
  var coreTried = { sat: false, road: false };
  var onMapReady = null;

  function buildMapLayer(key) {
    var data = key === 'sat' ? global.MAP_SAT : global.MAP_ROAD;
    if (!data || !data.chunks || !data.chunks.length) return null;
    var span = data.span || MAP_SPAN;
    var n = Math.max(1, Math.round(Math.sqrt(data.chunks.length)));
    var chunkSpan = span / n;
    var tint = key === 'road' ? 0xf0f4f8 : 0xffffff;
    var group = new THREE.Group();

    data.chunks.forEach(function (uri, idx) {
      var cx = idx % n, cy = Math.floor(idx / n);
      var tex = mapLoader.load(uri);
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      var mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(chunkSpan, chunkSpan),
        new THREE.MeshBasicMaterial({ map: tex, color: tint })
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(
        -span / 2 + chunkSpan * (cx + 0.5),
        -30,
        -span / 2 + chunkSpan * (cy + 0.5)
      );
      group.add(mesh);
    });

    group.visible = false;
    scene.add(group);
    mapGroups[key] = group;
    return group;
  }

  function buildGround() {
    var manager = new THREE.LoadingManager();
    manager.onLoad = function () { if (onMapReady) onMapReady(); };
    mapLoader = new THREE.TextureLoader(manager);

    buildMapLayer('sat');
    setBasemap('sat');

    // 域外暗色衬底
    var outer = new THREE.Mesh(
      new THREE.PlaneGeometry(120000, 120000),
      new THREE.MeshBasicMaterial({ color: 0x030910 })
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -180;
    scene.add(outer);

    // 监测域边界
    var half = DOMAIN / 2;
    var pts = [
      new THREE.Vector3(-half, 0.6, -half), new THREE.Vector3(half, 0.6, -half),
      new THREE.Vector3(half, 0.6, half), new THREE.Vector3(-half, 0.6, half),
      new THREE.Vector3(-half, 0.6, -half)
    ];
    scene.add(new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 })
    ));
  }

  /* ---------------- 核心区高精度底图 ---------------- */
  function buildCoreLayer(key) {
    var data = key === 'sat' ? global.MAP_CORE_SAT : global.MAP_CORE_ROAD;
    if (!data || !data.chunks || !data.chunks.length) return null;
    var span = data.span || 4208;
    var n = Math.max(1, Math.round(Math.sqrt(data.chunks.length)));
    var chunkSpan = span / n;
    var tint = key === 'road' ? 0xf0f4f8 : 0xffffff;
    var group = new THREE.Group();
    data.chunks.forEach(function (uri, idx) {
      var cx = idx % n, cy = Math.floor(idx / n);
      var tex = mapLoader.load(uri);
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      var mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(chunkSpan, chunkSpan),
        new THREE.MeshBasicMaterial({ map: tex, color: tint })
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(
        -span / 2 + chunkSpan * (cx + 0.5),
        -16,
        -span / 2 + chunkSpan * (cy + 0.5)
      );
      group.add(mesh);
    });
    group.visible = false;
    scene.add(group);
    coreGroups[key] = group;
    return group;
  }

  function loadCore(key) {
    if (window[coreVarName(key)]) { buildCoreLayer(key); return; }
    if (coreLoading[key] || coreTried[key]) return;
    coreLoading[key] = true;
    coreTried[key] = true;
    var s = document.createElement('script');
    s.src = 'js/mapdata_core_' + key + '.js';
    s.onload = function () { coreLoading[key] = false; buildCoreLayer(key); updateMapVisibility(); };
    s.onerror = function () { coreLoading[key] = false; };
    document.body.appendChild(s);
  }

  function coreVarName(key) {
    return key === 'sat' ? 'MAP_CORE_SAT' : 'MAP_CORE_ROAD';
  }

  /* ---------------- 动态高清瓦片（跟随视点，按需在线加载） ---------------- */
  var dynGroup = null;
  var dynGeo = null;
  var dynMeshes = {};        // "tx_ty" -> mesh（当前层）
  var dynTexCache = {};      // "底图/z/x/y" -> { tex, used }
  var dynCacheCount = 0;
  var dynTick = 0;
  var dynSig = '';
  var dynCurZ = 0;
  var dynOk = 0, dynFail = 0, dynOffline = false;
  var DYN_GRID = 11;             // 11×11 瓦片窗口
  var DYN_MAX_RADIUS = 6000;     // 超过该视距用内嵌底图
  var DYN_MIN_Z = 16, DYN_MAX_Z = 18;
  var DYN_MAX_CACHE = 520;
  var DYN_Y = -24;
  var Z17_TILE = 263;            // z17 单瓦片覆盖的地面尺寸（米）
  var CX17 = 103424, CY17 = 53800;  // 监测域中心在 z17 瓦片坐标中的位置

  function dynTileUrl(key, z, x, y) {
    var h = ((x + y) % 4) + 1;
    if (key === 'sat') {
      return 'https://webst0' + h + '.is.autonavi.com/appmaptile?style=6&x=' + x + '&y=' + y + '&z=' + z;
    }
    return 'https://webrd0' + h + '.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=' + x + '&y=' + y + '&z=' + z;
  }

  function dynTileSpan(z) { return Z17_TILE * Math.pow(2, 17 - z); }

  function pickDynZoom(r) {
    var want = Math.max(0.2, 0.9 * r / 1600);            // 目标米/像素
    var z = Math.round(15 + Math.log(4.112 / want) / Math.LN2);
    z = WF.clamp(z, DYN_MIN_Z, DYN_MAX_Z);
    // 保证 9 瓦片窗口能覆盖当前视野，否则降低层级
    while (z > DYN_MIN_Z && DYN_GRID * dynTileSpan(z) < r * 0.95) z--;
    return z;
  }

  function dynWorld(tx, ty, z) {
    var q = Math.pow(2, z - 17);
    return {
      x: ((tx + 0.5) / q - CX17) * Z17_TILE,
      z: ((ty + 0.5) / q - CY17) * Z17_TILE
    };
  }

  function dynEvict() {
    while (dynCacheCount > DYN_MAX_CACHE) {
      var oldKey = null, oldUsed = Infinity;
      for (var ck in dynTexCache) {
        var e = dynTexCache[ck];
        if (e.key === activeBasemap && e.z === dynCurZ && dynMeshes[e.x + '_' + e.y]) continue;
        if (e.used < oldUsed) { oldUsed = e.used; oldKey = ck; }
      }
      if (!oldKey) break;
      if (dynTexCache[oldKey].tex) dynTexCache[oldKey].tex.dispose();
      delete dynTexCache[oldKey];
      dynCacheCount--;
    }
  }

  function dynLoadTexture(key, z, x, y, mesh) {
    var k = key + '/' + z + '/' + x + '/' + y;
    var entry = dynTexCache[k];
    if (entry && entry.tex) {
      entry.used = ++dynTick;
      if (mesh.parent) {
        mesh.material.map = entry.tex;
        mesh.material.needsUpdate = true;
        mesh.visible = true;
      }
      return;
    }
    var img = new Image();
    img.crossOrigin = 'anonymous';
    var done = false;
    img.onload = function () {
      if (done) return;
      done = true;
      var tex = new THREE.Texture(img);
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      tex.needsUpdate = true;
      dynTexCache[k] = { tex: tex, used: ++dynTick, key: key, z: z, x: x, y: y };
      dynCacheCount++;
      dynOk++;
      if (mesh.parent) {
        mesh.material.map = tex;
        mesh.material.needsUpdate = true;
        mesh.visible = true;
      }
      dynEvict();
    };
    img.onerror = function () {
      if (done) return;
      done = true;
      dynFail++;
      if (dynFail >= 8 && dynOk === 0) dynOffline = true;
    };
    img.src = dynTileUrl(key, z, x, y);
  }

  function makeDynMesh(key, z, tx, ty, span, wx, wz) {
    if (!dynGeo) dynGeo = new THREE.PlaneGeometry(1, 1);
    var mat = new THREE.MeshBasicMaterial({ color: key === 'road' ? 0xf0f4f8 : 0xffffff });
    var mesh = new THREE.Mesh(dynGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.scale.set(span, span, 1);
    mesh.position.set(wx, DYN_Y, wz);
    mesh.visible = false;
    dynGroup.add(mesh);
    dynLoadTexture(key, z, tx, ty, mesh);
    return mesh;
  }

  function dynClearMeshes() {
    if (!dynGroup) { dynMeshes = {}; return; }
    for (var k in dynMeshes) {
      var mesh = dynMeshes[k];
      dynGroup.remove(mesh);
      if (mesh.material) mesh.material.dispose();
    }
    dynMeshes = {};
  }

  function dynReset() {
    dynClearMeshes();
    dynSig = '';
    dynOk = 0; dynFail = 0; dynOffline = false;
    for (var k in dynTexCache) {
      if (dynTexCache[k].tex) dynTexCache[k].tex.dispose();
    }
    dynTexCache = {};
    dynCacheCount = 0;
  }

  function updateDynamicLayer() {
    if (!activeBasemap) return;
    if (!dynGroup) {
      dynGroup = new THREE.Group();
      scene.add(dynGroup);
    }
    if (dynOffline || view.radius > DYN_MAX_RADIUS) {
      dynGroup.visible = false;
      if (Object.keys(dynMeshes).length) dynClearMeshes();
      dynSig = '';
      return;
    }
    dynGroup.visible = true;

    var z = pickDynZoom(view.radius);
    var q = Math.pow(2, z - 17);
    var cx = Math.round((view.target.x / Z17_TILE + CX17) * q - 0.5);
    var cy = Math.round((view.target.z / Z17_TILE + CY17) * q - 0.5);
    var sig = activeBasemap + '|' + z;
    if (sig !== dynSig) {
      dynClearMeshes();
      dynSig = sig;
    }
    dynCurZ = z;

    var span = dynTileSpan(z), half = (DYN_GRID - 1) / 2;
    var need = {};
    for (var iy = -half; iy <= half; iy++) {
      for (var ix = -half; ix <= half; ix++) {
        var tx = cx + ix, ty = cy + iy;
        var k = tx + '_' + ty;
        need[k] = 1;
        if (!dynMeshes[k]) {
          var w = dynWorld(tx, ty, z);
          dynMeshes[k] = makeDynMesh(activeBasemap, z, tx, ty, span, w.x, w.z);
        }
      }
    }
    for (var m in dynMeshes) {
      if (!need[m]) {
        var mesh = dynMeshes[m];
        dynGroup.remove(mesh);
        if (mesh.material) mesh.material.dispose();
        delete dynMeshes[m];
      }
    }
  }

  function dynActive() {
    return !!(dynGroup && dynGroup.visible && dynOk > 0);
  }

  function updateMapVisibility() {
    if (!activeBasemap) return;
    updateDynamicLayer();
    var dynOn = dynActive();
    var useCore = !dynOn && view.radius < 3200 &&
      Math.abs(view.target.x) < 900 && Math.abs(view.target.z) < 900;
    if (useCore && !coreGroups[activeBasemap]) loadCore(activeBasemap);
    var core = coreGroups[activeBasemap];
    var base = mapGroups[activeBasemap];
    if (core) core.visible = !!useCore;
    if (base) base.visible = true;
    var other = activeBasemap === 'sat' ? 'road' : 'sat';
    if (coreGroups[other]) coreGroups[other].visible = false;
    if (mapGroups[other]) mapGroups[other].visible = false;
  }

  /* ---------------- 空域分界 ---------------- */
  function buildAirspace() {
    var half = DOMAIN / 2;
    [[120, 0x38bdf8, 0.22], [300, 0xf59e0b, 0.18]].forEach(function (cfg) {
      var y = cfg[0] * EXAG;
      var pts = [
        new THREE.Vector3(-half, y, -half), new THREE.Vector3(half, y, -half),
        new THREE.Vector3(half, y, half), new THREE.Vector3(-half, y, half),
        new THREE.Vector3(-half, y, -half)
      ];
      var line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: cfg[1], transparent: true, opacity: cfg[2] })
      );
      scene.add(line);
    });
  }

  /* ---------------- 30 层体渲染平面 ---------------- */
  function buildSlices() {
    var geo = new THREE.PlaneGeometry(DOMAIN, DOMAIN);
    for (var i = 0; i < LAYERS; i++) {
      var alt = i * LAYER_H + LAYER_H / 2;
      var mat = new THREE.ShaderMaterial({
        uniforms: {
          uHour: { value: 0 },
          uBaseDir: { value: 112 },
          uBaseSpeed: { value: 7.2 },
          uTurb: { value: 0.58 },
          uAlt: { value: alt },
          uQuant: { value: 0 },
          uSel: { value: 0 },
          uOpacity: { value: 1 }
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide
      });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = alt * EXAG;
      mesh.frustumCulled = false;
      scene.add(mesh);
      slices.push(mesh);
      sliceMat.push(mat);
    }
    applyMode();
  }

  /* ---------------- 体素层 ---------------- */
  function buildVoxelMesh() {
    var geo = new THREE.BoxGeometry(46, (LAYER_H - 1) * EXAG, 46);
    var mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.96 });
    voxelMaterial = mat;
    voxelMesh = new THREE.InstancedMesh(geo, mat, NX * NX);
    voxelMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(NX * NX * 3), 3);
    voxelMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    voxelMesh.frustumCulled = false;
    voxelMesh.visible = false;

    var dummy = new THREE.Object3D();
    var idx = 0;
    for (var i = 0; i < NX; i++) {
      for (var j = 0; j < NX; j++) {
        var x = -DOMAIN / 2 + (i + 0.5) * WF.CELL;
        var z = -DOMAIN / 2 + (j + 0.5) * WF.CELL;
        voxelCells.push({ x: x, z: z, i: i, j: j, idx: idx });
        dummy.position.set(x, selectedAlt * EXAG, z);
        dummy.updateMatrix();
        voxelMesh.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
    }
    voxelMesh.instanceMatrix.needsUpdate = true;
    scene.add(voxelMesh);
    updateVoxelColors();
  }

  function setVoxelAltitude(alt) {
    var dummy = new THREE.Object3D();
    for (var n = 0; n < voxelCells.length; n++) {
      var c = voxelCells[n];
      dummy.position.set(c.x, alt * EXAG, c.z);
      dummy.updateMatrix();
      voxelMesh.setMatrixAt(n, dummy.matrix);
    }
    voxelMesh.instanceMatrix.needsUpdate = true;
  }

  function updateVoxelColors() {
    if (!voxelMesh) return;
    var colors = voxelMesh.instanceColor.array;
    for (var n = 0; n < voxelCells.length; n++) {
      var c = voxelCells[n];
      var r = WF.riskAt(c.x, -c.z, selectedAlt, hour);
      var col = WF.riskColor(r);
      var k = 0.62 + 0.48 * r;
      colors[n * 3] = col[0] * k;
      colors[n * 3 + 1] = col[1] * k;
      colors[n * 3 + 2] = col[2] * k;
    }
    voxelMesh.instanceColor.needsUpdate = true;
  }

  /* ---------------- 风向箭头 ---------------- */
  function buildArrows() {
    var step = 12;                          // 每 12 个格点（600m）一个箭头
    var n1 = Math.floor(NX / step);
    arrowCount = n1 * n1;
    var geo = new THREE.ConeGeometry(22, 230, 5);
    geo.translate(0, 115, 0);
    var mat = new THREE.MeshBasicMaterial({
      color: 0x9fdcff, transparent: true, opacity: 0.30, depthWrite: false
    });
    arrowMesh = new THREE.InstancedMesh(geo, mat, arrowCount);
    arrowMesh.frustumCulled = false;
    scene.add(arrowMesh);
    updateArrows();
  }

  var _up = new THREE.Vector3(0, 1, 0);
  var _dir = new THREE.Vector3();
  var _quat = new THREE.Quaternion();
  function updateArrows() {
    if (!arrowMesh) return;
    var dummy = new THREE.Object3D();
    var step = 12;
    var idx = 0;
    var half = DOMAIN / 2;
    for (var i = 0; i < NX; i += step) {
      for (var j = 0; j < NX; j += step) {
        var x = -half + (i + 0.5) * WF.CELL;
        var z = -half + (j + 0.5) * WF.CELL;
        var s = WF.sample(x, -z, selectedAlt, hour);
        _dir.set(s.u, 0, -s.v).normalize();
        _quat.setFromUnitVectors(_up, _dir);
        dummy.position.set(x, selectedAlt * EXAG, z);
        dummy.quaternion.copy(_quat);
        var sc = 0.55 + Math.min(1.0, s.speed / 16) * 0.85;
        dummy.scale.set(0.85, sc, 0.85);
        dummy.updateMatrix();
        arrowMesh.setMatrixAt(idx++, dummy.matrix);
      }
    }
    arrowMesh.count = idx;
    arrowMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------------- 流场粒子 ---------------- */
  function makeDotTexture() {
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var ctx = c.getContext('2d');
    var grd = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(230,252,255,1)');
    grd.addColorStop(0.35, 'rgba(125,211,252,.6)');
    grd.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  function buildParticles() {
    particlePos = new Float32Array(particleN * 3);
    particleColor = new Float32Array(particleN * 3);
    particleAlt = new Float32Array(particleN);
    for (var i = 0; i < particleN; i++) {
      particlePos[i * 3] = (Math.random() - 0.5) * DOMAIN * 1.02;
      particleAlt[i] = 6 + Math.random() * 292;
      particlePos[i * 3 + 1] = particleAlt[i] * EXAG;
      particlePos[i * 3 + 2] = (Math.random() - 0.5) * DOMAIN * 1.02;
      particleColor[i * 3] = 0.55;
      particleColor[i * 3 + 1] = 0.86;
      particleColor[i * 3 + 2] = 1.0;
    }
    particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePos, 3));
    particleGeo.setAttribute('color', new THREE.BufferAttribute(particleColor, 3));
    particles = new THREE.Points(particleGeo, new THREE.PointsMaterial({
      size: 46, map: makeDotTexture(), transparent: true, opacity: 0.72,
      vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true
    }));
    particles.frustumCulled = false;
    scene.add(particles);
  }

  function updateParticles(dt) {
    if (!showParticles) return;
    var scale = 60;
    var half = DOMAIN / 2;
    for (var i = 0; i < particleN; i++) {
      var i3 = i * 3;
      var x = particlePos[i3], alt = particleAlt[i], z = particlePos[i3 + 2];
      var s = WF.sample(x, -z, alt, hour);
      particlePos[i3] = x + s.u * scale * dt;
      alt = alt + s.w * scale * dt * 0.5;
      particlePos[i3 + 2] = z - s.v * scale * dt;
      if (alt < 4 || alt > 300) alt = 6 + Math.random() * 290;
      particleAlt[i] = alt;
      particlePos[i3 + 1] = alt * EXAG;
      if (Math.abs(particlePos[i3]) > half || Math.abs(particlePos[i3 + 2]) > half) {
        particlePos[i3] = (Math.random() - 0.5) * DOMAIN * 1.02;
        particleAlt[i] = 6 + Math.random() * 292;
        particlePos[i3 + 1] = particleAlt[i] * EXAG;
        particlePos[i3 + 2] = (Math.random() - 0.5) * DOMAIN * 1.02;
      }
    }
    particleGeo.attributes.position.needsUpdate = true;
    if (!updateParticles._t || clock.elapsedTime - updateParticles._t > 0.35) {
      updateParticles._t = clock.elapsedTime;
      for (var k = 0; k < particleN; k++) {
        var kx = particlePos[k * 3], ky = particleAlt[k], kz = particlePos[k * 3 + 2];
        var r = WF.riskAt(kx, -kz, ky, hour);
        var c = WF.riskColor(r);
        particleColor[k * 3] = c[0] * 0.85 + 0.15;
        particleColor[k * 3 + 1] = c[1] * 0.85 + 0.15;
        particleColor[k * 3 + 2] = c[2] * 0.85 + 0.15;
      }
      particleGeo.attributes.color.needsUpdate = true;
    }
  }

  /* ---------------- 场景标签 ---------------- */
  var LAT0 = 30.657, LON0 = 104.0625;
  var M_PER_LAT = 110900, M_PER_LON = 95740;

  function buildLabels() {
    var defs = [
      { text: '天府广场', lat: 30.6570, lon: 104.0625, y: 18, cls: 'city', rank: 1, oy: 12 },
      { text: '春熙路', lat: 30.6560, lon: 104.0810, y: 16, cls: '', rank: 2, ox: -18, oy: 4 },
      { text: '太古里', lat: 30.6530, lon: 104.0820, y: 16, cls: '', rank: 3, ox: 26, oy: 18 },
      { text: '大慈寺', lat: 30.6570, lon: 104.0830, y: 16, cls: '', rank: 3, ox: 40, oy: -8 },
      { text: '人民公园', lat: 30.6590, lon: 104.0555, y: 16, cls: '', rank: 2, oy: -16 },
      { text: '宽窄巷子', lat: 30.6690, lon: 104.0530, y: 16, cls: '', rank: 3 },
      { text: '锦里', lat: 30.6460, lon: 104.0470, y: 16, cls: '', rank: 3 },
      { text: '武侯祠', lat: 30.6480, lon: 104.0480, y: 16, cls: '', rank: 3 },
      { text: '九眼桥', lat: 30.6410, lon: 104.0900, y: 16, cls: '', rank: 3 },
      { text: '四川大学', lat: 30.6300, lon: 104.0830, y: 16, cls: '', rank: 3 },
      { text: '东郊记忆', lat: 30.6620, lon: 104.1300, y: 16, cls: '', rank: 2 },
      { text: '成都东站', lat: 30.6290, lon: 104.1410, y: 16, cls: '', rank: 1 },
      { text: '火车北站', lat: 30.6960, lon: 104.0730, y: 16, cls: '', rank: 1 },
      { text: '成都南站', lat: 30.6060, lon: 104.0700, y: 16, cls: '', rank: 1 },
      { text: '环球中心', lat: 30.5750, lon: 104.0640, y: 16, cls: '', rank: 1 },
      { text: '金融城', lat: 30.5850, lon: 104.0610, y: 16, cls: '', rank: 2, ox: -10, oy: -14 },
      { text: '成都市政府', lat: 30.5790, lon: 104.0660, y: 16, cls: '', rank: 2, ox: 16, oy: 12 },
      { text: '桂溪生态公园', lat: 30.5680, lon: 104.0680, y: 16, cls: '', rank: 3 },
      { text: '天府软件园', lat: 30.5480, lon: 104.0630, y: 16, cls: '', rank: 2 },
      { text: '大熊猫基地', lat: 30.7350, lon: 104.1450, y: 16, cls: '', rank: 2 },
      { text: '成都西站', lat: 30.6760, lon: 103.9700, y: 16, cls: '', rank: 2 },
      { text: '双流机场', lat: 30.5785, lon: 103.9471, y: 16, cls: '', rank: 1 },
      { text: 'W 空域 · 0–120 m', x: -9400, z: -9400, y: 128, cls: 'layer', rank: 0 },
      { text: 'G 空域 · 120–300 m', x: -9400, z: -9400, y: 308, cls: 'layer b', rank: 0 }
    ];
    defs.forEach(function (d) {
      var el = document.createElement('div');
      el.className = 'scene-label ' + (d.cls || '');
      el.textContent = d.text;
      labelsEl.appendChild(el);
      var x = d.x !== undefined ? d.x : (d.lon - LON0) * M_PER_LON;
      var z = d.z !== undefined ? d.z : -(d.lat - LAT0) * M_PER_LAT;
      labels.push({ el: el, pos: new THREE.Vector3(x, d.y * EXAG, z), rank: d.rank, ox: d.ox || 0, oy: d.oy || 0 });
    });

    pickLabelEl = document.createElement('div');
    pickLabelEl.className = 'scene-label pick hidden';
    labelsEl.appendChild(pickLabelEl);
  }

  var _v = new THREE.Vector3();
  function projectToScreen(pos) {
    _v.copy(pos).project(camera);
    return {
      x: (_v.x * 0.5 + 0.5) * canvasEl.clientWidth,
      y: (-_v.y * 0.5 + 0.5) * canvasEl.clientHeight,
      visible: _v.z < 1 && _v.x > -1.1 && _v.x < 1.1 && _v.y > -1.1 && _v.y < 1.1
    };
  }

  function updateLabels() {
    var r = view.radius;
    labels.forEach(function (l) {
      var show = l.rank === 0 || l.rank === 1 ||
        (l.rank === 2 && r <= 27000) || (l.rank === 3 && r <= 17000);
      if (!show) { l.el.style.display = 'none'; return; }
      var p = projectToScreen(l.pos);
      if (!p.visible) { l.el.style.display = 'none'; return; }
      l.el.style.display = 'block';
      l.el.style.left = (p.x + l.ox).toFixed(1) + 'px';
      l.el.style.top = (p.y + l.oy).toFixed(1) + 'px';
    });
  }

  /* ---------------- 拾取光标 ---------------- */
  function buildCursor() {
    cursorGroup = new THREE.Group();
    var fill = new THREE.Mesh(
      new THREE.BoxGeometry(WF.CELL, LAYER_H * EXAG, WF.CELL),
      new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.14, depthWrite: false })
    );
    cursorGroup.add(fill);
    var edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(WF.CELL, LAYER_H * EXAG, WF.CELL)),
      new THREE.LineBasicMaterial({ color: 0xa8ecff, transparent: true, opacity: 0.95 })
    );
    cursorGroup.add(edges);
    cursorGroup.visible = false;
    scene.add(cursorGroup);

    var g = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)
    ]);
    cursorLine = new THREE.Line(g, new THREE.LineBasicMaterial({
      color: 0x67e8f9, transparent: true, opacity: 0.45
    }));
    cursorLine.visible = false;
    scene.add(cursorLine);
  }

  function setCursor(cell) {
    if (!cell) {
      cursorGroup.visible = false;
      cursorLine.visible = false;
      pickLabelEl.classList.add('hidden');
      return;
    }
    var z = -cell.z;
    cursorGroup.position.set(cell.x, cell.alt * EXAG, z);
    cursorGroup.visible = true;
    var pos = cursorLine.geometry.attributes.position;
    pos.setXYZ(0, cell.x, 0, z);
    pos.setXYZ(1, cell.x, cell.alt * EXAG, z);
    pos.needsUpdate = true;
    cursorLine.visible = true;
  }

  function setPickLabel(text) {
    if (!text) { pickLabelEl.classList.add('hidden'); return; }
    pickLabelEl.textContent = text;
    pickLabelEl.classList.remove('hidden');
  }

  /* ---------------- 交互 ---------------- */
  var raycaster = new THREE.Raycaster();
  var pickPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -selectedAlt);
  var ndc = new THREE.Vector2();
  var hitPoint = new THREE.Vector3();

  function pick(clientX, clientY) {
    var rect = canvasEl.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    pickPlane.constant = -selectedAlt * EXAG;
    if (!raycaster.ray.intersectPlane(pickPlane, hitPoint)) return;
    var x = hitPoint.x, zScene = hitPoint.z;
    if (Math.abs(x) > DOMAIN / 2 || Math.abs(zScene) > DOMAIN / 2) return;
    var cell = WF.cellOf(x, -zScene, selectedAlt);
    setCursor(cell);
    if (onPick) onPick(cell);
  }

  function bindEvents() {
    canvasEl.addEventListener('pointerdown', function (e) {
      pointer.down = true; pointer.button = e.button;
      pointer.x = e.clientX; pointer.y = e.clientY; pointer.moved = 0;
      canvasEl.setPointerCapture(e.pointerId);
      canvasEl.style.cursor = 'grabbing';
    });
    canvasEl.addEventListener('pointermove', function (e) {
      if (!pointer.down) return;
      var dx = e.clientX - pointer.x, dy = e.clientY - pointer.y;
      pointer.x = e.clientX; pointer.y = e.clientY;
      pointer.moved += Math.abs(dx) + Math.abs(dy);
      if (pointer.button === 2) {
        var right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
        var up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
        var scale = view.radius * 0.0026;
        view.tTarget.addScaledVector(right, -dx * scale);
        view.tTarget.addScaledVector(up, dy * scale);
        view.tTarget.y = WF.clamp(view.tTarget.y, 0, 300 * EXAG);
        view.tTarget.x = WF.clamp(view.tTarget.x, -15000, 15000);
        view.tTarget.z = WF.clamp(view.tTarget.z, -15000, 15000);
      } else {
        if (routeMode && routeTopView) return;
        view.tTheta -= dx * 0.005;
        view.tPhi = WF.clamp(view.tPhi - dy * 0.004, 0.18, 1.40);
      }
    });
    window.addEventListener('pointerup', function (e) {
      if (pointer.down && pointer.moved < 6 && pointer.button === 0 && e.target === canvasEl) {
        if (routeMode) {
          var gp = groundPick(e.clientX, e.clientY);
          if (gp && onGroundPick) onGroundPick(gp);
        } else {
          pick(e.clientX, e.clientY);
        }
      }
      pointer.down = false;
      if (canvasEl) canvasEl.style.cursor = 'grab';
    });
    canvasEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    canvasEl.addEventListener('wheel', function (e) {
      e.preventDefault();
      var oldR = view.tRadius;
      var newR = WF.clamp(oldR * (1 + e.deltaY * 0.0016), 600, 62000);

      // 以鼠标位置为锚点缩放，而不是始终围绕中心
      var rect = canvasEl.getBoundingClientRect();
      var ndcX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      var ndcY = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      var ray = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
      if (ray.y < -0.0001) {
        var dist = -camera.position.y / ray.y;
        if (dist > 0) {
          var hx = camera.position.x + ray.x * dist;
          var hz = camera.position.z + ray.z * dist;
          var k = 1 - newR / oldR;
          view.tTarget.x = WF.clamp(view.tTarget.x + (hx - view.tTarget.x) * k * 0.9, -15000, 15000);
          view.tTarget.z = WF.clamp(view.tTarget.z + (hz - view.tTarget.z) * k * 0.9, -15000, 15000);
        }
      }
      view.tRadius = newR;
    }, { passive: false });
    window.addEventListener('resize', resize);
    if (window.ResizeObserver) {
      new ResizeObserver(function () { resize(); }).observe(canvasEl.parentElement);
    }
  }

  function resize() {
    if (!renderer) return;
    var w = canvasEl.clientWidth || 1, h = canvasEl.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function resetView() {
    if (routeMode) return;
    view.tTheta = 0.72; view.tPhi = 0.92; view.tRadius = 21000;
    view.tTarget.set(0, 900, 0);
    view.auto = false;
  }

  function toggleAuto() {
    view.auto = !view.auto;
    return view.auto;
  }

  /* ---------------- 状态更新 ---------------- */
  function applyMode() {
    var isVoxel = mode === 'voxel';
    if (voxelMesh) voxelMesh.visible = isVoxel;
    if (volumeMesh) volumeMesh.visible = !isVoxel;
    slices.forEach(function (m) {
      m.visible = false;
    });
    if (!showAll) {
      var si = Math.round(selectedAlt / LAYER_H) - 1;
      slices.forEach(function (m, i) { m.visible = i === si && !isVoxel; });
    }
    if (isVoxel) setVoxelAltitude(selectedAlt);
    updateHighlight();
  }

  function updateHighlight() {
    slices.forEach(function (m, i) {
      var alt = i * LAYER_H + LAYER_H / 2;
      m.material.uniforms.uSel.value = Math.abs(alt - selectedAlt) < 1 ? 1 : 0;
    });
  }

  function setConfig(h) {
    hour = h;
    var p = WF.params(h);
    sliceMat.forEach(function (m) {
      m.uniforms.uHour.value = h;
      m.uniforms.uBaseDir.value = p.dir;
      m.uniforms.uBaseSpeed.value = p.speed10;
      m.uniforms.uTurb.value = p.turb;
    });
    wallMat.forEach(function (m) {
      m.uniforms.uHour.value = h;
      m.uniforms.uTurb.value = p.turb;
    });
    if (volumeMat) {
      volumeMat.uniforms.uHour.value = h;
      volumeMat.uniforms.uTurb.value = p.turb;
      volumeMat.uniforms.uBaseSpeed.value = p.speed10;
    }
    if (mode === 'voxel') updateVoxelColors();
    updateArrows();
  }

  function setTime(h) {
    hour = h;
    sliceMat.forEach(function (m) { m.uniforms.uHour.value = h; });
    wallMat.forEach(function (m) { m.uniforms.uHour.value = h; });
    if (volumeMat) volumeMat.uniforms.uHour.value = h;
  }

  function setMode(m) {
    mode = m;
    applyMode();
    if (m === 'voxel') updateVoxelColors();
  }

  function setShowAll(v) {
    showAll = v;
    applyMode();
  }

  function setSelectedAlt(alt) {
    selectedAlt = WF.clamp(alt, 10, 300);
    updateHighlight();
    if (mode === 'voxel') {
      setVoxelAltitude(selectedAlt);
      updateVoxelColors();
    }
    updateArrows();
    setCursor(null);
  }

  function setShowParticles(v) {
    showParticles = v;
    if (particles) particles.visible = v;
  }

  function setVolumeOpacity(v) {
    renderOpacity = WF.clamp(v, 0.05, 1);
    // 上限增强：滑杆 100% 对应较高的体积消光强度
    var strength = renderOpacity * 4.0;
    if (volumeMat) volumeMat.uniforms.uOpacity.value = strength;
    if (voxelMaterial) voxelMaterial.opacity = Math.max(0.15, renderOpacity);
    sliceMat.forEach(function (m) { m.uniforms.uOpacity.value = strength; });
    wallMat.forEach(function (m) { m.uniforms.uOpacity.value = strength; });
  }

  function setShowArrows(v) {
    showArrows = v;
    if (arrowMesh) arrowMesh.visible = v;
  }

  function disposeMapLayer(key) {
    var g = mapGroups[key];
    if (!g) return;
    g.traverse(function (o) {
      if (o.material) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
      if (o.geometry) o.geometry.dispose();
    });
    scene.remove(g);
    mapGroups[key] = null;
  }

  function setBasemap(key) {
    if (key !== 'sat' && key !== 'road') return false;
    if (!mapGroups[key] && !buildMapLayer(key)) return false;
    activeBasemap = key;
    dynReset();
    ['sat', 'road'].forEach(function (k) {
      if (mapGroups[k]) mapGroups[k].visible = k === key;
    });
    // 释放另一套底图纹理，控制显存占用
    var other = key === 'sat' ? 'road' : 'sat';
    setTimeout(function () {
      if (activeBasemap === key) disposeMapLayer(other);
    }, 3000);
    updateMapVisibility();
    return true;
  }

  function getBasemap() { return activeBasemap; }

  /* ---------------- 主循环 ---------------- */
  function animate() {
    requestAnimationFrame(animate);
    var dt = Math.min(clock.getDelta(), 0.08);
    var t = clock.elapsedTime;

    if (view.auto) view.tTheta += dt * 0.05;
    view.theta += (view.tTheta - view.theta) * Math.min(1, dt * 6);
    view.phi += (view.tPhi - view.phi) * Math.min(1, dt * 6);
    view.radius += (view.tRadius - view.radius) * Math.min(1, dt * 5);
    view.target.lerp(view.tTarget, Math.min(1, dt * 5));

    // 拉近时视点逐渐贴近地面，便于查看街区细节
    var focusY = view.target.y * WF.clamp((view.radius - 900) / 2300, 0, 1);
    camera.position.set(
      view.target.x + view.radius * Math.sin(view.phi) * Math.sin(view.theta),
      focusY + view.radius * Math.cos(view.phi),
      view.target.z + view.radius * Math.sin(view.phi) * Math.cos(view.theta)
    );
    camera.lookAt(view.target.x, focusY, view.target.z);
    updateMapVisibility();
    updateRouteMarkers();

    voxelClock += dt;
    if (slices.length) {
      var pulse = 0.94 + 0.06 * Math.sin(t * 1.2);
      slices.forEach(function (m) {
        m.material.uniforms.uOpacity.value = (showAll ? 1 : 6) * pulse;
      });
    }

    updateParticles(dt);

    if (pickLabelEl && !pickLabelEl.classList.contains('hidden')) {
      var p = projectToScreen(cursorGroup.position.clone().add(new THREE.Vector3(0, 46 * EXAG, 0)));
      if (p.visible) {
        pickLabelEl.style.left = p.x.toFixed(1) + 'px';
        pickLabelEl.style.top = p.y.toFixed(1) + 'px';
      }
    }

    updateLabels();
    renderer.render(scene, camera);
  }

  /* ---------------- 航线规划 ---------------- */
  var routeMode = false;
  var routeTopView = true;
  var routeGroup = null;
  var routeSaved = null;
  var routeMarkers = [];
  var routeCurtain = null;
  var routeLastPoints = [];
  var onGroundPick = null;

  function clearRouteOverlay() {
    routeMarkers = [];
    routeCurtain = null;
    if (!routeGroup) return;
    for (var i = routeGroup.children.length - 1; i >= 0; i--) {
      var c = routeGroup.children[i];
      routeGroup.remove(c);
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    }
  }

  function groundPick(clientX, clientY) {
    var rect = canvasEl.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    var plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    if (!raycaster.ray.intersectPlane(plane, hitPoint)) return null;
    if (Math.abs(hitPoint.x) > DOMAIN / 2 || Math.abs(hitPoint.z) > DOMAIN / 2) return null;
    return { east: hitPoint.x, north: -hitPoint.z };
  }

  function setRouteMode(on) {
    if (routeMode === on) return;
    routeMode = on;
    if (on) {
      routeTopView = true;
      routeSaved = {
        theta: view.tTheta, phi: view.tPhi, radius: view.tRadius,
        x: view.tTarget.x, y: view.tTarget.y, z: view.tTarget.z
      };
      view.tTheta = 0;
      view.tPhi = 0.06;
      view.tRadius = 25000;
      view.tTarget.set(0, 0, 0);
      view.target.set(0, 0, 0);
      if (volumeMesh) volumeMesh.visible = false;
      if (voxelMesh) voxelMesh.visible = false;
      if (arrowMesh) arrowMesh.visible = false;
      if (particles) particles.visible = false;
      if (cursorGroup) cursorGroup.visible = false;
      setPickLabel('');
    } else {
      clearRouteOverlay();
      if (routeSaved) {
        view.tTheta = routeSaved.theta;
        view.tPhi = routeSaved.phi;
        view.tRadius = routeSaved.radius;
        view.tTarget.set(routeSaved.x, routeSaved.y, routeSaved.z);
        view.target.copy(view.tTarget);
      }
      applyMode();
      setShowParticles(showParticles);
      setShowArrows(showArrows);
      setSelectedAlt(selectedAlt);
    }
  }

  function setRouteOverlay(points, samples) {
    if (!routeGroup) {
      routeGroup = new THREE.Group();
      routeGroup.position.y = 6;
      scene.add(routeGroup);
    }
    clearRouteOverlay();
    points = points || [];

    if (points.length > 1) {
      var pts = points.map(function (p) { return new THREE.Vector3(p.east, 0, -p.north); });
      var lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      var lineMat = new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.95 });
      routeGroup.add(new THREE.Line(lineGeo, lineMat));
    }

    points.forEach(function (p, i) {
      var isStart = i === 0;
      var isEnd = i === points.length - 1 && points.length > 1;
      var color = isStart ? 0x22c55e : (isEnd ? 0xf97316 : 0x38bdf8);
      var ring = new THREE.Mesh(
        new THREE.RingGeometry(0.72, 1, 32),
        new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(p.east, 1, -p.north);
      ring.userData.px = 8;
      routeMarkers.push(ring);
      routeGroup.add(ring);
      var dot = new THREE.Mesh(
        new THREE.CircleGeometry(0.42, 24),
        new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.95, depthWrite: false })
      );
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(p.east, 2, -p.north);
      dot.userData.px = 4;
      routeMarkers.push(dot);
      routeGroup.add(dot);
    });

    if (samples && samples.length > 1) {
      // 2D 平面模式只画一条按风险着色的细线，避免出现大面积矩形色块
      var lpos = [], lcol = [];
      var tmp = new THREE.Color();
      samples.forEach(function (s) {
        lpos.push(s.east, 3, -s.north);
        tmp.set(WF.cssColor(s.risk));
        lcol.push(tmp.r, tmp.g, tmp.b);
      });
      var lgeo = new THREE.BufferGeometry();
      lgeo.setAttribute('position', new THREE.Float32BufferAttribute(lpos, 3));
      lgeo.setAttribute('color', new THREE.Float32BufferAttribute(lcol, 3));
      routeGroup.add(new THREE.Line(lgeo, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.98
      })));

      // 立体风险幕墙：沿航线、按高度分层的彩色竖直切面
      if (samples[0].risk30 != null) {
        var cPos = [], cCol = [];
        var ct = new THREE.Color();
        for (var si = 0; si < samples.length - 1; si++) {
          var sa = samples[si], sb = samples[si + 1];
          for (var alt = 30; alt <= 300; alt += 30) {
            var ra = sa['risk' + alt] != null ? sa['risk' + alt] : sa.risk;
            var rb = sb['risk' + alt] != null ? sb['risk' + alt] : sb.risk;
            var raB = alt > 30 && sa['risk' + (alt - 30)] != null ? sa['risk' + (alt - 30)] : ra;
            var rbB = alt > 30 && sb['risk' + (alt - 30)] != null ? sb['risk' + (alt - 30)] : rb;
            var y0 = (alt - 30) * EXAG, y1 = alt * EXAG;
            var ax2 = sa.east, az2 = -sa.north, bx2 = sb.east, bz2 = -sb.north;
            cPos.push(ax2, y0, az2, bx2, y0, bz2, bx2, y1, bz2);
            cPos.push(ax2, y0, az2, bx2, y1, bz2, ax2, y1, az2);
            ct.set(WF.cssColor(raB)); var aBr = ct.r, aBg = ct.g, aBb = ct.b;
            ct.set(WF.cssColor(rbB)); var bBr = ct.r, bBg = ct.g, bBb = ct.b;
            ct.set(WF.cssColor(ra)); var aTr = ct.r, aTg = ct.g, aTb = ct.b;
            ct.set(WF.cssColor(rb)); var bTr = ct.r, bTg = ct.g, bTb = ct.b;
            cCol.push(
              aBr, aBg, aBb, bBr, bBg, bBb, bTr, bTg, bTb,
              aBr, aBg, aBb, bTr, bTg, bTb, aTr, aTg, aTb
            );
          }
        }
        var cGeo = new THREE.BufferGeometry();
        cGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
        cGeo.setAttribute('color', new THREE.Float32BufferAttribute(cCol, 3));
        var cMat = new THREE.MeshBasicMaterial({
          vertexColors: true, transparent: true, opacity: 0.92,
          side: THREE.DoubleSide, depthWrite: false
        });
        routeCurtain = new THREE.Mesh(cGeo, cMat);
        routeCurtain.visible = !routeTopView;
        routeGroup.add(routeCurtain);
      }
    }
    routeLastPoints = points.slice();
  }

  function updateRouteMarkers() {
    if (!routeMode || !routeMarkers.length) return;
    var h = canvasEl.clientHeight || 1;
    var k = 2 * Math.tan(camera.fov * Math.PI / 360) / h;
    var v = new THREE.Vector3();
    for (var i = 0; i < routeMarkers.length; i++) {
      var m = routeMarkers[i];
      m.getWorldPosition(v);
      var s = m.userData.px * k * camera.position.distanceTo(v);
      m.scale.setScalar(Math.max(0.01, s));
    }
  }

  function frameRoute(points) {
    routeTopView = false;
    points = points || routeLastPoints;
    if (!points.length) return;
    var minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    points.forEach(function (p) {
      minE = Math.min(minE, p.east); maxE = Math.max(maxE, p.east);
      minN = Math.min(minN, p.north); maxN = Math.max(maxN, p.north);
    });
    var cx = (minE + maxE) / 2, cn = (minN + maxN) / 2;
    var span = Math.max(maxE - minE, maxN - minN, 1500);
    view.tTarget.set(cx, 650, -cn);
    // 尽量拉近到动态高清瓦片生效的范围内，保证航线区域清晰
    view.tRadius = WF.clamp(span * 0.7 + 1200, 2600, 16000);
    view.tTheta = 0.72;
    view.tPhi = 1.02;
    if (routeCurtain) routeCurtain.visible = true;
  }

  function setRouteView(mode) {
    if (mode === '2d') {
      routeTopView = true;
      view.tTheta = 0;
      view.tPhi = 0.06;
      if (routeLastPoints && routeLastPoints.length) {
        var minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
        routeLastPoints.forEach(function (p) {
          minE = Math.min(minE, p.east); maxE = Math.max(maxE, p.east);
          minN = Math.min(minN, p.north); maxN = Math.max(maxN, p.north);
        });
        var span = Math.max(maxE - minE, maxN - minN, 800);
        view.tTarget.set((minE + maxE) / 2, 0, -(minN + maxN) / 2);
        view.tRadius = WF.clamp(span * 1.8 + 1800, 3600, 18000);
      } else {
        view.tRadius = 25000;
        view.tTarget.set(0, 0, 0);
      }
      if (routeCurtain) routeCurtain.visible = false;
    } else {
      frameRoute(routeLastPoints);
    }
  }

  global.Scene3D = {
    init: init,
    setConfig: setConfig,
    setTime: setTime,
    setMode: setMode,
    setShowAll: setShowAll,
    setSelectedAlt: setSelectedAlt,
    setShowParticles: setShowParticles,
    setVolumeOpacity: setVolumeOpacity,
    setShowArrows: setShowArrows,
    setBasemap: setBasemap,
    getBasemap: getBasemap,
    setRouteMode: setRouteMode,
    setRouteOverlay: setRouteOverlay,
    setRouteView: setRouteView,
    frameRoute: frameRoute,
    clearRoute: clearRouteOverlay,
    set onGroundPick(fn) { onGroundPick = fn; },
    hasBasemap: function (key) { return !!mapGroups[key]; },
    set onMapReady(fn) { onMapReady = fn; },
    setPickLabel: setPickLabel,
    setCursor: setCursor,
    resetView: resetView,
    toggleAuto: toggleAuto,
    resize: resize,
    set onPick(fn) { onPick = fn; }
  };
})(window);
