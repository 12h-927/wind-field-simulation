/* =========================================================
 *  model.js — 成都低空三维风场数学模型
 *  网格：20km × 20km，水平 50m，垂直 0–300m 每 10m（30 层）
 *  所有立方体格点均按连续风场函数求值
 * ========================================================= */
(function (global) {
  'use strict';

  var DOMAIN = 20000;
  var CELL = 50;
  var LAYER_H = 10;
  var LAYERS = 30;
  var TOP = 300;
  var NX = DOMAIN / CELL;      // 400
  var NZ = NX;                 // 400

  var COLORMAP = [
    [0.00, [ 43, 108, 255]],
    [0.26, [  6, 182, 212]],
    [0.46, [ 34, 197,  94]],
    [0.68, [250, 204,  21]],
    [0.84, [249, 115,  22]],
    [1.00, [239,  68,  68]]
  ];

  var LEVELS = [
    { key: 'blue',   name: '蓝色预警', color: '#3b82f6', min: 0.00, max: 0.35, desc: '低风险' },
    { key: 'green',  name: '绿色预警', color: '#22c55e', min: 0.35, max: 0.55, desc: '一般风险' },
    { key: 'orange', name: '橙色预警', color: '#f59e0b', min: 0.55, max: 0.78, desc: '较高风险' },
    { key: 'red',    name: '红色预警', color: '#ef4444', min: 0.78, max: 1.01, desc: '高风险' }
  ];

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ---------------- 时变背景风（随北京时间连续演变） ---------------- */
  function params(hour) {
    var t = hour;
    var day = t / 24 * Math.PI * 2;
    return {
      t: t,
      dir: 132 + 34 * Math.sin(day - 1.85) + 5 * Math.sin(t * 1.7 + 0.4),
      speed10: 6.4 + 2.3 * Math.sin(day - 1.15) + 0.5 * Math.sin(t * 1.9 + 1.2),
      turb: clamp(0.54 + 0.13 * Math.sin(day - 1.6) + 0.03 * Math.sin(t * 2.3), 0.28, 0.82)
    };
  }

  /* ---------------- 连续湍流场 ---------------- */
  function noise(u, v, h, t) {
    return 0.42 * Math.sin(u * 11.0 + t * 1.2) * Math.cos(v * 9.0 - t * 0.9)
         + 0.23 * Math.sin((u + v) * 17.0 + h * 6.0 + t * 1.7)
         + 0.15 * Math.cos(v * 23.0 - u * 8.0 - t * 2.2 + h * 9.0)
         + 0.12 * Math.sin(u * 37.0 + v * 31.0 + h * 18.0 + t * 2.9) * Math.cos(v * 27.0 - u * 23.0 - t * 1.9)
         + 0.08 * Math.cos(u * 61.0 - v * 53.0 + h * 33.0 + t * 3.7);
  }

  function riskCore(u, v, h, p) {
    var warp = noise(u * 0.55 + 1.7, v * 0.55 - 0.9, 0.3, p.t * 0.25);
    var hp = 0.55 + 0.17 * warp;
    var hw = 0.27 + 0.025 * (1 - warp);
    var env = 0.30 + 0.70 * Math.exp(-Math.pow((h - hp) / hw, 2));
    var g1 = Math.exp(-(((u - 0.53) * (u - 0.53) + (v - 0.47) * (v - 0.47)) / 0.018));
    var g2 = Math.exp(-(((u - 0.25) * (u - 0.25) + (v - 0.61) * (v - 0.61)) / 0.010));
    var g3 = Math.exp(-(((u - 0.73) * (u - 0.73) + (v - 0.35) * (v - 0.35)) / 0.011));
    var n = noise(u, v, h, p.t);
    // 沿主导风向拉伸的湍流结构，避免规则条纹和圆形团块
    var ca = Math.cos(1.95), sa = Math.sin(1.95);
    var aa = u * ca + v * sa;
    var bb = -u * sa + v * ca;
    var low = noise(aa * 0.42 + 0.2, bb * 1.6 - 0.1, 0.25, p.t * 0.45);
    var gust = Math.pow(Math.abs(noise(aa * 1.1 + 4.0, bb * 3.8 - 2.0, 0.15, p.t * 0.8)), 2) * env;
    var baseVar = 0.03 + 0.06 * (0.5 + 0.5 * low);
    var r = baseVar
          + (0.75 * p.turb + 0.05) * (0.25 + 0.75 * Math.abs(n)) * env
          + 0.55 * g1 * env + 0.40 * g2 * env + 0.34 * g3 * env
          + 0.26 * gust + 0.08 * Math.max(0, n);
    return clamp(r, 0, 1);
  }

  /* ---------------- 单点风场 ---------------- */
  function sample(xEast, zNorth, alt, hour) {
    var p = params(hour);
    var x = clamp(xEast, -DOMAIN / 2, DOMAIN / 2 - 1e-6);
    var z = clamp(zNorth, -DOMAIN / 2, DOMAIN / 2 - 1e-6);
    var u = x / DOMAIN + 0.5, v = z / DOMAIN + 0.5;
    var h = clamp(alt, 0, TOP) / TOP;

    var risk = riskCore(u, v, h, p);
    var n = noise(u, v, h, p.t);
    var prof = Math.log(1 + Math.max(alt, 0.6) / 1.2) / Math.log(1 + 10 / 1.2);

    var dir = p.dir + 9 * Math.sin(v * 5.5 + p.t * 0.6) + 6 * Math.cos(u * 6.2 - p.t * 0.4) + 14 * h;
    dir = ((dir % 360) + 360) % 360;

    var speed = p.speed10 * prof;
    var rad = dir * Math.PI / 180;

    return {
      speed: Math.max(0, speed),
      dir: dir,
      u: -speed * Math.sin(rad),      // 东向分量
      v: -speed * Math.cos(rad),      // 北向分量
      w: 0.35 * n * (0.5 + risk),     // 垂直速度
      risk: risk,
      turb: 8 + 40 * risk + 10 * Math.abs(n)
    };
  }

  function riskAt(x, z, alt, hour) {
    var p = params(hour);
    var u = clamp(x, -DOMAIN / 2, DOMAIN / 2 - 1e-6) / DOMAIN + 0.5;
    var v = clamp(z, -DOMAIN / 2, DOMAIN / 2 - 1e-6) / DOMAIN + 0.5;
    return riskCore(u, v, clamp(alt, 0, TOP) / TOP, p);
  }

  /* ---------------- 颜色 ---------------- */
  function riskColor(t) {
    t = clamp(t, 0, 1);
    for (var i = 1; i < COLORMAP.length; i++) {
      if (t <= COLORMAP[i][0]) {
        var a = COLORMAP[i - 1], b = COLORMAP[i];
        var k = (t - a[0]) / (b[0] - a[0]);
        return [lerp(a[1][0], b[1][0], k) / 255, lerp(a[1][1], b[1][1], k) / 255, lerp(a[1][2], b[1][2], k) / 255];
      }
    }
    return [1, 0.267, 0.267];
  }

  function cssColor(t) {
    var c = riskColor(t);
    return 'rgb(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ')';
  }

  function classify(r) {
    for (var i = LEVELS.length - 1; i >= 0; i--) if (r >= LEVELS[i].min) return LEVELS[i];
    return LEVELS[0];
  }

  /* ---------------- 区域统计 ---------------- */
  function stats(hour) {
    var nGrid = 32;
    var p = params(hour);
    var layerStats = [];
    var sumW = 0, maxW = 0, sumU = 0, sumV = 0, sumT = 0;
    var counts = { blue: 0, green: 0, orange: 0, red: 0 };
    var total = 0;

    for (var L = 0; L < LAYERS; L++) {
      var alt = L * LAYER_H + LAYER_H / 2;
      var sw = 0, mw = 0, sr = 0, su = 0, sv = 0;
      for (var i = 0; i < nGrid; i++) {
        for (var j = 0; j < nGrid; j++) {
          var x = ((i + 0.5) / nGrid - 0.5) * DOMAIN;
          var z = ((j + 0.5) / nGrid - 0.5) * DOMAIN;
          var w = sample(x, z, alt, hour);
          sw += w.speed; sr += w.risk; su += w.u; sv += w.v; sumT += w.turb;
          if (w.speed > mw) mw = w.speed;
          if (w.speed > maxW) maxW = w.speed;
          counts[classify(w.risk).key]++;
          total++;
        }
      }
      var cnt = nGrid * nGrid;
      layerStats.push({
        alt: alt,
        meanWind: sw / cnt,
        maxWind: mw,
        risk: sr / cnt,
        level: classify(sr / cnt),
        dir: ((Math.atan2(-su / cnt, -sv / cnt) * 180 / Math.PI) + 360) % 360
      });
      sumW += sw; sumU += su; sumV += sv;
    }

    var cov = {};
    for (var k in counts) cov[k] = counts[k] / total;

    var level;
    if (cov.red >= 0.02) level = LEVELS[3];
    else if (cov.orange >= 0.06) level = LEVELS[2];
    else if (cov.green >= 0.20) level = LEVELS[1];
    else level = LEVELS[0];

    var meanDir = ((Math.atan2(-sumU, -sumV) * 180 / Math.PI) + 360) % 360;

    return {
      meanWind: sumW / total,
      maxWind: maxW,
      meanDir: meanDir,
      turb: sumT / total,
      counts: cov,
      highTurb: cov.orange + cov.red,
      level: level,
      layers: layerStats,
      params: p
    };
  }

  /* ---------------- 风廓线 ---------------- */
  function profile(x, z, hour) {
    var arr = [];
    for (var L = 0; L < LAYERS; L++) {
      var alt = L * LAYER_H + LAYER_H / 2;
      var w = sample(x, z, alt, hour);
      arr.push({ alt: alt, speed: w.speed, risk: w.risk, dir: w.dir });
    }
    return arr;
  }

  /* ---------------- 立方体网格 ---------------- */
  function cellOf(x, z, alt) {
    var i = clamp(Math.floor((x + DOMAIN / 2) / CELL), 0, NX - 1);
    var j = clamp(Math.floor((z + DOMAIN / 2) / CELL), 0, NZ - 1);
    var L = clamp(Math.floor((alt - 1) / LAYER_H), 0, LAYERS - 1);
    return {
      i: i, j: j, layer: L,
      x: -DOMAIN / 2 + (i + 0.5) * CELL,
      z: -DOMAIN / 2 + (j + 0.5) * CELL,
      alt: (L + 1) * LAYER_H
    };
  }

  /* ---------------- 时间 ---------------- */
  function clockLabel(hour) {
    var total = ((hour % 24) + 24) % 24 * 60;
    var h = Math.floor(total / 60), m = Math.round(total % 60);
    if (m === 60) { m = 0; h = (h + 1) % 24; }
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function dirText(deg) {
    var dirs = ['北', '东北偏北', '东北', '东北偏东', '东', '东南偏东', '东南', '东南偏南',
                '南', '西南偏南', '西南', '西南偏西', '西', '西北偏西', '西北', '西北偏北'];
    var idx = Math.round(((deg % 360) + 360) % 360 / 22.5) % 16;
    return dirs[idx];
  }
  function dirCode(deg) {
    var codes = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return codes[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  }

  global.WF = {
    DOMAIN: DOMAIN, CELL: CELL, LAYER_H: LAYER_H, LAYERS: LAYERS, TOP: TOP, NX: NX, NZ: NZ,
    LEVELS: LEVELS,
    params: params,
    riskAt: riskAt, riskColor: riskColor, cssColor: cssColor,
    sample: sample, classify: classify, stats: stats, profile: profile, cellOf: cellOf,
    clockLabel: clockLabel, dirText: dirText, dirCode: dirCode,
    clamp: clamp, lerp: lerp
  };
})(window);
