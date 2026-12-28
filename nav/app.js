/* ============================================================
   제로 웹내비 — 테슬라 웹브라우저용 내비게이션
   - 지도: Leaflet + OSM.de 타일(CSS 다크 필터), 대체 Esri Dark Gray Base
   - 경로/교차로: OSRM (router.project-osrm.org)
   - 카메라: 공공데이터포털 전국무인교통단속카메라표준데이터 + OSM 보충
   ============================================================ */
(function () {
  'use strict';

  const HOME = { lat: 35.328777, lng: 129.016582, name: '우리집 · 양산 물금 우미린' };
  const FAVS = {
    home: { label: '우리집', icon: '🏠', name: '우리집 · 양산 물금 우미린', lat: 35.328777, lng: 129.016582 },
    work: { label: '원타워', icon: '🏢', name: '동래구 원타워', lat: 35.2073839, lng: 129.0741188 }
  };
  const GRID = 0.2;
  const R_EARTH = 6371000;
  const NAV_BASE = location.origin + location.pathname.replace(/index\.html$/, '');
  const OSRM_PRIMARY = 'https://router.project-osrm.org/route/v1/driving/';
  const OSRM_FALLBACK = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  // 밝은 지도 2종: Liberty(기본, 상세) ↔ Positron(심플 미니멀)
  const MAP_STYLES = {
    liberty: 'https://tiles.openfreemap.org/styles/liberty',
    positron: 'https://tiles.openfreemap.org/styles/positron'
  };
  const RASTER_FALLBACK = {
    liberty: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    positron: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png'
  };
  const MAP_ATTR_VECTOR = '&copy; <a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> &copy; OpenStreetMap contributors';
  const MAP_ATTR_RASTER = {
    liberty: '&copy; OpenStreetMap contributors · OSM.de',
    positron: '&copy; OpenStreetMap contributors · OSM.de'
  };
  const THEME_KEY = 'navTheme';
  const $ = (id) => document.getElementById(id);

  const S = {
    map: null, attribCtl: null,
    theme: 'liberty', glLayer: null, glMap: null, glReady: false, glFailed: false, baseMode: null, rasterLayer: null,
    userZoom: null, autoView: false, userZooming: false,
    camLayer: null, corridorLayer: null, juncLayer: null, routeCase: null, routeLine: null, routePassed: null,
    posMarker: null, destMarker: null,
    juncProgress: -1, progDrawn: -1, roadGeo: null, roadGeoBusy: false, roadGeoLastTry: 0, sbCollapsed: false,
    camIndex: null, tiles: new Map(), tilePromises: new Map(), loadedCamCount: 0,
    pos: { lat: HOME.lat, lng: HOME.lng, heading: 0, speed: null, source: 'fallback' },
    follow: true,
    route: null, progress: 0, navActive: false, destination: null,
    voiceOn: true, camShow: true,
    audioCtx: null, audioUnlocked: false,
    sim: { on: false, s: 0, speed: 50, last: 0, timer: null },
    ss: { timer: null, seq: 0 },
    ann: { man: new Set(), cam: new Set(), over: new Set(), arrived: false },
    offRouteSince: 0, rerouting: false,
    geoDenied: false, lastGeo: null, moveTimer: null,
    toastTimer: null
  };

  /* ---------------- 유틸 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function hav(lat1, lng1, lat2, lng2) {
    const p = Math.PI / 180;
    const dLat = (lat2 - lat1) * p, dLng = (lng2 - lng1) * p;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearing(lat1, lng1, lat2, lng2) {
    const p = Math.PI / 180;
    const y = Math.sin((lng2 - lng1) * p) * Math.cos(lat2 * p);
    const x = Math.cos(lat1 * p) * Math.sin(lat2 * p) - Math.sin(lat1 * p) * Math.cos(lat2 * p) * Math.cos((lng2 - lng1) * p);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function fmtDist(m) {
    if (m >= 1000) { const km = m / 1000; return (km >= 10 ? km.toFixed(0) : km.toFixed(1)) + 'km'; }
    return Math.max(10, Math.round(m / 10) * 10) + 'm';
  }
  function fmtDistShort(m) {
    if (m >= 1000) return (m / 1000).toFixed(1) + 'km';
    return Math.max(10, Math.round(m / 10) * 10) + 'm';
  }
  function typeLabelFull(t) {
    return { 0: '속도 단속', 1: '신호·과속 단속', 2: '구간단속', 3: '기타(주정차·전용차로 등)', 4: 'OpenStreetMap 보충' }[t] || '단속';
  }

  /* ---------------- 지도 기하 ---------------- */
  // 경로 폴리라인에 점을 투영: 경로상 거리(routeDist), 옆거리(lateral)
  function projectToLine(lat, lng, line, cum, segIdx) {
    const ky = 110540, kx = Math.cos(lat * Math.PI / 180) * 111320;
    const px = lng * kx, py = lat * ky;
    let bestD2 = Infinity;
    let best = { dist: 0, lateral: Infinity, lat: lat, lng: lng, seg: 0 };
    const test = (i) => {
      const a = line[i], b = line[i + 1];
      const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky;
      const dx = bx - ax, dy = by - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / L2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t, qy = ay + dy * t;
      const d2 = (px - qx) * (px - qx) + (py - qy) * (py - qy);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = {
          dist: cum[i] + (cum[i + 1] - cum[i]) * t,
          lateral: Math.sqrt(d2),
          lat: a[0] + (b[0] - a[0]) * t,
          lng: a[1] + (b[1] - a[1]) * t,
          seg: i
        };
      }
    };
    if (segIdx) {
      const cell = 0.005;
      const ci = Math.floor(lat / cell), cj = Math.floor(lng / cell);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const arr = segIdx.get((ci + di) + '_' + (cj + dj));
          if (arr) for (let k = 0; k < arr.length; k++) test(arr[k]);
        }
      }
    }
    if (bestD2 === Infinity) for (let i = 0; i < line.length - 1; i++) test(i);
    return best;
  }

  function buildSegIndex(line) {
    const cell = 0.005, idx = new Map();
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i], b = line[i + 1];
      const a0 = Math.floor(Math.min(a[0], b[0]) / cell), a1 = Math.floor(Math.max(a[0], b[0]) / cell);
      const b0 = Math.floor(Math.min(a[1], b[1]) / cell), b1 = Math.floor(Math.max(a[1], b[1]) / cell);
      for (let x = a0; x <= a1; x++) {
        for (let y = b0; y <= b1; y++) {
          const k = x + '_' + y;
          if (!idx.has(k)) idx.set(k, []);
          idx.get(k).push(i);
        }
      }
    }
    return idx;
  }

  function pointAtDist(route, s) {
    const cum = route.cum, line = route.line;
    s = clamp(s, 0, route.totalDist);
    let lo = 0, hi = cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= s) lo = mid; else hi = mid;
    }
    const a = line[lo], b = line[hi];
    const seg = cum[hi] - cum[lo];
    const t = seg > 0 ? (s - cum[lo]) / seg : 0;
    return {
      lat: a[0] + (b[0] - a[0]) * t,
      lng: a[1] + (b[1] - a[1]) * t,
      heading: bearing(a[0], a[1], b[0], b[1])
    };
  }

  /* ---------------- 지도 초기화 ---------------- */
  function posIcon(h) {
    return L.divIcon({
      className: 'pos-ico', iconSize: [48, 48], iconAnchor: [24, 24],
      html: '<div class="pos-rot" style="transform:rotate(' + (h || 0) + 'deg)">' +
        '<svg viewBox="0 0 48 48" width="48" height="48">' +
        '<circle cx="24" cy="24" r="19" fill="rgba(56,189,248,.18)" stroke="#38bdf8" stroke-width="2.5"/>' +
        '<path d="M24 9 L34 36 L24 30 L14 36 Z" fill="#38bdf8" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>' +
        '</svg></div>'
    });
  }
  function destIcon() {
    return L.divIcon({ className: 'dest-ico', iconSize: [46, 46], iconAnchor: [23, 23], html: '<div class="dest-pin">🏁</div>' });
  }

  function initMap() {
    S.map = L.map('map', {
      zoomControl: false, attributionControl: false, zoomSnap: 0.1, zoomDelta: 0.5, fadeAnimation: false
    }).setView([HOME.lat, HOME.lng], 14);
    S.attribCtl = L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(S.map);
    addBaseMap();
    S.camLayer = L.layerGroup().addTo(S.map);
    S.corridorLayer = L.layerGroup().addTo(S.map);
    S.juncLayer = L.layerGroup().addTo(S.map);
    S.posMarker = L.marker([HOME.lat, HOME.lng], { icon: posIcon(0), interactive: false, keyboard: false, zIndexOffset: 900 }).addTo(S.map);
    S.map.on('moveend', () => {
      clearTimeout(S.moveTimer);
      S.moveTimer = setTimeout(onMapMoveEnd, 220);
    });
    S.map.on('dragstart', () => { S.follow = false; updateRecenter(); });
    // 사용자가 직접 줌아웃하면 추종 일시 해제(전체 경로 보기), 직접 확대하면 그 줌을 존중
    S.map.on('zoomstart', () => { if (!S.autoView) S.userZooming = true; });
    S.map.on('zoomend', () => {
      if (!S.userZooming) return;
      S.userZooming = false;
      if (S.route && S.navActive) {
        const base = drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed);
        const z = S.map.getZoom();
        if (z < base - 0.2) { S.follow = false; S.userZoom = null; }
        else if (z > base) S.userZoom = z;
      }
      updateRecenter();
    });
  }

  // 기본 지도: OpenFreeMap 무료 벡터 지도 (야간 Dark / 주간 Positron) + MapLibre GL.
  // WebGL·MapLibre 로드에 실패하면 Esri Dark Gray(야간) / OSM.de(주간) 래스터 타일로 폴백.
  function supportsWebGL() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) { return false; }
  }

  function afterBaseLayerChanged() {
    if (S.map) S.map.invalidateSize();
  }

  function useRasterFallback() {
    if (!S.map) return;
    if (S.rasterLayer) { S.map.removeLayer(S.rasterLayer); S.rasterLayer = null; }
    const key = S.theme === 'positron' ? 'positron' : 'liberty';
    S.rasterLayer = L.tileLayer(RASTER_FALLBACK[key], {
      maxZoom: 19, maxNativeZoom: 19,
      attribution: MAP_ATTR_RASTER[key]
    }).addTo(S.map);
    S.baseMode = 'raster';
    afterBaseLayerChanged();
  }

  function dropGlLayer() {
    if (!S.glLayer) return;
    try { S.map.removeLayer(S.glLayer); } catch (e) { /* noop */ }
    S.glLayer = null;
    S.glMap = null;
    S.glReady = false;
  }

  function onGlFail() {
    if (S.glFailed || !S.glLayer || S.glReady) return;
    S.glFailed = true;
    console.warn('OpenFreeMap 벡터 지도 로드 실패 — 래스터 타일로 폴백');
    dropGlLayer();
    useRasterFallback();
  }

  function addGlLayer() {
    if (S.glFailed || !window.maplibregl || !L.maplibreGL || !supportsWebGL()) {
      S.glFailed = true;
      useRasterFallback();
      return;
    }
    try {
      S.glLayer = L.maplibreGL({
        style: MAP_STYLES[S.theme],
        attribution: MAP_ATTR_VECTOR,
        pane: 'tilePane'
      });
      S.glLayer.addTo(S.map);
      S.glMap = S.glLayer.getMaplibreMap();
      S.baseMode = 'vector';
      S.glReady = false;
      S.glMap.on('style.load', () => { S.glReady = true; });
      S.glMap.on('load', () => { S.glReady = true; });
      // setStyle 로 스타일만 바꿀 때(diff)는 'style.load' 대신 dataType:'style' data 이벤트가 온다.
      S.glMap.on('data', (e) => { if (e && e.dataType === 'style') S.glReady = true; });
      S.glMap.on('idle', () => { S.glReady = true; });
      setTimeout(() => { if (S.glLayer && !S.glReady) onGlFail(); }, 12000);
    } catch (e) {
      console.error('maplibre init failed', e);
      S.glFailed = true;
      dropGlLayer();
      useRasterFallback();
    }
  }

  function addBaseMap() {
    addGlLayer();
  }

  function setBaseStyle() {
    if (S.glLayer && S.glMap && !S.glFailed) {
      S.glReady = false;
      try { S.glMap.setStyle(MAP_STYLES[S.theme]); } catch (e) { onGlFail(); return; }
      setTimeout(() => { if (S.glLayer && !S.glReady) onGlFail(); }, 12000);
    } else {
      useRasterFallback();
    }
  }

  /* ---------------- 지도 스타일: Liberty(상세) ↔ Positron(심플) ---------------- */
  // 예전 저장값 호환: 'dark' → liberty, 'light' → positron, 없음/기타 → liberty(기본)
  function normalizeTheme(t) {
    if (t === 'positron' || t === 'light') return 'positron';
    return 'liberty';
  }

  function routeColors() {
    // Liberty·Positron 둘 다 밝은 톤 → 선명한 네비 블루 본선 + 흰 외곽선
    return { line: '#0066ff', 'case': '#ffffff' };
  }

  function applyTheme(theme, opts) {
    opts = opts || {};
    S.theme = normalizeTheme(theme);
    const simple = S.theme === 'positron';
    // 두 스타일 모두 밝은 지도 → 라이트 카드 테마 고정
    if (document.body) document.body.classList.add('theme-light');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#f1f5f9');
    const btn = $('btnTheme');
    if (btn) {
      const lbl = $('themeLbl');
      if (lbl) lbl.textContent = simple ? '상세' : '심플';
      btn.title = simple ? '지금 심플(Positron) 지도 · 누르면 상세(Liberty)' : '지금 상세(Liberty) 지도 · 누르면 심플(Positron)';
      btn.setAttribute('aria-label', btn.title);
    }
    try { localStorage.setItem(THEME_KEY, S.theme); } catch (e) { /* noop */ }
    const rc = routeColors();
    if (S.routeCase) S.routeCase.setStyle({ color: rc['case'] });
    if (S.routeLine) S.routeLine.setStyle({ color: rc.line });
    if (S.routePassed) S.routePassed.setStyle({ color: '#3b4252' });
    if (!opts.mapNotReady) setBaseStyle();
  }

  function toggleTheme() {
    applyTheme(S.theme === 'positron' ? 'liberty' : 'positron');
  }

  /* ---------------- 클로즈업 주행 뷰 ---------------- */
  // 속도별 추종 줌: 저속 ~17.8(골목·건물 큼직) → 70km/h+ ~16.5(살짝 완만)
  function drivingZoom(speedKmh) {
    const sp = (speedKmh == null || isNaN(speedKmh)) ? 0 : speedKmh;
    if (sp <= 50) return 17.8;
    if (sp >= 70) return 16.5;
    return 17.8 + (16.5 - 17.8) * ((sp - 50) / 20);
  }

  function followZoomFor(speedKmh) {
    const base = drivingZoom(speedKmh);
    return S.userZoom != null ? Math.max(base, S.userZoom) : base;
  }

  // 내 차를 화면 세로 67% 지점(아래 1/3)에 두고, 헤딩 방향(동/서)으로 살짝 앞쪽을 본다.
  function applyFollowView(lat, lng, zoom) {
    if (!S.map) return;
    const size = S.map.getSize();
    const carPix = S.map.project([lat, lng], zoom);
    const hdg = ((S.pos.heading || 0) + 360) % 360;
    const side = Math.sin(hdg * Math.PI / 180) * size.y * 0.06; // 진행 방향 쪽으로 약간 앞쪽
    const center = S.map.unproject(L.point(carPix.x + side, carPix.y - size.y * 0.175), zoom);
    S.autoView = true;
    S.map.setView(center, zoom, { animate: false });
    S.autoView = false;
  }

  /* ---------------- 카메라 타일 ---------------- */
  function tileKeyOf(lat, lng) { return Math.floor(lat / GRID) + '_' + Math.floor(lng / GRID); }
  function tileKeysForBox(minLat, maxLat, minLng, maxLng) {
    const keys = [];
    if (!S.camIndex || !S.camIndex.tiles) return keys;
    const a0 = Math.floor(minLat / GRID), a1 = Math.floor(maxLat / GRID);
    const b0 = Math.floor(minLng / GRID), b1 = Math.floor(maxLng / GRID);
    for (let a = a0; a <= a1; a++) {
      for (let b = b0; b <= b1; b++) {
        const k = a + '_' + b;
        if (S.camIndex.tiles[k]) keys.push(k);
      }
    }
    return keys;
  }
  function ensureTile(key) {
    if (S.tiles.has(key)) return Promise.resolve(S.tiles.get(key));
    if (S.tilePromises.has(key)) return S.tilePromises.get(key);
    const p = fetch('cameras/' + key + '.json', { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) => {
        S.tiles.set(key, arr);
        S.loadedCamCount += arr.length;
        return arr;
      })
      .catch(() => [])
      .finally(() => { S.tilePromises.delete(key); });
    S.tilePromises.set(key, p);
    return p;
  }

  async function loadIndex() {
    try {
      const r = await fetch('cameras/index.json', { cache: 'no-cache' });
      S.camIndex = await r.json();
      updateStatusLine();
      renderInfo();
      if (S.route) loadRouteCameras(S.route);
      onMapMoveEnd();
    } catch (e) {
      console.error('index load failed', e);
      setStatus('카메라 데이터를 불러오지 못했습니다');
    }
  }

  async function onMapMoveEnd() {
    if (!S.camIndex) return;
    const z = S.map.getZoom();
    const b = S.map.getBounds();
    if (z >= 12.5) {
      const keys = tileKeysForBox(b.getSouth(), b.getNorth(), b.getWest(), b.getEast());
      const need = keys.filter((k) => !S.tiles.has(k)).slice(0, 60);
      if (need.length) await Promise.all(need.map(ensureTile));
    }
    renderMapCameras();
    if (S.route) drawCorridorMarkers();
  }

  function camPopup(c) {
    const lim = c[2], t = c[3], cnt = c[4] || 1, nm = c[5] || '';
    return '<div class="pop"><b>' + esc(nm || '단속 카메라') + '</b>' +
      '<div>' + typeLabelFull(t) + ' · ' + (lim > 0 ? '제한속도 <b>' + lim + 'km/h</b>' : '제한속도 정보 없음') + '</div>' +
      (cnt > 1 ? '<div class="pop-sub">같은 위치 ' + cnt + '대 병합</div>' : '') +
      '<div class="pop-sub">공공데이터포털 기준 · 참고용으로만 사용</div></div>';
  }

  function camIcon(c, small, inRoute) {
    const lim = c[2], t = c[3];
    if (t === 3) {
      return L.divIcon({ className: 'cam-ico', html: '<div class="cam-dot"></div>', iconSize: [48, 48], iconAnchor: [24, 24], popupAnchor: [0, -10] });
    }
    const cls = ['cam-badge', 't' + t];
    if (small) cls.push('small');
    if (inRoute) cls.push('inroute');
    let txt;
    if (lim > 0) txt = String(lim);
    else { cls.push('nolim'); txt = (t === 2 ? '구간' : '📷'); }
    return L.divIcon({ className: 'cam-ico', html: '<div class="' + cls.join(' ') + '">' + txt + '</div>', iconSize: [48, 48], iconAnchor: [24, 24], popupAnchor: [0, -18] });
  }

  function renderMapCameras() {
    if (!S.camLayer) return;
    S.camLayer.clearLayers();
    S.mapShown = 0;
    if (!S.camShow || !S.camIndex) { updateStatusLine(); return; }
    const zoom = S.map.getZoom();
    if (zoom < 12.5) { updateStatusLine(); return; }
    const b = S.map.getBounds().pad(0.02);
    const center = S.map.getCenter();
    const maxN = zoom < 14.5 ? 140 : zoom < 16 ? 260 : zoom < 17.5 ? 420 : 600;
    const includeSlow = zoom >= 16;
    const cand = [];
    S.tiles.forEach((arr) => {
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        if (c[0] < b.getSouth() || c[0] > b.getNorth() || c[1] < b.getWest() || c[1] > b.getEast()) continue;
        if (!includeSlow && c[3] === 3) continue;
        if (!includeSlow && c[2] <= 0 && c[3] !== 2) continue;
        cand.push(c);
      }
    });
    cand.sort((a, b2) => {
      const pa = a[3] === 3 ? 1 : 0, pb = b2[3] === 3 ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return hav(a[0], a[1], center.lat, center.lng) - hav(b2[0], b2[1], center.lat, center.lng);
    });
    const list = cand.slice(0, maxN);
    const small = zoom < 15.5;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const m = L.marker([c[0], c[1]], { icon: camIcon(c, small, false), keyboard: false });
      m.bindPopup(camPopup(c));
      S.camLayer.addLayer(m);
    }
    S.mapShown = list.length;
    updateStatusLine();
  }

  function drawCorridorMarkers() {
    if (!S.corridorLayer) return;
    S.corridorLayer.clearLayers();
    if (!S.route || !S.camShow) return;
    const list = (S.route.corridor || []).slice(0, 500);
    const small = S.map.getZoom() < 15.5;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const arr = [c.lat, c.lng, c.lim, c.type, c.cnt, c.name];
      const m = L.marker([c.lat, c.lng], { icon: camIcon(arr, small, true), keyboard: false });
      m.bindPopup(camPopup(arr));
      S.corridorLayer.addLayer(m);
    }
  }

  /* ---------------- 상태 표시 ---------------- */
  function setStatus(text) { $('statusLine').textContent = text; }

  function updateStatusLine() {
    const parts = [];
    if (S.camIndex) parts.push('카메라 ' + S.camIndex.total.toLocaleString('ko-KR') + '대');
    else parts.push('카메라 불러오는 중…');
    if (S.camIndex && S.camIndex.dataDate) parts.push('기준 ' + S.camIndex.dataDate);
    if (S.mapShown && S.camShow) parts.push('지도 표시 ' + S.mapShown.toLocaleString('ko-KR'));
    if (S.pos.source === 'gps') parts.push('GPS 추적 중');
    else if (S.geoDenied) parts.push('위치 권한 없음 · 우리집 기준');
    else parts.push(S.route ? '출발지: 우리집' : '위치 확인 중…');
    $('statusLine').textContent = parts.join(' · ');
  }

  function toast(msg, ms) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => el.classList.add('hidden'), ms || 3200);
  }

  /* ---------------- 오디오 · 음성 ---------------- */
  function unlockAudio() {
    if (S.audioUnlocked) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !S.audioCtx) S.audioCtx = new AC();
      if (S.audioCtx && S.audioCtx.state === 'suspended') S.audioCtx.resume();
      if ('speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(' ');
        u.lang = 'ko-KR'; u.volume = 0;
        speechSynthesis.speak(u);
      }
      S.audioUnlocked = true;
    } catch (e) { /* noop */ }
  }

  function speak(text, force) {
    if (!S.voiceOn && !force) return;
    if (!S.audioUnlocked) return;
    if (!('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR'; u.rate = 1.05; u.pitch = 1; u.volume = 1;
      const vs = speechSynthesis.getVoices ? speechSynthesis.getVoices() : [];
      const ko = vs.find((v) => /^ko/i.test(v.lang || ''));
      if (ko) u.voice = ko;
      speechSynthesis.speak(u);
    } catch (e) { /* noop */ }
  }

  function beep(count, freq, dur) {
    if (!S.audioUnlocked || !S.audioCtx) return;
    try {
      const ctx = S.audioCtx, t0 = ctx.currentTime;
      count = count || 2; freq = freq || 880; dur = dur || 0.12;
      for (let i = 0; i < count; i++) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'square'; o.frequency.value = freq;
        const s = t0 + i * (dur + 0.08);
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.22, s + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
        o.connect(g); g.connect(ctx.destination);
        o.start(s); o.stop(s + dur + 0.02);
      }
    } catch (e) { /* noop */ }
  }

  function hideStartCard() {
    const el = $('startSearch');
    if (el) el.classList.add('hidden');
    clearTimeout(S.ss.timer);
  }

  /* ---------------- 경로 계산 · 해석 ---------------- */
  function describeManeuver(m) {
    const mod = m.modifier || 'straight';
    // 좌/우 회전 계열에만 방향 단어를 둔다 (유턴·직진·회전교차로 등은 null)
    const side = { left: '왼쪽', right: '오른쪽', 'slight left': '왼쪽', 'slight right': '오른쪽' }[mod] || null;
    const sideWord = side || '오른쪽';
    const turn = mod === 'left' ? '좌회전' : mod === 'right' ? '우회전' :
      mod === 'slight left' ? '좌회전' : mod === 'slight right' ? '우회전' :
        mod === 'uturn' ? '유턴' : mod === 'straight' ? '직진' : '회전';
    const arrow = { left: '↰', right: '↱', 'slight left': '↖', 'slight right': '↗', uturn: '↶', straight: '↑' }[mod] || '↑';
    switch (m.type) {
      case 'turn':
      case 'end of road':
        if (mod === 'straight') return { kind: 'straight', arrow: '↑', verb: '직진', side: null };
        return { kind: 'turn', arrow: arrow, verb: turn, side: side };
      case 'continue':
        if (mod === 'left' || mod === 'right') return { kind: 'turn', arrow: arrow, verb: turn, side: side };
        return { kind: 'straight', arrow: '↑', verb: '직진', side: null };
      case 'new name':
        return { kind: 'straight', arrow: '↑', verb: '직진', side: null };
      case 'fork':
        return { kind: 'turn', arrow: arrow, verb: sideWord + ' 갈림길', side: side };
      case 'merge':
        return { kind: 'turn', arrow: mod.indexOf('left') >= 0 ? '↖' : '↗', verb: sideWord + ' 합류', side: side };
      case 'on ramp':
        return { kind: 'turn', arrow: mod.indexOf('left') >= 0 ? '↖' : '↗', verb: sideWord + ' 진입로', side: side };
      case 'off ramp':
        return { kind: 'turn', arrow: mod.indexOf('left') >= 0 ? '↖' : '↗', verb: sideWord + ' 출구', side: side };
      case 'roundabout':
        return { kind: 'turn', arrow: '↻', verb: '회전교차로' + (m.exit ? ' ' + m.exit + '번째 출구' : ''), side: null };
      case 'arrive':
        return { kind: 'arrive', arrow: '◎', verb: '목적지', side: null };
      default:
        return { kind: 'turn', arrow: arrow, verb: turn, side: side };
    }
  }

  // "오른쪽 4번째 블록 우회전" / "왼쪽 2번째 블록에서 좌회전" 처럼 N번째 블록 표현을 만든다.
  // 합류·진입로처럼 verb 안에 이미 방향(왼쪽/오른쪽)이 들어 있으면 방향을 겹쳐 쓰지 않는다.
  function blockManeuverText(desc, k) {
    if (k === 0) {
      const front = '바로 앞 ' + desc.verb;
      return { screen: front, voice: front };
    }
    const withSide = !!(desc.side && desc.verb !== '유턴' && desc.verb.indexOf(desc.side) < 0);
    const n = k + 1;
    return {
      screen: (withSide ? desc.side + ' ' : '') + n + '번째 블록 ' + desc.verb,
      voice: (withSide ? desc.side + ' ' : '') + n + '번째 블록에서 ' + desc.verb
    };
  }

  // OSRM route → 앱 내부 경로 구조
  function parseRoute(r) {
    const line = r.geometry.coordinates.map((c) => [c[1], c[0]]);
    const cum = [0];
    for (let i = 1; i < line.length; i++) {
      cum.push(cum[i - 1] + hav(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]));
    }
    const steps = r.legs[0].steps;
    const maneuvers = [];
    for (let i = 1; i < steps.length; i++) {
      const st = steps[i], m = st.maneuver, prev = steps[i - 1];
      const pm = projectToLine(m.location[1], m.location[0], line, cum);
      // 직전 step의 intersections[1..] 중 '다른 길로 빠질 수 있는' 교차로만 카운트
      const junctions = [];
      const ints = prev.intersections || [];
      for (let k = 1; k < ints.length; k++) {
        const it = ints[k];
        const ent = it.entry || [];
        let open = 0;
        for (let e = 0; e < ent.length; e++) if (ent[e]) open++;
        if (open >= 2) {
          const j = projectToLine(it.location[1], it.location[0], line, cum);
          if (j.dist < pm.dist - 0.5) junctions.push({ dist: j.dist, lat: it.location[1], lng: it.location[0] });
        }
      }
      junctions.sort((a, b) => a.dist - b.dist);
      maneuvers.push({
        idx: i,
        dist: pm.dist,
        type: m.type,
        modifier: m.modifier || 'straight',
        exit: m.exit,
        road: (st.name || prev.name || '').trim(),
        ref: st.ref || prev.ref || '',
        junctions: junctions
      });
    }
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      if (p[0] < minLat) minLat = p[0]; if (p[0] > maxLat) maxLat = p[0];
      if (p[1] < minLng) minLng = p[1]; if (p[1] > maxLng) maxLng = p[1];
    }
    return {
      line: line, cum: cum, totalDist: cum[cum.length - 1], duration: r.duration,
      startRoad: (steps[0] && steps[0].name || '').trim(),
      maneuvers: maneuvers, bbox: { minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng },
      corridor: [], warnCams: []
    };
  }

  async function fetchOsrm(urlBase, a, b) {
    const u = urlBase + a.lng.toFixed(6) + ',' + a.lat.toFixed(6) + ';' + b.lng.toFixed(6) + ',' + b.lat.toFixed(6) +
      '?steps=true&overview=full&geometries=geojson&annotations=false';
    const res = await fetch(u);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function computeRoute(dest, origin, opts) {
    opts = opts || {};
    origin = origin || { lat: S.pos.lat, lng: S.pos.lng };
    S.destination = dest;
    hideStartCard();
    setStatus('경로 계산 중…');
    try {
      let data = null;
      try { data = await fetchOsrm(OSRM_PRIMARY, origin, dest); } catch (e) { data = null; }
      if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
        data = await fetchOsrm(OSRM_FALLBACK, origin, dest);
      }
      if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
        throw new Error('경로를 찾지 못했습니다' + (data && data.code ? ' (' + data.code + ')' : ''));
      }
      const route = parseRoute(data.routes[0]);
      route.originWasFallback = (S.pos.source !== 'gps');
      route.dest = dest;
      S.route = route;
      S.progress = 0;
      S.navActive = true;
      S.juncProgress = -1;
      S.progDrawn = -1;
      S.roadGeo = null;
      S.ann = { man: new Set(), cam: new Set(), over: new Set(), arrived: false };
      S.offRouteSince = 0;
      drawRoute(route);
      if (S.destMarker) S.map.removeLayer(S.destMarker);
      S.destMarker = L.marker([dest.lat, dest.lng], { icon: destIcon(), keyboard: false, zIndexOffset: 800 }).addTo(S.map);
      S.destMarker.bindPopup('<div class="pop"><b>' + esc(dest.name || '목적지') + '</b><div class="pop-sub">도착지</div></div>');
      fitRoute(route);
      updateTurnCard();
      updateBottomBar();
      updateCameraHud(S.sim.on ? S.sim.speed : S.pos.speed);
      if (opts.followNow) {
        // 검색 결과 선택 즉시: 클로즈업 추종 뷰로 바로 진입
        S.follow = true;
        S.userZoom = null;
        updateRecenter();
        applyFollowView(S.pos.lat, S.pos.lng, drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed));
      }
      setStatus('경로 완료 · 경로 주변 카메라 불러오는 중…');
      loadRouteCameras(route);
      if (!S.sim.on) speak('경로를 안내합니다. ' + (dest.name || '목적지') + '까지 ' + fmtDist(route.totalDist) + '입니다.');
      closeDrawer();
      return route;
    } catch (err) {
      console.error(err);
      toast('경로 계산 실패: ' + err.message, 4000);
      setStatus('경로 계산 실패 — 잠시 후 다시 시도하세요');
      return null;
    }
  }

  async function rerouteFromHere(lat, lng) {
    if (S.rerouting || !S.destination) return;
    S.rerouting = true;
    try {
      await computeRoute(S.destination, { lat: lat, lng: lng });
    } finally { S.rerouting = false; }
  }

  function drawRoute(route) {
    if (S.routeCase) { S.map.removeLayer(S.routeCase); S.routeCase = null; }
    if (S.routeLine) { S.map.removeLayer(S.routeLine); S.routeLine = null; }
    if (S.routePassed) { S.map.removeLayer(S.routePassed); S.routePassed = null; }
    const rc = routeColors();
    // 굵고 선명한 경로선: 흰 외곽선 15px + 네비 블루 본선 10px, 지나간 구간은 차콜 회색 #3b4252
    S.routeCase = L.polyline(route.line, { color: rc['case'], weight: 15, opacity: 0.98, lineJoin: 'round', lineCap: 'round' }).addTo(S.map);
    S.routeLine = L.polyline(route.line, { color: rc.line, weight: 10, opacity: 1, lineJoin: 'round', lineCap: 'round' }).addTo(S.map);
    S.routePassed = L.polyline([], { color: '#3b4252', weight: 10, opacity: 1, lineJoin: 'round', lineCap: 'round' }).addTo(S.map);
    S.progDrawn = -1;
    updateRouteProgress();
    renderJunctionMarkers(true);
  }

  // 지나간 경로 구간(#3b4252)을 현재 진행 지점까지 채운다.
  function updateRouteProgress() {
    if (!S.route || !S.routePassed) return;
    const prog = clamp(S.progress, 0, S.route.totalDist);
    if (S.progDrawn === prog) return;
    S.progDrawn = prog;
    if (prog < 1) { S.routePassed.setLatLngs([]); return; }
    const line = S.route.line, cum = S.route.cum;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= prog) lo = mid; else hi = mid;
    }
    const pts = line.slice(0, lo + 1);
    const a = line[lo], b = line[hi];
    const seg = cum[hi] - cum[lo];
    const t = seg > 0 ? clamp((prog - cum[lo]) / seg, 0, 1) : 0;
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    S.routePassed.setLatLngs(pts);
  }

  // 아직 지나지 않은 중간 교차로에 빨간 ✕ 핀
  function juncIcon() {
    return L.divIcon({
      className: 'junc-ico', iconSize: [26, 26], iconAnchor: [13, 13],
      html: '<div class="junc-pin"><svg viewBox="0 0 26 26" width="26" height="26">' +
        '<circle cx="13" cy="13" r="11" fill="#e5484d" stroke="#fff" stroke-width="2"/>' +
        '<path d="M8.5 8.5 L17.5 17.5 M17.5 8.5 L8.5 17.5" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/></svg></div>'
    });
  }

  function renderJunctionMarkers(force) {
    if (!S.juncLayer) return;
    if (!force && S.route && Math.abs(S.juncProgress - S.progress) < 3) return;
    S.juncProgress = S.progress;
    S.juncLayer.clearLayers();
    if (!S.route || !S.navActive) return;
    const ms = S.route.maneuvers || [];
    const list = [];
    for (let i = 0; i < ms.length && list.length < 12; i++) {
      const m = ms[i];
      if (m.dist <= S.progress + 2) continue;
      const js = m.junctions || [];
      for (let k = 0; k < js.length && list.length < 12; k++) {
        const jd = js[k].dist;
        if (jd > S.progress + 3 && jd < m.dist - 1 && jd - S.progress <= 2500) list.push(js[k]);
      }
      if (m.dist - S.progress > 2600) break;
    }
    for (let i = 0; i < list.length; i++) {
      const mk = L.marker([list[i].lat, list[i].lng], { icon: juncIcon(), interactive: false, keyboard: false, zIndexOffset: 600 });
      S.juncLayer.addLayer(mk);
    }
  }

  function fitRoute(route) {
    const b = L.latLngBounds(route.line);
    const portrait = window.innerWidth < 760 || (window.innerHeight > window.innerWidth);
    const pad = portrait ? { topLeft: [10, 240], bottomRight: [10, 120] } : { topLeft: [90, 320], bottomRight: [100, 90] };
    S.autoView = true;
    S.map.fitBounds(b, { paddingTopLeft: pad.topLeft, paddingBottomRight: pad.bottomRight, animate: false });
    S.autoView = false;
    S.follow = true;
    S.userZoom = null;
    updateRecenter();
  }

  async function loadRouteCameras(route) {
    if (!S.camIndex) return;
    const bb = route.bbox;
    const keys = tileKeysForBox(bb.minLat - 0.003, bb.maxLat + 0.003, bb.minLng - 0.003, bb.maxLng + 0.003);
    for (let i = 0; i < keys.length; i += 6) {
      await Promise.all(keys.slice(i, i + 6).map(ensureTile));
    }
    const segIdx = buildSegIndex(route.line);
    const corridor = [];
    const padLat = 0.003, padLng = 0.0035;
    for (let k = 0; k < keys.length; k++) {
      const arr = S.tiles.get(keys[k]);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        const lat = c[0], lng = c[1];
        if (lat < bb.minLat - padLat || lat > bb.maxLat + padLat || lng < bb.minLng - padLng || lng > bb.maxLng + padLng) continue;
        const p = projectToLine(lat, lng, route.line, route.cum, segIdx);
        if (p.lateral > 150) continue;
        corridor.push({ lat: lat, lng: lng, lim: c[2], type: c[3], cnt: c[4] || 1, name: c[5] || '', rdist: p.dist, lateral: p.lateral });
      }
    }
    corridor.sort((a, b) => a.rdist - b.rdist);
    route.corridor = corridor;
    route.warnCams = corridor.filter((c) => c.lateral <= 35 && c.lim > 0 && c.type !== 3);
    drawCorridorMarkers();
    updateCameraHud(S.sim.on ? S.sim.speed : S.pos.speed);
    if (S.route === route) updateStatusLine();
  }

  /* ---------------- 다음 회전 카드 ---------------- */
  function findNextManeuver(prog) {
    const ms = S.route.maneuvers;
    for (let i = 0; i < ms.length; i++) {
      if (ms[i].dist > prog + 1.5) return ms[i];
    }
    return null;
  }

  function shortBlockText(desc, k) {
    if (desc.kind === 'arrive') return '목적지';
    if (desc.kind === 'straight') return k > 0 ? (k + 1) + '번째 블록 직진' : '계속 직진';
    if (k === 0) return '바로 앞 ' + desc.verb;
    return (k + 1) + '번째 블록 ' + desc.verb;
  }

  // SVG 교차로 미니 다이어그램 (IMG_2863 스타일)
  function buildTurnSvg(next, desc, d, shown) {
    const W = 132, H = 184;
    const carX = 66, carY = 170;
    const topY = 46, bendY = 104;
    const mod = (next && next.modifier) || 'straight';
    let dir = 'straight';
    if (desc && desc.kind === 'arrive') dir = 'straight';
    else if (mod === 'uturn') dir = 'uturn';
    else if (mod.indexOf('left') >= 0) dir = 'left';
    else if (mod.indexOf('right') >= 0) dir = 'right';
    const arrowR = (x, y, col) => '<polygon points="' + (x - 3) + ',' + (y - 11) + ' ' + (x + 15) + ',' + y + ' ' + (x - 3) + ',' + (y + 11) + '" fill="' + col + '"/>';
    const arrowL = (x, y, col) => '<polygon points="' + (x + 3) + ',' + (y - 11) + ' ' + (x - 15) + ',' + y + ' ' + (x + 3) + ',' + (y + 11) + '" fill="' + col + '"/>';
    const arrowU = (x, y, col) => '<polygon points="' + (x - 11) + ',' + (y + 3) + ' ' + x + ',' + (y - 15) + ' ' + (x + 11) + ',' + (y + 3) + '" fill="' + col + '"/>';
    let mainPath = '', altPath = '', head = '', altHead = '';
    if (dir === 'right') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + bendY + ' Q' + carX + ' ' + topY + ' ' + (carX + 40) + ' ' + topY + ' L' + (W - 26) + ' ' + topY;
      altPath = 'M' + carX + ' ' + bendY + ' Q' + carX + ' ' + topY + ' ' + (carX - 40) + ' ' + topY + ' L26 ' + topY;
      head = arrowR(W - 24, topY, '#f1f5f9');
      altHead = arrowL(24, topY, '#667080');
    } else if (dir === 'left') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + bendY + ' Q' + carX + ' ' + topY + ' ' + (carX - 40) + ' ' + topY + ' L26 ' + topY;
      altPath = 'M' + carX + ' ' + bendY + ' Q' + carX + ' ' + topY + ' ' + (carX + 40) + ' ' + topY + ' L' + (W - 26) + ' ' + topY;
      head = arrowL(24, topY, '#f1f5f9');
      altHead = arrowR(W - 24, topY, '#667080');
    } else if (dir === 'uturn') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' 106 Q' + carX + ' 64 ' + (carX - 22) + ' 64 Q' + (carX - 44) + ' 64 ' + (carX - 44) + ' 106 L' + (carX - 44) + ' 128';
      head = '<polygon points="' + (carX - 55) + ',126 ' + (carX - 44) + ',144 ' + (carX - 33) + ',126" fill="#f1f5f9"/>';
    } else {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' 28';
      head = arrowU(carX, 26, '#f1f5f9');
    }
    // 지나칠 교차로: 도로 옆 막대 + 빨간 원형 ✕
    const sideSign = dir === 'left' ? -1 : 1;
    const jx = carX + sideSign * 40;
    const stubX = carX + sideSign * 24;
    const zoneTop = dir === 'straight' ? 68 : 108;
    const zoneBottom = 150;
    let marks = '';
    let lastY = zoneBottom + 100;
    const arr = (shown || []).slice().sort((a, b) => a.rem - b.rem);
    for (let i = 0; i < arr.length; i++) {
      const rem = arr[i].rem;
      const f = d > 0 ? clamp(rem / d, 0, 1) : 0;
      let y = zoneBottom - f * (zoneBottom - zoneTop);
      if (lastY <= zoneBottom) y = Math.min(y, lastY - 21);
      if (y < zoneTop) y = zoneTop;
      lastY = y;
      const ys = y.toFixed(1);
      marks += '<line x1="' + (carX + sideSign * 7) + '" y1="' + ys + '" x2="' + stubX + '" y2="' + ys + '" stroke="#8f99a8" stroke-width="6" stroke-linecap="round" opacity=".85"/>' +
        '<circle cx="' + jx + '" cy="' + ys + '" r="9.5" fill="#e5484d" stroke="#fff" stroke-width="1.8"/>' +
        '<path d="M' + (jx - 3.8) + ' ' + (y - 3.8).toFixed(1) + ' L' + (jx + 3.8) + ' ' + (y + 3.8).toFixed(1) + ' M' + (jx + 3.8) + ' ' + (y - 3.8).toFixed(1) + ' L' + (jx - 3.8) + ' ' + (y + 3.8).toFixed(1) + '" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>';
    }
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">' +
      (altPath ? '<path d="' + altPath + '" fill="none" stroke="#667080" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>' + altHead : '') +
      '<path d="' + mainPath + '" fill="none" stroke="#6f7a8b" stroke-width="19" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>' +
      '<path d="' + mainPath + '" fill="none" stroke="#eef3fa" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>' +
      head + marks +
      '<polygon points="' + (carX - 9) + ',' + (carY + 10) + ' ' + carX + ',' + (carY - 8) + ' ' + (carX + 9) + ',' + (carY + 10) + '" fill="#ffd43b" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>' +
      '</svg>';
  }

  function buildTurnList(next, desc, d, k, shown) {
    let html = '<div class="tl-row tl-turn"><div class="tl-txt"><b>' + fmtDistShort(d) + '</b><span>' + esc(shortBlockText(desc, k)) + '</span></div></div>';
    for (let i = 0; i < shown.length; i++) {
      html += '<div class="tl-row tl-pass"><span class="tl-x">✕</span><div class="tl-txt"><b>' + fmtDistShort(shown[i].rem) + '</b><span>지나가세요</span></div></div>';
    }
    return html;
  }

  // 현재 도로명 (경로 step 이름 우선, 없으면 Photon 역지오코딩)
  function currentRoadName() {
    if (!S.route || !S.navActive) return '';
    const ms = S.route.maneuvers || [];
    let name = S.route.startRoad || '';
    for (let i = 0; i < ms.length; i++) {
      if (ms[i].dist <= S.progress + 4) { if (ms[i].road) name = ms[i].road; }
      else break;
    }
    return name;
  }

  function updateRoadPill() {
    const pill = $('roadPill');
    if (!pill) return;
    if (!S.route || !S.navActive) { pill.classList.add('hidden'); return; }
    let name = currentRoadName();
    const g = S.roadGeo;
    if (!name && g && hav(g.lat, g.lng, S.pos.lat, S.pos.lng) <= 180) name = g.name;
    if (!name) maybeReverseGeocode();
    if (name) { $('roadName').textContent = name; pill.classList.remove('hidden'); }
    else pill.classList.add('hidden');
  }

  function maybeReverseGeocode() {
    if (S.roadGeoBusy) return;
    const now = performance.now();
    if (now - S.roadGeoLastTry < 1400) return;
    S.roadGeoLastTry = now;
    S.roadGeoBusy = true;
    const lat = S.pos.lat, lng = S.pos.lng;
    fetch('https://photon.komoot.io/reverse?lat=' + lat.toFixed(6) + '&lon=' + lng.toFixed(6) + '&limit=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const f = d && d.features && d.features[0];
        const p = f && f.properties;
        let nm = '';
        if (p && p.name && (p.osm_key === 'highway' || p.type === 'street')) nm = p.name;
        S.roadGeo = { lat: lat, lng: lng, name: nm };
        if (nm && S.route && S.navActive && !currentRoadName() && hav(lat, lng, S.pos.lat, S.pos.lng) <= 250) {
          $('roadName').textContent = nm;
          $('roadPill').classList.remove('hidden');
        }
      })
      .catch(() => { S.roadGeo = { lat: lat, lng: lng, name: '' }; })
      .finally(() => { S.roadGeoBusy = false; });
  }

  function updateTurnCard() {
    const card = $('turnCard');
    if (!S.route || !S.navActive) { card.classList.add('hidden'); updateRoadPill(); return; }
    card.classList.remove('hidden');
    const next = findNextManeuver(S.progress);
    if (!next) {
      $('turnArrow').textContent = '◎';
      $('turnMain').textContent = '목적지에 도착했습니다';
      $('turnSub').textContent = S.destination ? shortDestName(S.destination) : '';
      $('turnDistNum').textContent = '0';
      $('turnDistUnit').textContent = 'm';
      $('turnSvg').innerHTML = buildTurnSvg(null, { kind: 'arrive' }, 0, []);
      $('turnList').innerHTML = '<div class="tl-row tl-turn"><div class="tl-txt"><b>도착</b><span>목적지</span></div></div>';
      updateRoadPill();
      if (!S.ann.arrived) { S.ann.arrived = true; speak('목적지에 도착했습니다.'); }
      return;
    }
    const d = Math.max(0, next.dist - S.progress);
    const desc = describeManeuver(next);
    const ahead = [];
    for (let i = 0; i < next.junctions.length; i++) {
      const j = next.junctions[i];
      if (j.dist > S.progress + 3 && j.dist < next.dist - 1) ahead.push({ dist: j.dist, rem: j.dist - S.progress, lat: j.lat, lng: j.lng });
    }
    const k = ahead.length;
    let main, sub = '';
    if (desc.kind === 'arrive') {
      main = d <= 25 ? '목적지에 도착했습니다' : '목적지까지 진행';
      sub = (S.destination ? shortDestName(S.destination) : '') + (next.road ? ' · ' + next.road : '');
    } else if (desc.kind === 'straight') {
      main = k > 0 ? (k + 1) + '번째 블록 직진' : '계속 직진';
      if (next.road) main += ' · ' + next.road;
    } else {
      main = blockManeuverText(desc, k).screen;
      if (next.road) main += ' · ' + next.road;
    }
    // 지나칠 교차로: 가까운 3곳까지, 목록은 먼 곳(위) → 가까운 곳(아래) 순
    const shown = ahead.slice(0, 3).reverse();
    $('turnArrow').textContent = desc.arrow;
    $('turnMain').textContent = main;
    $('turnMain').classList.toggle('long', main.length > 22);
    $('turnSub').textContent = sub;
    if (d >= 1000) {
      $('turnDistNum').textContent = (d / 1000).toFixed(1);
      $('turnDistUnit').textContent = 'km';
    } else {
      $('turnDistNum').textContent = d < 10 ? '0' : String(Math.round(d / 10) * 10);
      $('turnDistUnit').textContent = 'm';
    }
    $('turnSvg').innerHTML = buildTurnSvg(next, desc, d, shown);
    $('turnList').innerHTML = buildTurnList(next, desc, d, k, shown);
    updateRoadPill();
    // 음성: 500m / 150m / 직전(30m)
    const ths = [500, 150, 30];
    let chosen = null;
    for (let i = 0; i < ths.length; i++) {
      const th = ths[i];
      if (d <= th && !S.ann.man.has(next.idx + ':' + th)) chosen = th;
    }
    if (chosen != null) {
      for (let i = 0; i < ths.length; i++) {
        if (ths[i] >= chosen) S.ann.man.add(next.idx + ':' + ths[i]);
      }
      speakManeuver(next, desc, k, d, chosen);
    }
  }

  function speakManeuver(next, desc, k, d, th) {
    const near = th === 30;
    const dd = Math.max(10, Math.round(d / 10) * 10) + '미터 앞';
    let phrase;
    if (desc.kind === 'arrive') {
      phrase = near ? '목적지에 도착했습니다.' : '목적지가 ' + fmtDist(d) + ' 앞입니다.';
    } else if (desc.kind === 'straight') {
      phrase = near ? '계속 직진입니다.' : dd + ', 계속 직진입니다.';
    } else {
      phrase = (near ? '잠시 후, ' : dd + ', ') + blockManeuverText(desc, k).voice + '입니다.';
    }
    speak(phrase);
  }

  /* ---------------- 카메라 경고 ---------------- */
  function findUpcomingCam(prog) {
    const list = S.route && S.route.warnCams;
    if (!list || !list.length) return null;
    let lo = 0, hi = list.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].rdist >= prog - 25) { ans = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (ans < 0) return null;
    const c = list[ans];
    if (c.rdist > prog + 500) return null;
    return c;
  }

  function setOverspeed(on, lim, speed) {
    const edge = $('overspeedEdge'), lab = $('overspeedLabel');
    if (on) {
      edge.classList.add('on');
      lab.classList.remove('hidden');
      $('overspeedLabelTxt').textContent = '제한 ' + lim + 'km/h' + (speed != null ? ' · 현재 ' + Math.round(speed) + 'km/h' : '');
      $('barSpeed').classList.add('over');
    } else {
      edge.classList.remove('on');
      lab.classList.add('hidden');
      $('barSpeed').classList.remove('over');
    }
  }

  function setSpeedLimitBadge(lim) {
    const el = $('camWarnLim');
    if (el && lim) el.textContent = String(lim);
  }

  function camLabelOf(c) {
    if (c.type === 2) return '구간단속';
    if (c.lim === 30) return '어린이 보호구역';
    return '과속 단속';
  }

  function updateCameraHud(speedKmh) {
    const warn = $('camWarn');
    if (!S.navActive || !S.route) {
      warn.classList.add('hidden');
      warn.classList.remove('over');
      setOverspeed(false);
      setSpeedLimitBadge(null);
      return;
    }
    const c = findUpcomingCam(S.progress);
    if (!c) {
      warn.classList.add('hidden');
      warn.classList.remove('over');
      setOverspeed(false);
      setSpeedLimitBadge(null);
      return;
    }
    const d = Math.max(0, c.rdist - S.progress);
    const lim = c.lim;
    const isPassing = d <= 20;
    const label = camLabelOf(c);
    $('camWarnLim').textContent = lim > 0 ? String(lim) : '!';
    $('camWarnDist').textContent = isPassing ? '통과!' : fmtDistShort(d);
    $('camWarnTitle').textContent = label;
    warn.classList.remove('hidden');
    setSpeedLimitBadge(lim > 0 ? lim : null);

    const over = (speedKmh != null && !isNaN(speedKmh) && lim > 0 && speedKmh > lim + 2 && d <= 500);
    setOverspeed(over, lim, speedKmh);
    if (over) warn.classList.add('over'); else warn.classList.remove('over');

    const key = Math.round(c.rdist) + '_' + lim + '_' + c.type;
    const ths = [500, 150, 40];
    let chosen = null;
    for (let i = 0; i < ths.length; i++) {
      if (d <= ths[i] && !S.ann.cam.has(key + ':' + ths[i])) chosen = ths[i];
    }
    if (chosen != null) {
      for (let i = 0; i < ths.length; i++) if (ths[i] >= chosen) S.ann.cam.add(key + ':' + ths[i]);
      const dd = Math.max(10, Math.round(d / 10) * 10);
      speak('전방 ' + dd + '미터, 시속 ' + lim + '킬로미터 ' + label + ' 구간입니다.');
      beep(2);
    }
    if (over && !S.ann.over.has(key)) {
      S.ann.over.add(key);
      speak('속도 초과! 제한속도 시속 ' + lim + '킬로미터입니다.');
      beep(4, 1040, 0.09);
    } else if (!over) {
      S.ann.over.delete(key);
    }
  }

  /* ---------------- HUD (하단 상태바) ---------------- */
  function shortDestName(d) {
    if (!d) return '';
    if (Math.abs(d.lat - FAVS.home.lat) < 0.0005 && Math.abs(d.lng - FAVS.home.lng) < 0.0005) return FAVS.home.label;
    if (Math.abs(d.lat - FAVS.work.lat) < 0.0005 && Math.abs(d.lng - FAVS.work.lng) < 0.0005) return FAVS.work.label;
    return d.name || '목적지';
  }

  function updateHudSpeed(speedKmh) {
    const el = $('barSpeed');
    if (!el) return;
    if (speedKmh == null || isNaN(speedKmh)) {
      el.textContent = '-- km/h';
      el.classList.remove('over');
    } else {
      el.textContent = Math.round(speedKmh) + ' km/h';
    }
  }

  function updateBottomBar() {
    if (!$('bottomBar')) return;
    if (!S.route || !S.navActive) {
      $('barArrive').textContent = '--:--';
      $('barMin').textContent = '--분';
      $('barDist').textContent = '--';
      $('barDest').textContent = S.destination ? shortDestName(S.destination) : '목적지를 선택하세요';
      return;
    }
    const rem = Math.max(0, S.route.totalDist - S.progress);
    const dur = S.route.duration * (S.route.totalDist > 0 ? rem / S.route.totalDist : 0);
    const min = Math.max(0, Math.round(dur / 60));
    const arr = new Date(Date.now() + dur * 1000);
    const hh = String(arr.getHours()).padStart(2, '0');
    const mm = String(arr.getMinutes()).padStart(2, '0');
    $('barArrive').textContent = hh + ':' + mm;
    $('barMin').textContent = min + '분';
    $('barDist').textContent = rem >= 1000 ? (rem / 1000).toFixed(1) + 'km' : Math.max(10, Math.round(rem / 10) * 10) + 'm';
    $('barDest').textContent = shortDestName(S.destination);
  }

  function updateRecenter() {
    const b = $('btnFollow');
    if (!b) return;
    b.classList.toggle('on', !!S.follow);
    const t = $('followTxt');
    if (t) t.textContent = S.follow ? '진행' : '북쪽';
    b.title = S.follow ? '진행 방향 추종 중 · 누르면 재중심' : '북쪽 고정 · 누르면 진행 방향 추종으로';
  }

  function recenterNow() {
    S.follow = true;
    S.userZoom = null;
    updateRecenter();
    if (S.route && S.navActive) {
      applyFollowView(S.pos.lat, S.pos.lng, drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed));
    } else if (S.map) {
      S.map.setView([S.pos.lat, S.pos.lng], Math.max(S.map.getZoom(), 14));
    }
  }

  /* ---------------- 위치 반영 (GPS / 시뮬 공용) ---------------- */
  function setPosition(lat, lng, heading, speedKmh, opts) {
    opts = opts || {};
    if (heading != null && !isNaN(heading)) S.pos.heading = heading;
    S.pos.lat = lat; S.pos.lng = lng; S.pos.speed = speedKmh;
    if (S.posMarker) {
      S.posMarker.setLatLng([lat, lng]);
      const el = S.posMarker.getElement();
      const rot = el && el.querySelector('.pos-rot');
      if (rot) rot.style.transform = 'rotate(' + Math.round(S.pos.heading) + 'deg)';
    }
    updateHudSpeed(speedKmh);

    if (S.route && S.navActive) {
      const p = projectToLine(lat, lng, S.route.line, S.route.cum);
      if (p.lateral <= 120 && p.dist >= S.progress - 120) {
        S.progress = Math.min(S.route.totalDist, p.dist);
      }
      const off = p.lateral > 65 && p.dist > 5;
      if (off) {
        if (!S.offRouteSince) S.offRouteSince = performance.now();
        else if (performance.now() - S.offRouteSince > 4000 && !S.rerouting && !S.sim.on) {
          S.offRouteSince = 0;
          if (!opts.fromReroute) rerouteFromHere(lat, lng);
        }
      } else S.offRouteSince = 0;

      updateTurnCard();
      updateCameraHud(speedKmh);
      updateBottomBar();
      updateRouteProgress();
      renderJunctionMarkers(false);
      if (S.follow && !opts.noCenter) {
        // 클로즈업 주행 뷰: 내 차 하단 1/3 + 굵은 경로선
        applyFollowView(lat, lng, followZoomFor(speedKmh));
      }
    } else {
      if (S.follow) S.map.setView([lat, lng], Math.max(S.map.getZoom(), 14), { animate: false });
    }
  }

  /* ---------------- GPS ---------------- */
  function startGeo() {
    if (!navigator.geolocation) { S.geoDenied = true; updateStatusLine(); return; }
    navigator.geolocation.watchPosition(onGeo, onGeoErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  }

  function onGeo(pos) {
    if (S.sim.on || S.rerouting) return;
    const c = pos.coords;
    const spd = (typeof c.speed === 'number' && isFinite(c.speed) && c.speed >= 0) ? Math.min(c.speed * 3.6, 250) : null;
    let hd = (typeof c.heading === 'number' && isFinite(c.heading)) ? c.heading : null;
    if ((hd == null || isNaN(hd)) && S.lastGeo) {
      const dd = hav(S.lastGeo.lat, S.lastGeo.lng, c.latitude, c.longitude);
      if (dd > 8) hd = bearing(S.lastGeo.lat, S.lastGeo.lng, c.latitude, c.longitude);
    }
    S.lastGeo = { lat: c.latitude, lng: c.longitude };
    const wasFallback = S.pos.source !== 'gps';
    S.pos.source = 'gps';
    S.geoDenied = false;
    setPosition(c.latitude, c.longitude, hd != null ? hd : S.pos.heading, spd);
    if (wasFallback && S.route && S.navActive && S.route.originWasFallback) {
      const d0 = hav(c.latitude, c.longitude, S.route.line[0][0], S.route.line[0][1]);
      if (d0 > 200) {
        computeRoute(S.destination, { lat: c.latitude, lng: c.longitude });
      } else {
        S.route.originWasFallback = false;
      }
    }
    updateStatusLine();
  }

  function onGeoErr() {
    S.geoDenied = true;
    if (S.pos.source !== 'gps') S.pos.source = 'fallback';
    updateStatusLine();
  }

  /* ---------------- 시뮬레이션 ---------------- */
  function updateSimTexts() {
    const t = S.sim.speed + ' km/h';
    if ($('simBarSpeed')) $('simBarSpeed').textContent = t;
    if ($('setSimSpeed')) $('setSimSpeed').textContent = t;
  }

  function changeSimSpeed(delta) {
    S.sim.speed = clamp(S.sim.speed + delta, 10, 160);
    updateSimTexts();
  }

  function startSim(fromHomeWork) {
    if (fromHomeWork) {
      unlockAudio();
      hideStartCard();
      const p = computeRoute({ name: FAVS.work.name, lat: FAVS.work.lat, lng: FAVS.work.lng }, { lat: FAVS.home.lat, lng: FAVS.home.lng });
      p.then((r) => { if (r) startSim(false); });
      return;
    }
    if (!S.route) { openDrawer('settings'); toast('먼저 목적지를 선택해 경로를 만드세요'); return; }
    unlockAudio();
    hideStartCard();
    S.sim.on = true;
    S.sim.s = 0;
    S.progress = 0;
    S.sim.last = performance.now();
    S.navActive = true;
    S.follow = true;
    S.userZoom = null;
    updateRecenter();
    $('simBar').classList.remove('hidden');
    updateSimTexts();
    clearInterval(S.sim.timer);
    S.sim.timer = setInterval(simTick, 150);
    applySimPos();
    speak('시뮬레이션을 시작합니다.');
    closeDrawer();
  }

  function stopSim(arrived) {
    S.sim.on = false;
    if (S.sim.timer) { clearInterval(S.sim.timer); S.sim.timer = null; }
    $('simBar').classList.add('hidden');
    if (!arrived) {
      S.pos.speed = null;
      updateHudSpeed(null);
      setOverspeed(false);
      setSpeedLimitBadge(null);
      $('camWarn').classList.add('hidden');
    }
    updateBottomBar();
  }

  function simTick() {
    if (!S.sim.on || !S.route) { stopSim(false); return; }
    const now = performance.now();
    let dt = (now - S.sim.last) / 1000;
    S.sim.last = now;
    dt = Math.min(dt, 0.4);
    S.sim.s += (S.sim.speed / 3.6) * dt;
    if (S.sim.s >= S.route.totalDist) {
      S.sim.s = S.route.totalDist;
      applySimPos();
      stopSim(true);
      return;
    }
    applySimPos();
  }

  function applySimPos() {
    if (!S.route) return;
    const p = pointAtDist(S.route, S.sim.s);
    setPosition(p.lat, p.lng, p.heading, S.sim.speed);
  }

  function simOverspeed() {
    if (!S.route) { openDrawer('settings'); toast('먼저 목적지를 선택해 경로를 만드세요'); return; }
    if (!S.sim.on) startSim(false);
    if (!S.route) return;
    const list = S.route.warnCams || [];
    const prog = S.sim.on ? S.sim.s : S.progress;
    let cam = null;
    for (let i = 0; i < list.length; i++) { if (list[i].rdist > prog + 30) { cam = list[i]; break; } }
    if (!cam) cam = list[0];
    if (!cam) { toast('이 경로에는 과속 단속 카메라가 없습니다'); return; }
    S.sim.s = Math.max(0, cam.rdist - 450);
    S.sim.speed = Math.min(160, cam.lim + 15);
    updateSimTexts();
    applySimPos();
  }

  /* ---------------- 검색 ---------------- */
  async function searchPlaces(q) {
    const results = [], seen = new Set();
    const add = (name, sub, lat, lng) => {
      if (!name || isNaN(lat) || isNaN(lng)) return;
      const k = lat.toFixed(5) + ',' + lng.toFixed(5);
      if (seen.has(k)) return;
      seen.add(k);
      results.push({ name: name, sub: sub || '', lat: lat, lng: lng });
    };
    try {
      const u = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=8&lat=' + S.pos.lat + '&lon=' + S.pos.lng;
      const d = await (await fetch(u)).json();
      const fs = d.features || [];
      for (let i = 0; i < fs.length; i++) {
        const f = fs[i], p = f.properties || {}, c = f.geometry.coordinates;
        const nm = p.name || p.street || p.city || q;
        const subParts = [p.street && p.street !== nm ? p.street : null, p.housenumber, p.district || p.city, p.state].filter(Boolean);
        add(nm, subParts.join(' '), c[1], c[0]);
      }
    } catch (e) { /* noop */ }
    if (results.length < 3) {
      try {
        const u = 'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(q) +
          '&format=jsonv2&accept-language=ko&limit=8&countrycodes=kr&viewbox=124.5,39.0,131.5,33.0&bounded=0';
        const d = await (await fetch(u, { headers: { Accept: 'application/json' } })).json();
        for (let i = 0; i < (d || []).length; i++) {
          const x = d[i];
          const parts = (x.display_name || '').split(',');
          add(x.name || parts[0], parts.slice(1, 4).join(', ').trim(), parseFloat(x.lat), parseFloat(x.lon));
        }
      } catch (e) { /* noop */ }
    }
    return results.slice(0, 12);
  }

  async function runSearch() {
    const q = $('searchInput').value.trim();
    if (!q) { $('searchInput').focus(); return; }
    const box = $('searchResults');
    $('searchHint').classList.add('hidden');
    box.innerHTML = '<div class="hint">검색 중…</div>';
    const list = await searchPlaces(q);
    if (!list.length) {
      box.innerHTML = '<div class="hint">" ' + esc(q) + ' " 검색 결과가 없습니다. 다른 이름으로 검색해 보세요.</div>';
      return;
    }
    box.innerHTML = '';
    list.forEach((r) => {
      const b = document.createElement('button');
      b.className = 'result-item';
      b.innerHTML = '<b>' + esc(r.name) + '</b><span>' + esc(r.sub || '') + '</span>';
      b.addEventListener('click', () => {
        computeRoute({ name: r.name, lat: r.lat, lng: r.lng, sub: r.sub });
      });
      box.appendChild(b);
    });
  }

  /* ---------------- 드로어 · 설정 · 정보 ---------------- */
  const PANEL_TITLES = { search: '목적지 검색', shortcut: '아이폰 단축어 설정법', settings: '설정 · 시뮬레이션', info: '카메라 데이터 정보' };

  function openDrawer(panel) {
    $('drawer').classList.remove('hidden');
    $('drawerMask').classList.remove('hidden');
    showPanel(panel || 'search');
  }
  function closeDrawer() {
    $('drawer').classList.add('hidden');
    $('drawerMask').classList.add('hidden');
  }
  function showPanel(name) {
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('hidden', p.id !== 'panel-' + name));
    document.querySelectorAll('.dnav').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
    $('drawerTitle').textContent = PANEL_TITLES[name] || '메뉴';
    if (name === 'settings') updateSimTexts();
    if (name === 'info') renderInfo();
    if (name === 'search') setTimeout(() => { try { $('searchInput').focus(); } catch (e) { } }, 80);
  }

  /* ---------------- 안내 종료 · 사이드바 접기 ---------------- */
  function stopNav() {
    if (!S.route && !S.navActive) { toast('진행 중인 안내가 없습니다'); return; }
    if (S.sim.on) stopSim(false);
    S.navActive = false;
    S.destination = null;
    S.route = null;
    S.progress = 0;
    S.juncProgress = -1;
    S.progDrawn = -1;
    S.roadGeo = null;
    S.ann = { man: new Set(), cam: new Set(), over: new Set(), arrived: false };
    if (S.routeCase) { S.map.removeLayer(S.routeCase); S.routeCase = null; }
    if (S.routeLine) { S.map.removeLayer(S.routeLine); S.routeLine = null; }
    if (S.routePassed) { S.map.removeLayer(S.routePassed); S.routePassed = null; }
    if (S.destMarker) { S.map.removeLayer(S.destMarker); S.destMarker = null; }
    if (S.juncLayer) S.juncLayer.clearLayers();
    $('camWarn').classList.add('hidden');
    $('camWarn').classList.remove('over');
    $('turnCard').classList.add('hidden');
    $('roadPill').classList.add('hidden');
    setOverspeed(false);
    setSpeedLimitBadge(null);
    updateBottomBar();
    updateRecenter();
    toast('안내를 종료했습니다');
  }

  function setSidebarCollapsed(on) {
    S.sbCollapsed = !!on;
    document.body.classList.toggle('sb-collapsed', S.sbCollapsed);
    const ex = $('btnExpand');
    if (ex) ex.classList.toggle('hidden', !S.sbCollapsed);
    if (S.map) setTimeout(() => S.map.invalidateSize(), 30);
  }

  function toggleVoice() {
    S.voiceOn = !S.voiceOn;
    const lbl = $('voiceLbl');
    if (lbl) lbl.textContent = S.voiceOn ? '소리 켬' : '소리 끔';
    const vb = $('btnVoice');
    if (vb) vb.classList.toggle('muted', !S.voiceOn);
    const t = $('setVoice');
    t.textContent = S.voiceOn ? 'ON' : 'OFF';
    t.classList.toggle('on', S.voiceOn);
    if (!S.voiceOn && 'speechSynthesis' in window) { try { speechSynthesis.cancel(); } catch (e) { } }
  }
  function toggleCam() {
    S.camShow = !S.camShow;
    const t = $('setCam');
    t.textContent = S.camShow ? 'ON' : 'OFF';
    t.classList.toggle('on', S.camShow);
    drawCorridorMarkers();
    renderMapCameras();
  }

  async function copyText(text, btn) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch (e) { /* noop */ }
    }
    const old = btn.textContent;
    btn.textContent = '복사됨 ✓';
    setTimeout(() => { btn.textContent = old; }, 1500);
  }

  function renderInfo() {
    const el = $('infoContent');
    const idx = S.camIndex;
    if (!idx) { el.innerHTML = '<div class="hint">데이터 정보를 불러오는 중…</div>'; return; }
    const tc = idx.typeCounts || {};
    const types = idx.types || {};
    const lc = idx.limitCounts || {};
    const limRows = Object.keys(lc).map((k) => k + 'km/h: ' + Number(lc[k]).toLocaleString('ko-KR') + '곳').join(' · ');
    let typeRows = '';
    Object.keys(types).forEach((k) => {
      typeRows += '<tr><td>' + esc(types[k]) + '</td><td>' + Number(tc[k] || 0).toLocaleString('ko-KR') + '곳</td></tr>';
    });
    const src = idx.sources || [];
    let srcHtml = '';
    src.forEach((s) => {
      srcHtml += '<p><b>' + esc(s.name) + '</b><br>' + esc(s.provider) + '<br>기준일: ' + esc(s.dataDate) +
        (s.rows ? ' · 원본 ' + Number(s.rows).toLocaleString('ko-KR') + '행' : '') +
        (s.added ? ' · 보충 ' + Number(s.added).toLocaleString('ko-KR') + '대' : '') +
        (s.used ? ' · 사용 ' + Number(s.used).toLocaleString('ko-KR') + '행' : '') + '</p>';
    });
    el.innerHTML =
      '<div class="card">' +
      '<div class="card-title">📸 탑재된 무인단속 카메라</div>' +
      '<p>총 <b>' + Number(idx.total).toLocaleString('ko-KR') + '곳</b> (30m 이내 중복 병합 후) · 생성일 ' + esc(idx.generatedAt || '') + '</p>' +
      '<p>속도 경고 대상(제한속도 값 보유): <b>' + Number(idx.warningCapable || 0).toLocaleString('ko-KR') + '곳</b><br>제한속도 미입력(0): ' + Number(idx.limitZero || 0).toLocaleString('ko-KR') + '곳</p>' +
      '<div class="legend-row"><span class="legend-swatch t0">50</span><span>속도 단속 (단속구분 1)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t1">50</span><span>신호·과속 단속 (단속구분 2)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t2">80</span><span>구간단속 (단속구분 99 + 구간정보)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t4">50</span><span>OpenStreetMap 보충</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t3"></span><span>기타(주정차·전용차로 등) — 속도 경고 없음</span></div>' +
      '<table><tr><th>유형</th><th>개수</th></tr>' + typeRows + '</table>' +
      '<p style="font-size:12px;color:#9fb0c8">제한속도 분포: ' + esc(limRows) + '</p>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">📚 데이터 출처</div>' + srcHtml +
      '<p><b>병합 규칙</b>: ' + esc(idx.dedupe || '') + '</p>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">⚠ 한계 · 주의</div>' +
      '<ul>' +
      '<li>실시간 교통체증 · 신호등 잔여시간은 포함되지 않습니다.</li>' +
      '<li>실시간 이동식(암행) 단속 위치는 포함되지 않습니다.</li>' +
      '<li>데이터 기준일 이후 새로 설치된 카메라는 반영되지 않을 수 있습니다.</li>' +
      '<li>원천의 「단속구분」 코드 정의는 공개되어 있지 않아, 유형 분류는 데이터 패턴(제한속도·구간정보 유무)을 기준으로 한 자체 해석입니다. 실제 단속 내용은 현장 표지판과 관리기관이 기준입니다.</li>' +
      '<li>위치·제한속도는 공개자료 기준이므로 현장과 다를 수 있습니다. 참고용으로만 사용하세요.</li>' +
      '<li>구간단속은 시점·종점 위치만 표시하며 평균속도 구간 계산은 하지 않습니다.</li>' +
      '</ul>' +
      '</div>';
  }

  /* ---------------- URL 파라미터 (아이폰 단축어) ---------------- */
  async function handleUrlParams() {
    const p = new URLSearchParams(location.search);
    const q = (p.get('q') || '').trim();
    const lat = parseFloat(p.get('lat'));
    const lng = parseFloat(p.get('lng'));
    const name = (p.get('name') || '').trim();
    if (isFinite(lat) && isFinite(lng)) {
      computeRoute({ name: name || '목적지', lat: lat, lng: lng });
    } else if (q) {
      setStatus('"' + q + '" 검색 중…');
      const list = await searchPlaces(q);
      if (list.length) {
        const r = list[0];
        computeRoute({ name: r.name, lat: r.lat, lng: r.lng, sub: r.sub });
      } else {
        toast('"' + q + '" 검색 결과가 없습니다');
        setStatus('검색 결과 없음 — 목적지 버튼으로 검색하세요');
      }
    }
  }

  /* ---------------- 첫 화면 목적지 검색 (자동완성) ---------------- */
  function hasUrlDest() {
    const p = new URLSearchParams(location.search);
    const la = parseFloat(p.get('lat')), ln = parseFloat(p.get('lng'));
    return (isFinite(la) && isFinite(ln)) || !!((p.get('q') || '').trim());
  }

  function ssRun(q) {
    const box = $('ssResults');
    if (!box) return;
    q = (q || '').trim();
    const seq = ++S.ss.seq;
    if (q.length < 1) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<div class="ss-hint">검색 중…</div>';
    searchPlaces(q).then((list) => {
      if (seq !== S.ss.seq) return;
      if (!list.length) { box.innerHTML = '<div class="ss-hint">"' + esc(q) + '" 검색 결과가 없습니다. 다른 이름으로 찾아보세요.</div>'; return; }
      box.innerHTML = '';
      list.slice(0, 8).forEach((r) => {
        const b = document.createElement('button');
        b.className = 'ss-result';
        b.innerHTML = '<b>' + esc(r.name) + '</b><span>' + esc(r.sub || '') + '</span>';
        b.addEventListener('click', () => ssPick(r));
        box.appendChild(b);
      });
    });
  }

  function ssPick(r) {
    unlockAudio();
    hideStartCard();
    computeRoute({ name: r.name, lat: r.lat, lng: r.lng, sub: r.sub }, null, { followNow: true });
  }

  function bindStartSearch() {
    const inp = $('ssInput'), btn = $('ssBtn');
    if (!inp) return;
    inp.addEventListener('input', () => {
      clearTimeout(S.ss.timer);
      const v = inp.value;
      if (!v.trim()) { S.ss.seq++; $('ssResults').classList.add('hidden'); return; }
      S.ss.timer = setTimeout(() => ssRun(v), 250);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.ss.timer); ssRun(inp.value); }
    });
    if (btn) btn.addEventListener('click', () => { clearTimeout(S.ss.timer); ssRun(inp.value); try { inp.focus(); } catch (e) { /* noop */ } });
    document.querySelectorAll('.ss-chip').forEach((b) => b.addEventListener('click', () => { unlockAudio(); startFav(b.dataset.fav); }));
  }

  /* ---------------- 즐겨찾기 ---------------- */
  function startFav(key) {
    const f = FAVS[key];
    if (!f) return;
    unlockAudio();
    hideStartCard();
    computeRoute({ name: f.name, lat: f.lat, lng: f.lng }, null, { followNow: true });
    closeDrawer();
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bindUI() {
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    bindStartSearch();

    $('btnSearch').addEventListener('click', () => openDrawer('search'));
    $('btnMore').addEventListener('click', () => openDrawer('settings'));
    $('btnFavHome').addEventListener('click', () => startFav('home'));
    $('btnFavWork').addEventListener('click', () => startFav('work'));
    $('btnCollapse').addEventListener('click', () => setSidebarCollapsed(true));
    $('btnExpand').addEventListener('click', () => setSidebarCollapsed(false));
    $('btnReroute').addEventListener('click', () => {
      if (!S.destination) { toast('먼저 목적지를 선택하세요'); openDrawer('search'); return; }
      toast('현재 위치에서 다시 계산합니다');
      computeRoute(S.destination, { lat: S.pos.lat, lng: S.pos.lng });
    });
    $('btnFit').addEventListener('click', () => {
      if (S.route) fitRoute(S.route); else toast('표시할 경로가 없습니다');
    });
    $('btnStop').addEventListener('click', stopNav);

    $('drawerClose').addEventListener('click', closeDrawer);
    $('drawerMask').addEventListener('click', closeDrawer);
    document.querySelectorAll('.dnav').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.panel)));
    document.querySelectorAll('.fav-chip').forEach((b) => b.addEventListener('click', () => startFav(b.dataset.fav)));

    $('searchBtn').addEventListener('click', runSearch);
    $('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

    $('btnVoice').addEventListener('click', toggleVoice);
    $('setVoice').addEventListener('click', toggleVoice);
    $('setCam').addEventListener('click', toggleCam);
    $('btnTheme').addEventListener('click', toggleTheme);

    $('btnFollow').addEventListener('click', recenterNow);
    $('btnMyLoc').addEventListener('click', recenterNow);
    $('btnZoomIn').addEventListener('click', () => { if (S.map) S.map.zoomIn(0.5); });
    $('btnZoomOut').addEventListener('click', () => { if (S.map) S.map.zoomOut(0.5); });

    $('simStart').addEventListener('click', () => startSim(false));
    $('simHomeWork').addEventListener('click', () => startSim(true));
    $('setSimDown').addEventListener('click', () => changeSimSpeed(-10));
    $('setSimUp').addEventListener('click', () => changeSimSpeed(10));
    $('setSimOverspeed').addEventListener('click', simOverspeed);
    $('simBarDown').addEventListener('click', () => changeSimSpeed(-10));
    $('simBarUp').addEventListener('click', () => changeSimSpeed(10));
    $('simBarOver').addEventListener('click', simOverspeed);
    $('simBarStop').addEventListener('click', () => stopSim(false));

    $('urlTplQ').textContent = NAV_BASE + '?q=';
    $('urlTplLat').textContent = NAV_BASE + '?lat=35.1157&lng=129.0399&name=' + encodeURIComponent('부산역');
    $('copyTplQ').addEventListener('click', (e) => copyText(NAV_BASE + '?q=', e.currentTarget));
    $('copyTplLat').addEventListener('click', (e) => copyText(NAV_BASE + '?lat=35.1157&lng=129.0399&name=' + encodeURIComponent('부산역'), e.currentTarget));

    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
    window.addEventListener('resize', () => { if (S.map) S.map.invalidateSize(); });
  }

  /* ---------------- 시작 ---------------- */
  function init() {
    let savedTheme = null;
    try { savedTheme = localStorage.getItem(THEME_KEY); } catch (e) { /* noop */ }
    applyTheme(savedTheme || 'liberty', { mapNotReady: true });
    initMap();
    bindUI();
    updateHudSpeed(null);
    updateBottomBar();
    updateStatusLine();
    updateRecenter();
    loadIndex();
    startGeo();
    if (hasUrlDest()) {
      $('startSearch').classList.add('hidden');
      handleUrlParams();
    } else {
      $('startSearch').classList.remove('hidden');
      setTimeout(() => { try { $('ssInput').focus(); } catch (e) { /* noop */ } }, 180);
    }
    setInterval(updateBottomBar, 15000);
    window.__nav = S;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
