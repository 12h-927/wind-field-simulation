/* =========================================================
 *  route.js — 航线规划与风险评估
 *  2D 地图选点 → 沿航线采样 → 30m 高度层风险剖面
 * ========================================================= */
(function (global) {
  'use strict';

  var WF = global.WF;
  var S = global.Scene3D;

  var state = { active: false, points: [], samples: [], perAlt: [], alt: 120, total: 0, maxRisk: 0, bestAlt: 120, view: '2d' };
  var ui = {};

  function $(id) { return document.getElementById(id); }

  function init() {
    ui.block = $('routeBlock');
    ui.tag = $('routeTag');
    ui.hint = $('routeHint');
    ui.result = $('routeResult');
    ui.len = $('routeLen');
    ui.maxRisk = $('routeMaxRisk');
    ui.bestAlt = $('routeBestAlt');
    ui.pts = $('routePts');
    ui.altRange = $('routeAltRange');
    ui.altVal = $('routeAltVal');
    ui.heat = $('routeHeat');
    ui.altList = $('routeAltList');
    ui.banner = $('routeBanner');

    $('btnRoute').addEventListener('click', function () { state.active ? exit() : enter(); });
    $('btnRouteUndo').addEventListener('click', undo);
    $('btnRouteClear').addEventListener('click', clear);
    $('btnRouteExit').addEventListener('click', exit);
    $('btnRouteCalc').addEventListener('click', calc);
    ui.viewBtn = $('btnRouteView');
    ui.viewBtn.disabled = true;
    ui.viewBtn.addEventListener('click', function () {
      state.view = state.view === '3d' ? '2d' : '3d';
      S.setRouteView(state.view);
      ui.viewBtn.textContent = state.view === '3d' ? '平面视图' : '立体视图';
    });
    ui.altRange.addEventListener('input', function () {
      state.alt = parseInt(this.value, 10);
      ui.altVal.textContent = state.alt + ' m';
      if (state.samples.length) recolor();
    });

    S.onGroundPick = addPoint;
  }

  function enter() {
    state.active = true;
    state.points = [];
    state.samples = [];
    state.perAlt = [];
    state.alt = 120;
    state.total = 0;
    state.maxRisk = 0;
    state.bestAlt = 120;
    ui.altRange.value = 120;
    ui.altVal.textContent = '120 m';

    document.body.classList.add('route-mode');
    ui.block.classList.remove('hidden');
    ui.result.classList.add('hidden');
    ui.banner.classList.remove('hidden');
    ui.tag.textContent = '选点中';
    state.view = '2d';
    ui.viewBtn.disabled = true;
    ui.viewBtn.textContent = '立体视图';
    S.setRouteMode(true);
    S.setRouteOverlay([], []);
    updateHint();
  }

  function exit() {
    state.active = false;
    document.body.classList.remove('route-mode');
    ui.block.classList.add('hidden');
    ui.banner.classList.add('hidden');
    S.setRouteMode(false);
  }

  function addPoint(p) {
    if (!state.active) return;
    if (state.points.length >= 12) return;
    backTo2d();
    state.points.push(p);
    state.samples = [];
    state.perAlt = [];
    ui.result.classList.add('hidden');
    ui.tag.textContent = '选点中';
    S.setRouteOverlay(state.points, []);
    updateHint();
  }

  function undo() {
    if (!state.points.length) return;
    backTo2d();
    state.points.pop();
    state.samples = [];
    state.perAlt = [];
    ui.result.classList.add('hidden');
    ui.tag.textContent = '选点中';
    S.setRouteOverlay(state.points, []);
    updateHint();
  }

  function clear() {
    backTo2d();
    state.points = [];
    state.samples = [];
    state.perAlt = [];
    ui.result.classList.add('hidden');
    ui.tag.textContent = '选点中';
    S.setRouteOverlay([], []);
    updateHint();
  }

  function backTo2d() {
    if (state.view === '3d') {
      state.view = '2d';
      S.setRouteView('2d');
      ui.viewBtn.textContent = '立体视图';
    }
  }

  function updateHint() {
    var n = state.points.length;
    if (n === 0) ui.hint.textContent = '在地图上点击设置起点';
    else if (n === 1) ui.hint.textContent = '继续点击添加途经点，最后一个点作为终点';
    else ui.hint.textContent = '已选 ' + n + ' 个点（最后一点为终点），可继续添加或生成航线';
    $('btnRouteCalc').disabled = n < 2;
  }

  function calc() {
    if (state.points.length < 2) return;
    var hour = global.WF_HOUR || 0;
    var pts = state.points;
    var samples = [];
    var total = 0;

    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      var L = Math.hypot(b.east - a.east, b.north - a.north);
      var steps = Math.max(1, Math.round(L / 50));
      for (var k = 0; k < steps; k++) {
        var t = k / steps;
        samples.push({
          east: a.east + (b.east - a.east) * t,
          north: a.north + (b.north - a.north) * t,
          dist: total + L * t
        });
      }
      total += L;
    }
    var last = pts[pts.length - 1];
    samples.push({ east: last.east, north: last.north, dist: total });

    var perAlt = [];
    var bestAlt = 30, bestVal = Infinity, overallMax = 0;
    for (var alt = 30; alt <= 300; alt += 30) {
      var maxR = 0, sumR = 0, maxW = 0, sumW = 0;
      for (var j = 0; j < samples.length; j++) {
        var s = samples[j];
        var w = WF.sample(s.east, s.north, alt, hour);
        s['risk' + alt] = w.risk;
        if (w.risk > maxR) maxR = w.risk;
        if (w.speed > maxW) maxW = w.speed;
        sumR += w.risk;
        sumW += w.speed;
      }
      var meanR = sumR / samples.length;
      perAlt.push({ alt: alt, maxRisk: maxR, meanRisk: meanR, maxWind: maxW, meanWind: sumW / samples.length });
      if (maxR > overallMax) overallMax = maxR;
      if (maxR < bestVal - 1e-6) { bestVal = maxR; bestAlt = alt; }
    }

    state.samples = samples;
    state.perAlt = perAlt;
    state.total = total;
    state.maxRisk = overallMax;
    state.bestAlt = bestAlt;
    state.alt = parseInt(ui.altRange.value, 10) || 120;
    ui.altVal.textContent = state.alt + ' m';

    ui.len.textContent = (total / 1000).toFixed(2);
    ui.maxRisk.textContent = Math.round(overallMax * 100);
    ui.bestAlt.textContent = bestAlt;
    ui.pts.textContent = state.points.length;
    ui.result.classList.remove('hidden');
    ui.tag.textContent = '已评估';
    ui.hint.textContent = '红色路段为高风险区，可调整评估高度查看不同高度层的风险';

    recolor();
    drawHeat();
    buildAltList();

    ui.viewBtn.disabled = false;
    state.view = '3d';
    ui.viewBtn.textContent = '平面视图';
    S.frameRoute(state.points);
  }

  function recolor() {
    var hour = global.WF_HOUR || 0;
    var alt = state.alt;
    state.samples.forEach(function (s) {
      s.risk = WF.riskAt(s.east, s.north, alt, hour);
      var w = WF.sample(s.east, s.north, alt, hour);
      s.dir = w.dir;
      s.speed = w.speed;
    });
    S.setRouteOverlay(state.points, state.samples);
  }

  function buildAltList() {
    var html = '';
    state.perAlt.slice().reverse().forEach(function (a) {
      var lv = WF.classify(a.maxRisk);
      html += '<div class="route-alt-row">' +
        '<span class="mono">' + a.alt + ' m</span>' +
        '<span class="lvl-dot" style="background:' + lv.color + '"></span>' +
        '<span class="lvl-name">' + lv.name + ' · ' + Math.round(a.maxRisk * 100) + '%</span>' +
        '<span class="mono">' + a.maxWind.toFixed(1) + ' m/s</span>' +
        '</div>';
    });
    ui.altList.innerHTML = html;
  }

  function drawHeat() {
    var cv = ui.heat;
    if (!cv || !state.samples.length) return;
    var ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height;
    var padL = 40, padB = 24, padT = 8, padR = 8;
    var pw = W - padL - padR, ph = H - padT - padB;
    ctx.clearRect(0, 0, W, H);

    var cols = 140;
    var alts = state.perAlt;
    var rows = alts.length;
    var cellW = pw / cols, cellH = ph / rows;

    for (var c = 0; c < cols; c++) {
      var i0 = Math.floor(c / cols * state.samples.length);
      var i1 = Math.max(i0 + 1, Math.floor((c + 1) / cols * state.samples.length));
      for (var r = 0; r < rows; r++) {
        var alt = alts[r].alt;
        var mx = 0;
        for (var i = i0; i < i1 && i < state.samples.length; i++) {
          var v = state.samples[i]['risk' + alt] || 0;
          if (v > mx) mx = v;
        }
        ctx.fillStyle = WF.cssColor(mx);
        ctx.fillRect(padL + c * cellW, padT + (rows - 1 - r) * cellH, Math.ceil(cellW) + 0.5, Math.ceil(cellH) + 0.5);
      }
    }

    ctx.strokeStyle = 'rgba(148,163,184,.28)';
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = '#64748b';
    ctx.font = '11px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('300', padL - 6, padT + 4);
    ctx.fillText('30', padL - 6, padT + ph - 4);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('0', padL, padT + ph + 6);
    ctx.fillText((state.total / 1000).toFixed(1) + ' km', padL + pw, padT + ph + 6);
  }

  global.RoutePlanner = { init: init, enter: enter, exit: exit };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
