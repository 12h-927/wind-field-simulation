/* =========================================================
 *  app.js — 界面交互与实时数据绑定
 *  观测时间取北京时间，风场每 60 秒同步一次
 * ========================================================= */
(function () {
  'use strict';

  var WF = window.WF;
  var S = window.Scene3D;

  var $ = function (id) { return document.getElementById(id); };

  var ui = {
    clock: $('clock'),
    modeSeg: $('modeSeg'), altRange: $('altRange'),
    altVal: $('altVal'), layerTag: $('layerTag'),
    opacityRange: $('opacityRange'), opacityVal: $('opacityVal'),
    showParticles: $('showParticles'), showArrows: $('showArrows'),
    layerTable: $('layerTable'),
    kpiMean: $('kpiMean'), kpiMax: $('kpiMax'), kpiDir: $('kpiDir'), kpiTurb: $('kpiTurb'),
    kpiDirText: $('kpiDirText'), kpiGust: $('kpiGust'), statTime: $('statTime'),
    warnBadge: $('warnBadge'), warnLevelText: $('warnLevelText'),
    warnReason: $('warnReason'), warnCov: $('warnCov'), warnLevels: $('warnLevels'),
    cellEmpty: $('cellEmpty'), cellInfo: $('cellInfo'),
    cellPos: $('cellPos'), cellAlt: $('cellAlt'), cellSpeed: $('cellSpeed'),
    cellDir: $('cellDir'), cellW: $('cellW'), cellTurb: $('cellTurb'),
    cellRiskLevel: $('cellRiskLevel'), cellRiskBar: $('cellRiskBar'), cellRiskVal: $('cellRiskVal'),
    profileChart: $('profileChart'), profilePos: $('profilePos'),
    hudLayer: $('hudLayer'), hudWind: $('hudWind'), hudGust: $('hudGust'),
    hudDir: $('hudDir'), hudTurb: $('hudTurb'),
    obsTime: $('obsTime'), nextUpdate: $('nextUpdate'),
    bandW: $('bandW'), bandG: $('bandG'),
    toast: $('toast'), basemapSeg: $('basemapSeg'),
    compassNeedle: $('compassNeedle'), viewHint: $('viewHint'),
    boot: $('boot')
  };

  var selectedAlt = 120;
  var mode = 'volume';
  var currentCell = null;
  var lastStats = null;
  var layerRows = [];
  var simHour = 0;
  var nextSyncAt = 0;
  var statsTimer = null;
  var bootHidden = false;

  /* ---------------- 北京时间 ---------------- */
  function beijingNow() {
    return new Date(Date.now() + 480 * 60000);
  }

  function hourOf(d) {
    return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function tickClock() {
    var d = beijingNow();
    var text = d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
      ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
    if (ui.clock) ui.clock.textContent = text;
    if (ui.obsTime) ui.obsTime.textContent = text;
    if (ui.statTime) ui.statTime.textContent = WF.clockLabel(hourOf(d));
    if (ui.nextUpdate) {
      ui.nextUpdate.textContent = Math.max(0, Math.round((nextSyncAt - Date.now()) / 1000)) + ' s';
    }
  }

  function syncWind() {
    simHour = hourOf(beijingNow());
    window.WF_HOUR = simHour;
    S.setConfig(simHour);
    recomputeStats();
    if (currentCell) renderCell(currentCell);
  }

  function scheduleSync() {
    var delay = 60000 - (Date.now() % 60000) + 120;
    nextSyncAt = Date.now() + delay;
    setTimeout(function () {
      syncWind();
      scheduleSync();
    }, delay);
  }

  /* ---------------- 高度层列表 ---------------- */
  function buildLayerTable() {
    for (var i = WF.LAYERS - 1; i >= 0; i--) {
      var alt = (i + 1) * WF.LAYER_H;
      var row = document.createElement('div');
      row.className = 'layer-row' + (alt === selectedAlt ? ' active' : '');
      row.dataset.alt = alt;
      row.innerHTML =
        '<span class="h">' + alt + '<em>m</em></span>' +
        '<span class="layer-bar"><i style="width:0%"></i></span>' +
        '<span class="v"><span class="dot"></span><b>0</b><i>m/s</i></span>';
      row.addEventListener('click', function () {
        var a = parseFloat(this.dataset.alt);
        selectAlt(a);
      });
      ui.layerTable.appendChild(row);
      layerRows.push({ el: row, alt: alt, bar: row.querySelector('.layer-bar i'), val: row.querySelector('.v b'), dot: row.querySelector('.dot') });
    }
  }

  function updateLayerTable(stats) {
    var maxMean = 1;
    stats.layers.forEach(function (l) { if (l.meanWind > maxMean) maxMean = l.meanWind; });
    layerRows.forEach(function (r) {
      var l = stats.layers[Math.round(r.alt / WF.LAYER_H) - 1];
      if (!l) return;
      r.bar.style.width = Math.min(100, l.meanWind / (maxMean * 1.05) * 100).toFixed(1) + '%';
      r.val.textContent = l.meanWind.toFixed(1);
      r.dot.style.background = l.level.color;
      r.dot.style.boxShadow = '0 0 5px ' + l.level.color;
      r.el.classList.toggle('active', Math.abs(r.alt - selectedAlt) < 0.1);
    });
  }

  /* ---------------- 预警 ---------------- */
  function buildWarnLevels() {
    ui.warnLevels.innerHTML = '';
    WF.LEVELS.forEach(function (lv) {
      var div = document.createElement('div');
      div.className = 'warn-level';
      div.dataset.level = lv.key;
      div.innerHTML =
        '<span class="lv-swatch" style="background:' + lv.color + ';box-shadow:0 0 6px ' + lv.color + '66"></span>' +
        '<span class="lv-name">' + lv.name + '</span>' +
        '<span class="lv-range">' + Math.round(lv.min * 100) + '–' + Math.round(lv.max * 100) + '</span>' +
        '<span class="lv-count">0.0%</span>';
      ui.warnLevels.appendChild(div);
    });
  }

  function updateWarning(stats) {
    var lv = stats.level;
    ui.warnBadge.dataset.level = lv.key;
    ui.warnLevelText.textContent = lv.name;
    ui.warnReason.textContent = '极大风速 ' + stats.maxWind.toFixed(1) + ' m/s';
    ui.warnCov.textContent = (stats.highTurb * 100).toFixed(1) + '%';

    var counts = { blue: stats.counts.blue, green: stats.counts.green, orange: stats.counts.orange, red: stats.counts.red };
    Array.prototype.forEach.call(ui.warnLevels.children, function (el) {
      var key = el.dataset.level;
      el.querySelector('.lv-count').textContent = (counts[key] * 100).toFixed(1) + '%';
      el.classList.toggle('on', key === lv.key);
    });
  }

  /* ---------------- KPI / HUD ---------------- */
  function updateKpi(stats) {
    ui.kpiMean.textContent = stats.meanWind.toFixed(1);
    ui.kpiMax.textContent = stats.maxWind.toFixed(1);
    ui.kpiDir.textContent = Math.round(stats.meanDir);
    ui.kpiTurb.textContent = (stats.highTurb * 100).toFixed(1);
    ui.kpiDirText.textContent = WF.dirText(stats.meanDir) + ' · ' + WF.dirCode(stats.meanDir);
    ui.kpiGust.textContent = '阵风因子 ' + (stats.maxWind / Math.max(0.1, stats.meanWind)).toFixed(2);
    ui.statTime.textContent = WF.clockLabel(simHour);

    var layerIdx = Math.round(selectedAlt / WF.LAYER_H) - 1;
    var layer = stats.layers[layerIdx] || stats.layers[0];
    ui.hudLayer.textContent = selectedAlt + ' m';
    ui.hudWind.textContent = layer.meanWind.toFixed(1) + ' m/s';
    ui.hudGust.textContent = layer.maxWind.toFixed(1) + ' m/s';
    ui.hudDir.textContent = Math.round(layer.dir) + '° ' + WF.dirCode(layer.dir);
    ui.hudTurb.textContent = Math.round(8 + 40 * layer.risk) + '%';

    ui.compassNeedle.style.transform = 'rotate(' + layer.dir.toFixed(1) + 'deg)';
    ui.bandW.classList.toggle('hot', selectedAlt <= 120);
    ui.bandG.classList.toggle('hot', selectedAlt > 120);
  }

  /* ---------------- 格点探测 ---------------- */
  function selectAlt(alt) {
    selectedAlt = alt;
    ui.altRange.value = alt;
    ui.altVal.textContent = alt + ' m';
    ui.hudLayer.textContent = alt + ' m';
    S.setSelectedAlt(alt);
    if (currentCell) {
      var c = WF.cellOf(currentCell.x, currentCell.z, alt);
      currentCell = c;
      S.setCursor(c);
      renderCell(c);
    }
    if (lastStats) {
      updateKpi(lastStats);
      updateLayerTable(lastStats);
    }
    updateProfile();
  }

  function onPick(cell) {
    currentCell = cell;
    renderCell(cell);
    ui.cellEmpty.classList.add('hidden');
    ui.cellInfo.classList.remove('hidden');
    updateProfile();
  }

  function renderCell(cell) {
    var s = WF.sample(cell.x, cell.z, cell.alt, simHour);
    var lv = WF.classify(s.risk);
    ui.cellPos.textContent = 'E ' + signedKm(cell.x) + ' km · N ' + signedKm(cell.z) + ' km';
    ui.cellAlt.textContent = cell.alt + ' m · 格点 ' + (cell.i + 1) + '-' + (cell.j + 1);
    ui.cellSpeed.textContent = s.speed.toFixed(1) + ' m/s';
    ui.cellDir.textContent = Math.round(s.dir) + '° ' + WF.dirCode(s.dir);
    ui.cellW.textContent = (s.w >= 0 ? '+' : '') + s.w.toFixed(2) + ' m/s';
    ui.cellTurb.textContent = s.turb.toFixed(0) + '%';
    ui.cellRiskLevel.textContent = lv.name.replace('预警', '');
    ui.cellRiskLevel.style.color = lv.color;
    ui.cellRiskBar.style.width = (s.risk * 100).toFixed(0) + '%';
    ui.cellRiskVal.textContent = s.risk.toFixed(2);
    ui.profilePos.textContent = 'E' + signedKm(cell.x) + ' N' + signedKm(cell.z);
    S.setPickLabel(s.speed.toFixed(1) + ' m/s · ' + WF.dirCode(s.dir) + ' · ' + lv.name.replace('预警', ''));
  }

  function signedKm(m) {
    var v = m / 1000;
    return (v >= 0 ? '+' : '') + v.toFixed(2);
  }

  /* ---------------- 风廓线图 ---------------- */
  function updateProfile() {
    var cv = ui.profileChart;
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);

    var padL = 44, padR = 20, padT = 16, padB = 30;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var maxSpeed = 20;

    var data = currentCell
      ? WF.profile(currentCell.x, currentCell.z, simHour)
      : WF.profile(0, 0, simHour);

    data.forEach(function (d) {
      var y = padT + plotH - (d.alt / WF.TOP) * plotH;
      var h = plotH / WF.LAYERS;
      var c = WF.riskColor(d.risk);
      ctx.fillStyle = 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',0.10)';
      ctx.fillRect(padL, y - h, plotW, h);
    });

    ctx.strokeStyle = 'rgba(148,163,184,.13)';
    ctx.fillStyle = '#5d7891';
    ctx.font = '10px Consolas, monospace';
    ctx.lineWidth = 1;
    for (var a = 0; a <= 300; a += 60) {
      var y = padT + plotH - (a / WF.TOP) * plotH;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(a, padL - 8, y + 3);
    }
    for (var v = 0; v <= maxSpeed; v += 5) {
      var x = padL + (v / maxSpeed) * plotW;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(v, x, H - 12);
    }
    ctx.fillStyle = '#4f6b84';
    ctx.textAlign = 'left';
    ctx.fillText('m/s', W - padR - 18, H - 12);

    var pts = data.map(function (d) {
      return [padL + Math.min(1, d.speed / maxSpeed) * plotW, padT + plotH - (d.alt / WF.TOP) * plotH];
    });
    var grad = ctx.createLinearGradient(0, padT, 0, H - padB);
    grad.addColorStop(0, 'rgba(56,189,248,.28)');
    grad.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], H - padB);
    pts.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
    ctx.lineTo(pts[pts.length - 1][0], H - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    pts.forEach(function (p, i) { i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    ctx.strokeStyle = '#67e8f9';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    var sy = padT + plotH - (selectedAlt / WF.TOP) * plotH;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.beginPath();
    ctx.moveTo(padL, sy);
    ctx.lineTo(W - padR, sy);
    ctx.stroke();
    ctx.setLineDash([]);

    var idx = Math.round(selectedAlt / WF.LAYER_H) - 1;
    var pt = pts[idx];
    if (pt) {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 3.6, 0, Math.PI * 2);
      ctx.fillStyle = '#0a1926';
      ctx.strokeStyle = '#9fe6ff';
      ctx.lineWidth = 2;
      ctx.fill(); ctx.stroke();
    }
  }

  /* ---------------- 统计更新 ---------------- */
  function recomputeStats() {
    lastStats = WF.stats(simHour);
    updateKpi(lastStats);
    updateWarning(lastStats);
    updateLayerTable(lastStats);
    updateProfile();
    if (currentCell) renderCell(currentCell);
  }

  /* ---------------- 底图 ---------------- */
  var roadLoading = false;

  function showToast(msg) {
    if (!ui.toast) return;
    ui.toast.textContent = msg;
    ui.toast.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { ui.toast.classList.remove('show'); }, 2200);
  }

  function markBasemapBtn(btn) {
    if (!btn) return;
    Array.prototype.forEach.call(ui.basemapSeg.children, function (x) {
      x.classList.toggle('active', x === btn);
    });
  }

  function useBasemap(btn) {
    var key = btn.dataset.map;
    var apply = function () {
      if (S.setBasemap(key)) markBasemapBtn(btn);
    };
    if (key === 'road' && !window.MAP_ROAD) {
      if (roadLoading) return;
      roadLoading = true;
      showToast('正在加载街道底图…');
      var s = document.createElement('script');
      s.src = 'js/mapdata_road.js';
      s.onload = function () { roadLoading = false; apply(); };
      s.onerror = function () { roadLoading = false; showToast('底图加载失败，请稍后重试'); };
      document.body.appendChild(s);
      return;
    }
    apply();
  }

  /* ---------------- 启动 ---------------- */
  function hideBoot() {
    if (bootHidden) return;
    bootHidden = true;
    if (!ui.boot) return;
    ui.boot.classList.add('hide');
    setTimeout(function () {
      if (ui.boot) ui.boot.style.display = 'none';
    }, 650);
  }

  function init() {
    S.init($('gl'), $('sceneLabels'));
    S.onMapReady = hideBoot;

    buildLayerTable();
    buildWarnLevels();

    var ticks = $('compassTicks');
    var svgNS = 'http://www.w3.org/2000/svg';
    for (var i = 0; i < 16; i++) {
      var ang = i * 22.5 * Math.PI / 180;
      var r1 = i % 4 === 0 ? 33 : 37, r2 = 40;
      var line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', (50 + r1 * Math.sin(ang)).toFixed(1));
      line.setAttribute('y1', (50 - r1 * Math.cos(ang)).toFixed(1));
      line.setAttribute('x2', (50 + r2 * Math.sin(ang)).toFixed(1));
      line.setAttribute('y2', (50 - r2 * Math.cos(ang)).toFixed(1));
      line.setAttribute('stroke', i % 4 === 0 ? 'rgba(148,163,184,.65)' : 'rgba(100,116,139,.3)');
      line.setAttribute('stroke-width', i % 4 === 0 ? '1.2' : '0.7');
      ticks.appendChild(line);
    }

    ui.modeSeg.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      Array.prototype.forEach.call(ui.modeSeg.children, function (x) { x.classList.toggle('active', x === b); });
      mode = b.dataset.mode;
      S.setMode(mode);
      ui.layerTag.textContent = mode === 'voxel' ? (selectedAlt + ' m 单层') : '全部 30 层';
    });

    ui.altRange.addEventListener('input', function () {
      var alt = parseFloat(this.value);
      selectAlt(alt);
      ui.layerTag.textContent = mode === 'voxel' ? (alt + ' m 单层') : '全部 30 层';
    });

    ui.showParticles.addEventListener('change', function () { S.setShowParticles(this.checked); });
    ui.showArrows.addEventListener('change', function () { S.setShowArrows(this.checked); });
    ui.opacityRange.addEventListener('input', function () {
      var v = parseFloat(this.value) / 100;
      ui.opacityVal.textContent = Math.round(v * 100) + '%';
      S.setVolumeOpacity(v);
    });

    ui.basemapSeg.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (b) useBasemap(b);
    });

    $('btnReset').addEventListener('click', function () { S.resetView(); });
    $('btnRotate').addEventListener('click', function () {
      var on = S.toggleAuto();
      this.classList.toggle('active', on);
    });

    S.onPick = onPick;

    simHour = hourOf(beijingNow());
    window.WF_HOUR = simHour;
    S.setConfig(simHour);
    S.setSelectedAlt(selectedAlt);
    S.setShowArrows(false);
    S.setVolumeOpacity(0.55);
    recomputeStats();

    tickClock();
    setInterval(tickClock, 1000);
    scheduleSync();
    setTimeout(hideBoot, 9000);

    setTimeout(function () {
      ui.viewHint.style.opacity = '0';
    }, 9000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
