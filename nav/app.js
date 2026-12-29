/* ============================================================
   제로 웹내비 — 테슬라 웹브라우저용 내비게이션
   - 지도: 네이버 지도 JS API v3 (NCP Maps Web Dynamic Map, ncpKeyId) + 실시간 교통 레이어
   - 경로/교차로: OSRM (router.project-osrm.org)
   - 카메라: 공공데이터포털 전국무인교통단속카메라표준데이터 + OSM 보충
   - 목적지 검색 · 코너 1층 상가명: 카카오 Places SDK(services) 최우선 → 실패/0건 시 OpenStreetMap Overpass/Photon 폴백
   ============================================================ */
(function () {
  'use strict';

  const HOME = { lat: 35.328777, lng: 129.016582, name: '우리집 · 양산 물금 우미린' };
  const FAVS = {
    home: { label: '우리집', icon: '🏠', name: '우리집 · 양산 물금 우미린', lat: 35.328777, lng: 129.016582 },
    work: { label: '원타워', icon: '🏢', name: '동래구 원타워', lat: 35.2073839, lng: 129.0741188 }
  };
  /* ⭐ 즐겨찾기 저장소 (localStorage) — 초기 기본값: 원타워 1개 */
  const FAV_STORE_KEY = 'nav_favorites_v1';
  const DEFAULT_FAVS = [
    { id: 'fav_work', name: '원타워', sub: '부산 동래구 중앙대로1335번길 63', lat: 35.2073839, lng: 129.0741188 }
  ];
  function copyDefaultFavs() { return DEFAULT_FAVS.map((f) => ({ id: f.id, name: f.name, sub: f.sub, lat: f.lat, lng: f.lng })); }
  function loadFavs() {
    try {
      const raw = localStorage.getItem(FAV_STORE_KEY);
      if (raw == null) return copyDefaultFavs();
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return copyDefaultFavs();
      return arr.filter((it) => it && it.name && isFinite(+it.lat) && isFinite(+it.lng)).map((it, i) => ({
        id: String(it.id || ('fav_' + Date.now().toString(36) + '_' + i)),
        name: String(it.name).slice(0, 24),
        sub: String(it.sub || '').slice(0, 80),
        lat: +it.lat, lng: +it.lng
      }));
    } catch (e) { return copyDefaultFavs(); }
  }
  function storeFavs() {
    try { localStorage.setItem(FAV_STORE_KEY, JSON.stringify(FAV_LIST)); return true; }
    catch (e) { toast('즐겨찾기를 저장하지 못했습니다'); return false; }
  }
  let FAV_LIST = loadFavs();
  /* 🛣️ v52: 경유지 — 최대 5곳 · 메모리 전용(localStorage 저장 안 함 · 안내 종료 시 자동 초기화) */
  const WP_MAX = 5;
  let WP_LIST = [];
  /* 🔊 내비 안내 음량(v37) — 이 기기 localStorage(nav_voice_vol_v1, 기본 100%) */
  const VOICE_VOL_KEY = 'nav_voice_vol_v1';
  /* v57: 음성 안내 ON/OFF 저장 — 최초 방문(저장값 없음)은 음소거(false) 기본값 */
  const VOICE_ON_KEY = 'nav_voice_on_v1';
  function loadVoiceOn() {
    try {
      const raw = localStorage.getItem(VOICE_ON_KEY);
      if (raw == null) return false;
      return raw === '1';
    } catch (e) { return false; }
  }
  function saveVoiceOn(on) { try { localStorage.setItem(VOICE_ON_KEY, on ? '1' : '0'); } catch (e) { /* noop */ } }
  function loadVoiceVol() {
    try {
      const raw = localStorage.getItem(VOICE_VOL_KEY);
      if (raw == null) return 100;
      const v = Number(raw);
      return (isFinite(v) && v >= 0 && v <= 100) ? Math.round(v) : 100;
    } catch (e) { return 100; }
  }
  /* 📷 v61: 사용자 등록 단속카메라 — 좌하단 고스트 버튼으로 운전 중 추가 · 제한속도 원터치 수정 · 이 기기 localStorage(nav_user_cams_v1) */
  const USER_CAM_KEY = 'nav_user_cams_v1';
  const USER_CAM_SPEEDS = [30, 50, 60, 100]; // v62: 세로 스택에 보여 주는 제한속도 4개(30·50·60·100)
  const USER_CAM_LIMS = [0, 30, 50, 60, 70, 80, 90, 100, 110]; // 0 = 박스형(제한속도 없음) · v61에 저장된 70·80·90·110도 그대로 읽어 들인다
  const USER_CAM_AUTO_CLOSE_MS = 7000; // 아무 입력 없으면 자동 닫힘(카메라는 유지)
  const USER_CAM_SAVE_CLOSE_MS = 900;  // 속도 칩 선택 후 자동 닫힘
  function loadUserCams() {
    try {
      const raw = localStorage.getItem(USER_CAM_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter((it) => it && it.id && isFinite(+it.lat) && isFinite(+it.lng)).map((it) => {
        const lim = Number(it.lim);
        return {
          id: String(it.id),
          lat: +it.lat, lng: +it.lng,
          lim: USER_CAM_LIMS.indexOf(lim) >= 0 ? lim : 0,
          booth: 1,
          name: String(it.name || '[내등록] 박스형').slice(0, 40),
          ts: +it.ts || Date.now()
        };
      });
    } catch (e) { return []; }
  }
  const GRID = 0.2;
  /* 🧭 v50: 3D 주행 뷰 — CSS 원근 기울기(perspective 1050px · rotateX 38° · scale 1.6) 상수
     scale 1.6 은 기울인 평면이 화면 위쪽(지평선 부근)까지 덮이도록 지도를 조금 확대하는 값.
     컨테이너 크기(layoutMapFrame)도 이 원근 기하로 화면 네 모서리를 역투영해 계산한다. */
  const TILT = { d: 1050, deg: 38, scale: 1.6 };
  const TILT_COS = Math.cos(TILT.deg * Math.PI / 180);
  const TILT_SIN = Math.sin(TILT.deg * Math.PI / 180);
  const VIEW3D_KEY = 'nav_view3d_v1';
  // v57: 최초 방문(저장값 없음)은 3D 주행 뷰 기본값 · 사용자가 2D/3D 를 고르면 그 값 유지
  function loadView3d() {
    try {
      const raw = localStorage.getItem(VIEW3D_KEY);
      if (raw == null) return true;
      return raw === '1';
    } catch (e) { return true; }
  }
  // v47: 어린이보호구역 (schoolzones/, 0.2° 격자 타일) — 법령 기본 반경 300m · 경로 좌우 120m 이내 매칭
  const SZ_GRID = 0.2;
  const SZ_RADIUS = 300;
  const SZ_SHOW_BEFORE = 200;
  const SZ_CORRIDOR = 120;
  const R_EARTH = 6371000;
  const NAV_BASE = location.origin + location.pathname.replace(/index\.html$/, '');
  const OSRM_PRIMARY = 'https://router.project-osrm.org/route/v1/driving/';
  const OSRM_FALLBACK = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
  const OVERPASS_FALLBACK = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
  const $ = (id) => document.getElementById(id);

  const S = {
    map: null, naverReady: false, mapFailed: false, mapErrorMsg: '', tilesLoaded: false,
    trafficLayer: null, trafficOn: false, infoWin: null,
    routeCase: null, routeLine: null, routePassed: null, routePassedCase: null, routeLL: null,
    arrowCls: null, arrowOverlay: null, arrowNodes: [], arrowItems: [],
    arrowZoom: -1, arrowProg: -1, arrowSpacing: 0, arrowMinAhead: 0, arrowRoute: null, arrowZoomTimer: null,
    posMarker: null, destMarker: null,
    camMarkers: [], corridorMarkers: [],
    autoView: false, userZoom: null, userZooming: false, overview: false,
    progDrawn: -1, roadGeo: null, roadGeoBusy: false, roadGeoLastTry: 0, sbCollapsed: false,
    camIndex: null, tiles: new Map(), tilePromises: new Map(), loadedCamCount: 0, mapShown: 0,
    mobileCams: null, mobileIndex: null, mobilePromise: null, // v60: 이동식·박스형 단속 지점 (cameras/mobile_box.json 1회 fetch)
    userCams: loadUserCams(), userCamEdit: { id: '', timer: null }, // v61: 사용자 등록 단속카메라(localStorage nav_user_cams_v1) + 제한속도 수정 바
    pos: { lat: HOME.lat, lng: HOME.lng, heading: 0, speed: null, source: 'fallback' },
    follow: true,
    mapWrap: null, frame: null, mapRot: 0,
    view3d: loadView3d(), tiltApplied: false, routeFit: false,
    rot: { raf: 0, active: false, from: 0, to: 0, t0: 0, dur: 0 },
    dragJustEnded: 0,
    route: null, progress: 0, navActive: false, destination: null,
    voiceOn: loadVoiceOn(), voiceVol: loadVoiceVol(), camShow: true,
    audioCtx: null, audioUnlocked: false, masterGain: null, audioEl: null, curClip: null,
    activeNodes: [], etaBufs: new Map(), etaPlan: null, camBufs: new Map(), camPlan: null,
    lastAudioErr: '', autoBlockToastShown: false, autoBlockBound: false, ttsBroken: false,
    voice: { prio: 0, until: 0, speaking: false, lastOver: 0, curName: '', seq: 0, startGuardUntil: 0, lastSpokenAt: 0 },
    parkSeq: 0, parkItems: [],
    chargeSeq: 0, chargeItems: [],
    sim: { on: false, s: 0, speed: 50, last: 0, timer: null },
    ss: { timer: null, seq: 0 },
    favPick: null, favTimer: null, favSeq: 0,
    wpMarkers: [], wpPick: null, wpTimer: null, wpSeq: 0, wpRecomputeTimer: 0, wpApplying: false,
    ann: { man: new Set(), cam: new Set(), over: new Set(), camPass: new Set(), camWatched: null, arrived: false },
    camSec: { key: '', t: 0, prog: 0, sumD: 0, sumT: 0 },
    offRouteSince: 0, rerouting: false, lastRerouteAt: 0, rerouteRetry: null, // v54: 경로 이탈 30m·2초 자동 재탐색 · 8초 쿨다운 · 실패 시 4초 후 1회 재시도
    turnAdv: { nearIdx: 0, headingAtNear: null, advancedIdx: 0 }, // v57: 좌/우 전환 후 턴 카드 즉시 다음 step 전환
    geoDenied: false, lastGeo: null, moveTimer: null, zoomTimer: null,
    toastTimer: null,
    shopCache: new Map(), shopPending: new Map(), shopToken: 0, shopNet: { ovFail: 0, kkFail: 0 },
    kakaoPlaces: null, kakaoReady: false, kakaoLoading: false, kakaoErr: '', kakaoReadyP: null, kakaoReadyResolve: null,
    remoteOn: true, remoteCh: '',
    remote: { es: null, seq: 0, startedAt: 0, lastTime: 0, seen: {}, sseOpen: false, pollOk: false, pollBusy: false, pollTimer: null, openTimer: null },
    // 🚦 실시간 신호등 (키는 이 기기 localStorage에만 저장 · 공개 저장소에 없음)
    tl: { key: '', loaded: false, loading: false, regions: [], regionLabel: '', active: null, data: null, pageMap: null,
      lastFetchAt: 0, lastFetchId: '', fetchBusy: false, failCount: 0, failUntil: 0, timer: null },
    // 🚗 실시간 카카오모빌리티 길찾기 (v39 · 키는 이 기기 localStorage에만 저장)
    km: { key: '' }, routeSource: '',
    // 🛣️ v46: 전국 고속도로 하이패스 차로 (tollgates/hipass.json · 정적 데이터)
    hipass: null, hipassP: null, hipassIdx: null,
    // 🚸 v47: 전국 어린이보호구역 (schoolzones/*.json · 0.2° 격자 타일) + 경로 위 노란 구간선
    szIndex: null, szTiles: new Map(), szTilePromises: new Map(), szLoaded: 0, szLines: []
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
    return { 0: '속도 단속', 1: '신호·과속 단속', 2: '구간단속', 3: '기타(주정차·박스·이동식 등)', 4: 'OpenStreetMap 보충', 5: '이동식·박스형(부스)' }[t] || '단속';
  }

  /* ---------------- 지도 기하 ---------------- */
  // 경로 폴리라인에 점을 투영: 경로상 거리(routeDist), 옆거리(lateral)
  // v57: progWin(현재 S.progress)이 주어지면 경로상 그 앞뒤 구간 우선 창(–120m ~ +350m) 안에서만 먼저 매칭해
  //  입체 램프에서 겹치는 다른 층·반대편 경로선으로 점프하지 않게 한다. 창 안 매칭이 120m 넘게 멀 때만 전체 재탐색(40m 이내일 때만 채택).
  function projectToLine(lat, lng, line, cum, segIdx, progWin) {
    const ky = 110540, kx = Math.cos(lat * Math.PI / 180) * 111320;
    const px = lng * kx, py = lat * ky;
    let bestD2 = Infinity;
    let best = { dist: 0, lateral: Infinity, side: 0, lat: lat, lng: lng, seg: 0 };
    let winLo = -Infinity, winHi = Infinity; // v57: 창 매칭 중에는 후보 거리도 창 안으로 제한
    const test = (i) => {
      const a = line[i], b = line[i + 1];
      const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky;
      const dx = bx - ax, dy = by - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / L2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const candDist = cum[i] + (cum[i + 1] - cum[i]) * t;
      if (candDist < winLo || candDist > winHi) return;
      const qx = ax + dx * t, qy = ay + dy * t;
      const d2 = (px - qx) * (px - qx) + (py - qy) * (py - qy);
      if (d2 < bestD2) {
        bestD2 = d2;
        // v56: 진행 방향 기준 부호 있는 횡거리(m) — 오른쪽(+) / 왼쪽(-) (우측통행 → 오른쪽 = 내 차선)
        const cross = dx * (py - qy) - dy * (px - qx);
        const segLen = Math.sqrt(L2);
        best = {
          dist: candDist,
          lateral: Math.sqrt(d2),
          side: segLen > 0 ? -cross / segLen : 0,
          lat: a[0] + (b[0] - a[0]) * t,
          lng: a[1] + (b[1] - a[1]) * t,
          seg: i
        };
      }
    };
    let windowTried = false;
    if (progWin != null && isFinite(progWin) && cum && cum.length === line.length && line.length > 1) {
      windowTried = true;
      winLo = progWin - 120; winHi = progWin + 350;
      const lo0 = winLo, hi0 = winHi;
      let lo = 0, hi = line.length - 2;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid + 1] <= lo0) lo = mid + 1; else hi = mid; }
      let end = lo;
      while (end < line.length - 2 && cum[end] < hi0) end++;
      for (let i = lo; i <= end; i++) test(i);
      winLo = -Infinity; winHi = Infinity;
      if (bestD2 !== Infinity && Math.sqrt(bestD2) <= 120) return best;
    }
    const winBest = best, winD2 = bestD2;
    if (windowTried) { bestD2 = Infinity; best = { dist: 0, lateral: Infinity, side: 0, lat: lat, lng: lng, seg: 0 }; }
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
    if (windowTried && winD2 !== Infinity && (bestD2 === Infinity || Math.sqrt(bestD2) > 40)) return winBest;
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

  // Web Mercator 픽셀 좌표 (줌 z에서 세계 크기 = 256 * 2^z). 네이버 지도 EPSG3857 타일과 동일.
  const TILE_SIZE = 256;
  function llToWorld(lat, lng, zoom) {
    const s = TILE_SIZE * Math.pow(2, zoom);
    const x = (lng + 180) / 360 * s;
    const sin = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s;
    return { x: x, y: y };
  }
  function worldToLl(x, y, zoom) {
    const s = TILE_SIZE * Math.pow(2, zoom);
    const lng = x / s * 360 - 180;
    const n = Math.PI - 2 * Math.PI * y / s;
    const lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat: lat, lng: lng };
  }

  /* ---------------- 네이버 지도 초기화 ---------------- */
  function toLatLng(lat, lng) { return new naver.maps.LatLng(lat, lng); }

  function showMapError(msg) {
    S.mapFailed = true;
    S.mapErrorMsg = String(msg || '네이버 지도 오류');
    const el = $('mapError');
    if (el) {
      el.innerHTML = '<b>🗺️ 네이버 지도 오류</b><span>' + esc(S.mapErrorMsg) + '</span>' +
        '<small>NCP 콘솔 → Maps → Web Dynamic Map의 Client ID와 Web 서비스 URL(https://kdyqkqh-prog.github.io) 등록 상태, 네트워크를 확인하세요.</small>';
      el.classList.remove('hidden');
    }
    updateStatusLine();
  }
  function onMapAuthFail() {
    if (S.mapFailed) return;
    showMapError(window.__navMapError || '네이버 지도 인증 실패 — Client ID와 웹 서비스 URL 등록을 확인하세요.');
  }

  // v50: 내 차 마커 회전 — 3D 기울기 중에는 #mapTilt 의 rotateX(38°)·scale(1.6)를 2D 변환으로 상쇄
  // (mapWrap rotate(-h) × pos-rot rotate(h) = 0 → 남는 건 cos38 세로 압축과 1.6 확대뿐이라 scaleY·scale 로 되돌린다)
  function posRotTransform(h) {
    const r = 'rotate(' + Math.round(h || 0) + 'deg)';
    if (!S.tiltApplied) return r;
    return r + ' scale(' + (1 / TILT.scale).toFixed(4) + ', ' + (1 / (TILT.scale * TILT_COS)).toFixed(4) + ')';
  }
  // v51: 내 차 마커 = 실제 우리 아들 얼굴 + 보라 모자 스티커(assets/mycar-baby.png) + 위쪽(12시) 방향 화살촉
  //  · .pos-rot(화살촉)은 v50 처럼 rotate(h) 로 #mapWrap rotate(-h) 를 상쇄 → Heading-Up 에서 항상 12시(진행 방향)를 본다
  //  · .pos-baby(얼굴)는 --map-rot-inv(-S.mapRot) 로 지도 회전을 상쇄 → 2D/3D·정북 어느 상태에서도 아기 얼굴이 항상 똑바로(0deg)
  function posIcon(h) {
    return {
      content: '<div class="pos-ico">' +
        '<img class="pos-baby" src="assets/mycar-baby.png" alt="" draggable="false" aria-hidden="true">' +
        '<div class="pos-rot" style="transform:' + posRotTransform(h) + '">' +
        '<svg class="pos-dir" viewBox="0 0 24 18" width="24" height="19" aria-hidden="true">' +
        '<path d="M12 1.8 L21.2 14.6 Q22.3 16.2 20.4 16.2 L3.6 16.2 Q1.7 16.2 2.8 14.6 Z" fill="#2563eb" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>' +
        '</svg></div></div>',
      size: new naver.maps.Size(78, 92),
      anchor: new naver.maps.Point(39, 46)
    };
  }
  /* v52: 경유지 번호 마커 (1~5 · 주황 원형) */
  function wpIcon(n) {
    return {
      content: '<div class="wp-ico"><div class="wp-pin">' + n + '</div></div>',
      size: new naver.maps.Size(46, 46),
      anchor: new naver.maps.Point(23, 23)
    };
  }
  function destIcon() {
    return {
      content: '<div class="dest-ico"><div class="dest-pin">🏁</div></div>',
      size: new naver.maps.Size(46, 46),
      anchor: new naver.maps.Point(23, 23)
    };
  }

  /* ---------------- Heading-Up 지도 회전 ----------------
     네이버 지도 JS API v3에는 지도 회전이 없으므로 #mapWrap을 화면 전체 대각선보다 크게 배치하고
     내 차 위치 화면 좌표(가로 50% · 세로 78%)를 회전 피벗으로 CSS rotate(-heading)을 건다.
     지도 중심이 곧 피벗(래퍼 중심)이므로 추종 중에는 “지도 중심 = 내 차 위치”만 유지하면,
     어떤 각도로 돌려도 내 차는 항상 (50%, 78%)에 있고 화살표(pos-rot heading)는 화면 12시(↑)를 본다. */
  const CAR_PIVOT = { x: 0.5, y: 0.71 }; // v57: 78% → 71% (아기 얼굴 마커 아래 여백만큼 위로)
  function normDeg(d) { d = ((d % 360) + 360) % 360; return d > 180 ? d - 360 : d; }
  function shortestDelta(from, to) { return ((((to - from) % 360) + 540) % 360) - 180; }

  function tiltWanted() {
    // 3D 는 주행 추종(Heading-Up) 중에만 — 전체 보기(overview)·경로 전체 맞춤(fitRoute)·첫 검색 화면·정지 중·드래그로 정북 고정 시엔 2D 로 펴진다
    return !!(S.view3d && S.route && S.navActive && S.follow && !S.overview && !S.routeFit && S.map && !S.mapFailed);
  }
  // v50: #mapWrap 컨테이너 크기가 바뀌면(2D↔3D · 창 크기 변경) 네이버 지도에도 새 크기를 알려준다
  // (refresh() 만으로는 네이버 내부 getSize() 가 예전 크기 그대로여서 지도 중심·타일이 어긋난다)
  function syncMapSizeToFrame() {
    if (!S.map || S.mapFailed || !S.frame) return;
    try {
      if (typeof S.map.setSize === 'function' && window.naver && naver.maps && typeof naver.maps.Size === 'function') {
        S.map.setSize(new naver.maps.Size(S.frame.M, S.frame.M));
      } else if (typeof S.map.autoResize === 'function') {
        S.map.autoResize();
      }
    } catch (e) { /* noop */ }
    try { if (typeof S.map.refresh === 'function') S.map.refresh(); } catch (e) { /* noop */ }
    // v52: 지도 크기가 바뀌면 화살표도 새 투영으로 다시 배치
    if (S.route) { try { layoutRouteArrows(true); } catch (e) { /* noop */ } }
  }
  // 3D 원근 기울기 상태를 body.view3d 로 반영 (0.35s CSS transition). 바뀜이 있을 때만 레이아웃·마커를 갱신
  function applyMapTilt() {
    const on = tiltWanted();
    if (on === S.tiltApplied) return false;
    S.tiltApplied = on;
    document.body.classList.toggle('view3d', on);
    layoutMapFrame(); // 3D 는 원근으로 화면 네 모서리까지 덮을 만큼 지도 컨테이너를 크게
    syncMapSizeToFrame();
    // 크기가 바뀌면 지도 중심이 내 차에서 벗어나므로(네이버가 새 중심을 컨테이너 중앙으로 재배치) 추종 중이면 다시 내 차로
    if (S.route && S.navActive && S.follow && !S.overview && !S.routeFit) applyFollowView(S.pos.lat, S.pos.lng, followZoomFor(S.sim.on ? S.sim.speed : S.pos.speed));
    updatePosMarker(S.pos.lat, S.pos.lng, S.pos.heading); // 내 차 스케일·세로 보정 갱신
    updateViewButtons();
    if (S.route) { try { layoutRouteArrows(true); } catch (e) { /* noop */ } } // v52: 3D 역보정·판 좌표 재적용
    return true;
  }
  // 3D 원근 투영에서 화면 네 모서리를 덮는 데 필요한 기울인 평면 반지름(px) → 컨테이너 한 변 M
  function tiltFrameM(W, H, px, py) {
    const d = TILT.d, c = TILT_COS, s = TILT_SIN;
    let rMax = 0;
    const pts = [[0, 0], [W, 0], [0, H], [W, H]];
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i][0] - px, dy = pts[i][1] - py;
      let yp, xp;
      if (dy < 0) {
        const t = (-dy) * d / (c * d - (-dy) * s); // 피벗 위쪽: 화면 dy 에 대응하는 기울인 평면의 y
        yp = t; xp = Math.abs(dx) * (d + t * s) / d;
      } else {
        yp = dy * d / (c * d + dy * s);
        xp = Math.abs(dx) * (d - yp * s) / d;
      }
      const r = Math.sqrt(xp * xp + yp * yp);
      if (r > rMax) rMax = r;
    }
    return Math.ceil(2 * rMax / TILT.scale * 1.05 + 48);
  }

  function layoutMapFrame() {
    const W = window.innerWidth, H = window.innerHeight;
    const px = W * CAR_PIVOT.x, py = H * CAR_PIVOT.y;
    let maxD = 0;
    const corners = [[0, 0], [W, 0], [0, H], [W, H]];
    for (let i = 0; i < corners.length; i++) {
      const d = Math.sqrt(Math.pow(corners[i][0] - px, 2) + Math.pow(corners[i][1] - py, 2));
      if (d > maxD) maxD = d;
    }
    // 피벗에서 가장 먼 모서리까지의 거리 × 2 + 여유 → 어떤 각도로 회전해도 모서리에 빈 곳이 1px도 안 생긴다
    let M = Math.ceil(maxD * 2 + 48);
    if (S.tiltApplied) M = Math.max(M, tiltFrameM(W, H, px, py));
    S.frame = { W: W, H: H, px: px, py: py, M: M };
    const w = $('mapWrap');
    if (w) {
      S.mapWrap = w;
      w.style.left = (px - M / 2) + 'px';
      w.style.top = (py - M / 2) + 'px';
      w.style.width = M + 'px';
      w.style.height = M + 'px';
      applyMapRot(S.mapRot);
    }
  }

  function applyMapRot(deg) {
    S.mapRot = normDeg(deg);
    const w = S.mapWrap || $('mapWrap');
    if (w) {
      if (S.mapRot) {
        w.style.transform = 'rotate(' + S.mapRot.toFixed(3) + 'deg)';
        w.style.setProperty('--map-rot-inv', normDeg(-S.mapRot).toFixed(3) + 'deg');
      } else {
        w.style.transform = 'none';
        w.style.setProperty('--map-rot-inv', '0deg');
      }
    }
    applyMapTilt(); // v50: 3D 기울기 상태 갱신(바뀐 게 없으면 즉시 반환)
    // v52: 회전각이 바뀌면 화살표 판정·좌표를 다시 계산(회전 중에도 파란선 정중앙 유지)
    if (S.route && S.arrowOverlay) { try { paintRouteArrows(S.arrowOverlay); } catch (e) { /* noop */ } }
  }

  function rotStop() {
    if (S.rot.raf) { try { cancelAnimationFrame(S.rot.raf); } catch (e) { /* noop */ } }
    S.rot.raf = 0; S.rot.active = false;
  }
  function rotStep() {
    const r = S.rot;
    r.raf = 0;
    if (!r.active) return;
    const k = clamp((performance.now() - r.t0) / r.dur, 0, 1);
    const e = 1 - Math.pow(1 - k, 3);
    applyMapRot(r.from + (r.to - r.from) * e);
    if (k < 1) r.raf = requestAnimationFrame(rotStep);
    else { r.active = false; applyMapRot(r.to); }
  }
  // 지도 회전각을 target(도)으로 부드럽게 이동 (가까운 쪽으로 최단 회전)
  function rotateMapTo(target, instant) {
    target = normDeg(target);
    const r = S.rot;
    if (instant) { rotStop(); applyMapRot(target); return; }
    const from = S.mapRot;
    const delta = shortestDelta(from, target);
    if (Math.abs(delta) < 0.05) { rotStop(); applyMapRot(target); return; }
    r.from = from; r.to = from + delta; r.t0 = performance.now();
    r.dur = clamp(140 + Math.abs(delta) * 1.6, 180, 560);
    if (!r.active) { r.active = true; r.raf = requestAnimationFrame(rotStep); }
  }
  function headingUpOn() { return !!(S.route && S.navActive && S.follow && S.map && !S.mapFailed); }
  function headingUpTarget(hdg) {
    const h = (hdg == null || isNaN(hdg)) ? (S.pos.heading || 0) : hdg;
    return headingUpOn() ? normDeg(-h) : 0;
  }

  // 지도 중심은 항상 피벗(화면 50% · 78%)에 나타난다 → (lat,lng)을 화면의 원하는 지점 (qx,qy)에 두도록 중심을 계산해 이동
  function mapSetViewAt(lat, lng, zoom, qx, qy) {
    if (!S.map || S.mapFailed) return;
    const z = clamp(Math.round(zoom == null ? S.map.getZoom() : zoom), 6, 20);
    const W = window.innerWidth, H = window.innerHeight;
    const w = llToWorld(lat, lng, z);
    const c = worldToLl(w.x + (W * CAR_PIVOT.x - qx), w.y + (H * CAR_PIVOT.y - qy), z);
    mapSetView(c.lat, c.lng, z);
  }
  // 안내 밖에서도 이전처럼 내 위치를 화면 한가운데에 둔다
  function mapSetViewFocus(lat, lng, zoom) { mapSetViewAt(lat, lng, zoom, window.innerWidth / 2, window.innerHeight / 2); }

  // 회전(Heading-Up) 상태의 드래그·휠 줌 보정.
  // 네이버 지도는 컨테이너 회전을 모르므로: ① 회전 중 드래그하면 포인터 이동 방향이 회전각만큼 틀어진다 →
  // 화면 이동 벡터를 지도 로컬 축으로 되돌려 중심을 직접 옮기고, 손을 떼면 0°(정북)로 부드럽게 복귀.
  // ② 회전 중 휠 줌은 내 차(지도 중심) 기준 확대·축소.
  function bindHeadingUpInteractions() {
    const wrap = $('mapWrap');
    if (!wrap) return;
    let drag = null;
    document.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
      if (!wrap.contains(e.target)) return;
      if (Math.abs(S.mapRot) < 0.01 && !S.rot.active) return; // 정북(0°)일 때는 네이버 기본 드래그 그대로
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, active: false };
    }, true);
    document.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.active) {
        if (Math.hypot(dx, dy) < 6) return;
        drag.active = true;
        S.follow = false;
        followStopAnim();
        rotStop();
        drag.rot = S.mapRot * Math.PI / 180; // 이번 드래그 동안 회전각 고정
        drag.zoom = clamp(Math.round(S.map.getZoom()), 6, 20);
        const c0 = S.map.getCenter();
        drag.cw = llToWorld(c0.lat(), c0.lng(), drag.zoom);
        updateRecenter();
      }
      e.preventDefault();
      e.stopPropagation();
      // 화면에서 dx,dy만큼 끌면 지도 내용이 그 방향으로 따라와야 한다 → 중심은 반대로, 회전을 반영한 지도 로컬 축으로 이동
      const th = -drag.rot, cs = Math.cos(th), sn = Math.sin(th);
      const lx = dx * cs - dy * sn, ly = dx * sn + dy * cs;
      const c = worldToLl(drag.cw.x - lx, drag.cw.y - ly, drag.zoom);
      mapSetView(c.lat, c.lng, drag.zoom);
    }, true);
    const endDrag = (e) => {
      if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
      if (drag.active) {
        S.dragJustEnded = performance.now();
        rotateMapTo(0); // 정북(0°) 모드로 자연스럽게 복귀
      }
      drag = null;
    };
    document.addEventListener('pointerup', endDrag, true);
    document.addEventListener('pointercancel', endDrag, true);
    // 회전 중 드래그 moves가 네이버 지도 드래그로도 새지 않게 마우스 호환 이벤트도 막는다
    document.addEventListener('mousemove', (e) => {
      if (drag && drag.active) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    // 드래그 직후 따라오는 클릭(카메라 팝업 등) 억제
    document.addEventListener('click', (e) => {
      if (performance.now() - S.dragJustEnded < 350) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    wrap.addEventListener('wheel', (e) => {
      if (Math.abs(S.mapRot) < 0.01 && !S.rot.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (!S.map || S.mapFailed) return;
      const cur = S.map.getZoom();
      const nz = clamp(cur + (e.deltaY < 0 ? 1 : -1), 6, 20);
      if (nz === cur) return;
      S.userZoom = nz;
      if (S.route && S.navActive && S.follow) applyFollowView(S.pos.lat, S.pos.lng, nz);
      else S.map.setZoom(nz, false);
      if (followAnim.active) followAnim.zoom = nz;
    }, { passive: false, capture: true });
  }

  function initMap() {
    if (window.__navMapError) { showMapError(window.__navMapError); return; }
    if (!window.naver || !naver.maps || typeof naver.maps.Map !== 'function') {
      showMapError(window.__navMapError || '네이버 지도 스크립트를 불러오지 못했습니다. (네트워크 차단 또는 maps.js 응답 오류)');
      return;
    }
    try {
      layoutMapFrame(); // 지도 생성 전에 래퍼를 화면 대각선보다 큰 정사각형(피벗 50%·78%)으로 배치
      const mapOpts = {
        center: new naver.maps.LatLng(HOME.lat, HOME.lng),
        zoom: 15,
        mapTypeId: naver.maps.MapTypeId ? naver.maps.MapTypeId.NORMAL : 'normal',
        zoomControl: false, mapTypeControl: false, scaleControl: false, mapDataControl: false,
        logoControl: true,
        logoControlOptions: { position: (naver.maps.Position && naver.maps.Position.TOP_RIGHT != null) ? naver.maps.Position.TOP_RIGHT : 3 },
        minZoom: 6, maxZoom: 20
      };
      S.map = new naver.maps.Map('map', mapOpts);
      S.naverReady = true;
    } catch (e) {
      console.error('naver map init failed', e);
      showMapError('네이버 지도 초기화 실패: ' + (e && e.message ? e.message : e));
      return;
    }

    S.infoWin = new naver.maps.InfoWindow({
      content: '', maxWidth: 340, borderWidth: 0, backgroundColor: 'transparent',
      disableAnchor: true, pixelOffset: new naver.maps.Point(0, -44), disableAutoPan: false
    });

    // 실시간 교통 레이어 — 기본 OFF (좌측 교통 버튼으로 켤 수 있음)
    try {
      if (naver.maps.TrafficLayer) {
        S.trafficLayer = new naver.maps.TrafficLayer();
        if (S.trafficOn) S.trafficLayer.setMap(S.map);
      }
    } catch (e) { console.warn('traffic layer init failed', e); }
    setTrafficUI();

    try {
      S.posMarker = new naver.maps.Marker({
        position: new naver.maps.LatLng(HOME.lat, HOME.lng), map: S.map, icon: posIcon(0),
        clickable: false, zIndex: 900
      });
    } catch (e) { console.warn('pos marker init failed', e); }
    mapSetViewFocus(HOME.lat, HOME.lng, 15); // 시작할 땐 우리집을 화면 한가운데에
    bindHeadingUpInteractions();

    // 사용자가 지도를 직접 드래그할 때만 추종을 잠시 해제 (◎ 내 위치 누르면 즉시 복귀)
    naver.maps.Event.addListener(S.map, 'dragstart', () => {
      S.follow = false;
      followStopAnim();
      rotateMapTo(0); // 정북(0°) 모드로 부드럽게 복귀
      updatePosMarker(S.pos.lat, S.pos.lng, S.pos.heading);
      updateRecenter();
    });
    naver.maps.Event.addListener(S.map, 'idle', () => {
      S.tilesLoaded = true;
      clearTimeout(S.moveTimer);
      S.moveTimer = setTimeout(onMapMoveEnd, 220);
    });
    naver.maps.Event.addListener(S.map, 'tilesloaded', () => { S.tilesLoaded = true; });
    naver.maps.Event.addListener(S.map, 'zoom_changed', onMapZoomChanged);
    naver.maps.Event.addListener(S.map, 'zoom_changed', () => {
      if (!S.route) return;
      clearTimeout(S.arrowZoomTimer);
      S.arrowZoomTimer = setTimeout(() => layoutRouteArrows(false), 90);
    });
    // v52: 중심 이동·드래그·크기 변경 뒤 화살표를 항상 파란 경로선과 다시 정렬
    const repaintArrows = () => { if (S.route && S.arrowOverlay) { try { paintRouteArrows(S.arrowOverlay); } catch (e) { /* noop */ } } };
    try {
      naver.maps.Event.addListener(S.map, 'center_changed', repaintArrows);
      naver.maps.Event.addListener(S.map, 'bounds_changed', repaintArrows);
      naver.maps.Event.addListener(S.map, 'drag', repaintArrows);
      naver.maps.Event.addListener(S.map, 'dragend', () => { if (S.route) layoutRouteArrows(true); });
      naver.maps.Event.addListener(S.map, 'idle', repaintArrows);
    } catch (e) { /* noop */ }
    naver.maps.Event.addListener(S.map, 'click', () => { if (S.infoWin) S.infoWin.close(); });
    setTimeout(() => {
      if (S.naverReady && !S.mapFailed && !S.tilesLoaded) setStatus('네이버 지도 타일 로딩 지연 — 네트워크 확인');
    }, 9000);
  }

  function onMapZoomChanged() {
    if (S.autoView) return; // 프로그램(updateBy/setZoom)에 의한 줌 변경은 무시
    if (!S.map || S.mapFailed) return;
    if (S.route && S.navActive) {
      const base = drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed);
      const z = S.map.getZoom();
      // 사용자가 확대·축소만 한 경우에도 추종은 유지 (해제는 드래그할 때만).
      // 다음 위치 갱신(150ms~1s)이 곧바로 기본 줌으로 되돌리지 않도록 즉시 반영한다.
      S.userZoom = (z !== base) ? clamp(z, 6, 20) : null;
      updateRecenter();
      const fa = followAnim;
      if (fa.active && fa.to) fa.zoom = followZoomFor(S.sim.on ? S.sim.speed : S.pos.speed);
    }
  }

  // 네이버 지도 뷰를 즉시(애니메이션 없이) 이동·줌
  // updateBy는 내부적으로 진행 중인 transition을 멈추고 즉시 갱신한다 → morph/panTo 애니메이션 때문에 차가 밀리지 않음
  function mapSetView(lat, lng, zoom) {
    if (!S.map || S.mapFailed) return;
    const z = clamp(Math.round(zoom == null ? S.map.getZoom() : zoom), 1, 21);
    S.autoView = true;
    try {
      const c = new naver.maps.LatLng(lat, lng);
      if (typeof S.map.stopTransition === 'function') { try { S.map.stopTransition(); } catch (e) { /* noop */ } }
      if (typeof S.map.updateBy === 'function') {
        S.map.updateBy(c, z);
      } else {
        if (S.map.getZoom() !== z) S.map.setZoom(z, false);
        S.map.setCenter(c);
      }
    } catch (e) { console.warn('mapSetView failed', e); }
    finally { S.autoView = false; }
    // v52: 지도 중심이 바뀌면 화살표 좌표 즉시 갱신
    if (S.route && S.arrowOverlay) { try { paintRouteArrows(S.arrowOverlay); } catch (e) { /* noop */ } }
  }

  /* ---------------- 클로즈업 주행 뷰 ---------------- */
  // 네이버 지도 줌(정수): 기존 Leaflet 17.8(≤50km/h) → 18, 16.5(≥70km/h) → 17
  function drivingZoom(speedKmh) {
    const sp = (speedKmh == null || isNaN(speedKmh)) ? 0 : speedKmh;
    // v57: 기본 주행 추종 줌을 1단계 축소 (18/17 → 17/16)
    return sp < 60 ? 17 : 16;
  }

  function followZoomFor(speedKmh) {
    const base = drivingZoom(speedKmh);
    return S.userZoom != null ? clamp(S.userZoom, 6, 20) : base;
  }

  // 내 차를 화면 가로 정확히 50% · 세로 78%(아래 1/3) 지점에 고정하고 지도만 이동·회전시킨다.
  // Heading-Up: 래퍼 회전 피벗이 바로 그 지점이고 지도 중심 = 내 차이므로, 지도 중심을 내 차에 두기만 하면 된다.
  function applyFollowView(lat, lng, zoom) {
    if (!S.map || S.mapFailed) return;
    S.routeFit = false; // v50: 클로즈업 주행 추종 시작 → 경로 전체 맞춤에서 벗어남(3D 기울기 허용)
    const z = clamp(Math.round(zoom), 6, 20);
    mapSetView(lat, lng, z); // 지도 중심이 피벗(50%, 78%)에 나타난다 → 내 차가 그 자리에 고정
    applyMapTilt();
  }

  // 부드러운 추종: GPS/시뮬 위치가 갱신되면 그 사이를 짧게 보간해
  // 마커는 (50%, 78%) 한 점에 고정한 채 지도가 연속적으로 이동한다.
  const followAnim = { raf: 0, active: false, from: null, to: null, cur: null, curH: 0, last: null, lastH: 0, hFrom: 0, hTo: 0, zoom: 18, t0: 0, dur: 0, lastTick: 0 };

  function followStopAnim() {
    if (followAnim.raf) { try { cancelAnimationFrame(followAnim.raf); } catch (e) { /* noop */ } }
    followAnim.raf = 0; followAnim.active = false; followAnim.cur = null; followAnim.last = null; followAnim.from = null; followAnim.to = null;
  }

  function angleLerp(a, b, k) {
    const d = ((((b - a) % 360) + 540) % 360) - 180;
    return (a + d * k + 360) % 360;
  }

  function followSmoothTo(lat, lng, heading, zoom) {
    if (!S.map || S.mapFailed) { followStopAnim(); return; }
    const fa = followAnim;
    const hdg = (heading == null || isNaN(heading)) ? S.pos.heading || 0 : heading;
    let from;
    if (fa.active && fa.cur) from = fa.cur;
    else if (fa.last) from = fa.last;
    else from = { lat: lat, lng: lng };
    const dist = hav(from.lat, from.lng, lat, lng);
    fa.zoom = zoom;
    fa.hFrom = fa.active && fa.cur ? fa.curH : (fa.last ? fa.lastH : hdg);
    fa.hTo = hdg;
    if (dist < 0.5) {
      if (fa.raf) { try { cancelAnimationFrame(fa.raf); } catch (e) { /* noop */ } }
      fa.raf = 0; fa.active = false; fa.cur = null;
      updatePosMarker(lat, lng, hdg);
      applyFollowView(lat, lng, zoom);
      rotateMapTo(headingUpTarget(hdg)); // Heading-Up: 지도만 -heading 회전해도 화살표는 화면 12시(↑)
      fa.last = { lat: lat, lng: lng }; fa.lastH = hdg;
      return;
    }
    fa.from = { lat: from.lat, lng: from.lng };
    fa.to = { lat: lat, lng: lng };
    fa.t0 = performance.now();
    fa.dur = clamp(dist * 45, 200, 900); // 50km/h·1Hz GPS ≈ 630ms
    if (!fa.active) {
      fa.active = true;
      fa.lastTick = 0;
      fa.raf = requestAnimationFrame(followAnimStep);
    }
  }

  function followAnimStep(ts) {
    const fa = followAnim;
    fa.raf = 0;
    if (!fa.active) return;
    if (!S.follow || !S.route || !S.navActive || !fa.to) { fa.active = false; fa.cur = null; return; }
    if (ts && fa.lastTick && ts - fa.lastTick < 30) { fa.raf = requestAnimationFrame(followAnimStep); return; } // ~30fps
    if (ts) fa.lastTick = ts;
    const k = clamp((performance.now() - fa.t0) / fa.dur, 0, 1);
    const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
    const la = fa.from.lat + (fa.to.lat - fa.from.lat) * e;
    const ln = fa.from.lng + (fa.to.lng - fa.from.lng) * e;
    const hd = angleLerp(fa.hFrom, fa.hTo, e);
    fa.cur = { lat: la, lng: ln }; fa.curH = hd;
    updatePosMarker(la, ln, hd);
    applyFollowView(la, ln, fa.zoom);
    // Heading-Up: 보간된 헤딩에 맞춰 지도를 즉시 -hd 만큼 돌린다 (화살표는 map-local 로 hd → 화면 0°=↑)
    if (S.follow && S.route && S.navActive) { rotStop(); applyMapRot(-hd); }
    if (k < 1) {
      fa.raf = requestAnimationFrame(followAnimStep);
    } else {
      fa.last = { lat: fa.to.lat, lng: fa.to.lng }; fa.lastH = fa.hTo;
      fa.active = false; fa.cur = null;
    }
  }

  // 현재 지도 화면의 위·경도 경계 (padFrac 만큼 여유)
  function viewBox(padFrac) {
    const b = S.map.getBounds();
    const mn = b.getMin(), mx = b.getMax();
    const s = mn.lat(), n = mx.lat(), w = mn.lng(), e = mx.lng();
    const dy = (n - s) * (padFrac || 0), dx = (e - w) * (padFrac || 0);
    return { south: s - dy, north: n + dy, west: w - dx, east: e + dx, centerLat: (s + n) / 2, centerLng: (w + e) / 2 };
  }

  function clearMarkerList(list) {
    for (let i = 0; i < list.length; i++) {
      try { list[i].setMap(null); } catch (e) { /* noop */ }
    }
    list.length = 0;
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

  /* ---------------- v60: 이동식·박스형 단속 지점 (cameras/mobile_box.json · 1회 fetch) ----------------
     각 지방경찰청 공개 이동식·박스형(부스) 지점 1,350곳 — 레코드 [lat, lng, lim, 5, booth, "[이동식·지역] 이름"].
     booth 1=부스 있음(박스), 0=없음/미상(이동). 정적 파일 실패해도 기존 고정식 카메라 내비는 그대로 동작. */
  function loadMobileBox() {
    if (S.mobilePromise) return S.mobilePromise;
    S.mobilePromise = fetch('cameras/mobile_box.json', { cache: 'no-cache' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !Array.isArray(d.items)) return;
        S.mobileIndex = d;
        S.mobileCams = d.items;
        renderInfo();
        if (S.route) loadRouteCameras(S.route);
        renderMapCameras();
        drawCorridorMarkers();
        updateStatusLine();
      })
      .catch((e) => { console.warn('mobile_box load failed', e); });
    return S.mobilePromise;
  }

  async function onMapMoveEnd() {
    if (!S.camIndex || !S.map || S.mapFailed) return;
    const z = S.map.getZoom();
    if (z >= 12.5) {
      const b = viewBox(0);
      const keys = tileKeysForBox(b.south, b.north, b.west, b.east);
      const need = keys.filter((k) => !S.tiles.has(k)).slice(0, 60);
      if (need.length) await Promise.all(need.map(ensureTile));
    }
    renderMapCameras();
    if (S.route) drawCorridorMarkers();
  }

  function camPopup(c) {
    const lim = c[2], t = Number(c[3]), nm = c[5] || '';
    const isMob = t === 5;
    const cnt = isMob ? 1 : (c[4] || 1);
    const mobKind = camMobileKind(c);
    return '<div class="pop"><b>' + esc(nm || '단속 카메라') + '</b>' +
      '<div>' + typeLabelFull(t) + ' · ' + (lim > 0 ? '제한속도 <b>' + lim + 'km/h</b>' : '제한속도 정보 없음') + '</div>' +
      (isMob ? '<div class="pop-sub">' + (c[4] ? '부스 있음 (박스형)' : '부스 정보 없음 · 이동식') + '</div>' : '') +
      (cnt > 1 ? '<div class="pop-sub">같은 위치 ' + cnt + '대 병합</div>' : '') +
      '<div class="pop-sub">' + (isMob ? '각 지방경찰청 공개 이동식·박스형 지점 기준' : '공공데이터포털 기준') + ' · 참고용으로만 사용</div></div>';
  }

  function camIcon(c, small, inRoute, side, lvTag) {
    const lim = c[2], t = Number(c[3]);
    const opp = side === 'opp'; // v56: 반대 차선 추정 → 흐리게 + '반대?' 표기 (알림은 그대로 유지)
    const oppTag = opp ? '<div class="cam-opp-tag">반대?</div>' : '';
    const lv = lvTag || ''; // v57: 고가/하부 층 불일치 의심 → 흐림 + '하부?'/'고가?' 꼬리표
    const lvTagHtml = lv ? '<div class="cam-lv-tag">' + esc(lv) + '</div>' : '';
    const mob = camMobileKind(c); // v57/v60: 이동식/박스형 (type 5 = 부스 여부로 박스/이동)
    let html;
    if (t === 3 && !(lim > 0) && !mob) {
      html = '<div class="cam-ico' + (opp ? ' opp' : '') + (lv ? ' lv' : '') + '"><div class="cam-dot"></div>' + oppTag + lvTagHtml + '</div>';
    } else {
      const cls = ['cam-badge', 't' + t];
      // v47: 어린이보호구역 안 단속카메라(30km/h·어린이/school)도 빨간 원 · 구간단속(t2) = 보라 · 그 외 = 빨강
      // v60: 이동식·박스형(t5) = 주황 원(#f97316) · lim>0 이면 숫자 + 박스/이동 꼬리표 · lim===0 이면 박스/이동 주의 배지
      if (small) cls.push('small');
      if (inRoute) cls.push('inroute');
      if (opp) cls.push('opp');
      if (lv) cls.push('lv');
      if (mob) cls.push('mob');
      if (t === 5) cls.push('t5');
      let txt, mobTagHtml = '';
      if (lim > 0) txt = String(lim);
      else if (mob) { cls.push('nolim'); txt = mob; }
      else { cls.push('nolim'); txt = (t === 2 ? '구간' : '📷'); }
      if (t === 5 && lim > 0 && mob) mobTagHtml = '<div class="cam-mob-tag">' + esc(mob) + '</div>';
      html = '<div class="cam-ico' + (lv ? ' lv' : '') + '"><div class="' + cls.join(' ') + '">' + txt + '</div>' + oppTag + lvTagHtml + mobTagHtml + '</div>';
    }
    return {
      content: html,
      size: new naver.maps.Size(48, 48),
      anchor: new naver.maps.Point(24, 24)
    };
  }

  /* ---------------- v56: 단속카메라 상행/하행 방향 라벨 + 반대 차선 흐림 ----------------
     이름(c[5])에 담긴 방향 정보만 뽑아 짧은 라벨로 만든다.
       A→B / A->B  → '→ B'   (괄호·쉼표 뒤 정리, '방향/방면' 꼬리 제거, 10자 넘으면 말줄임)
       ○○방면/방향 → '○○방면' / '○○방향'   ('양방향' 은 왕복 표기라 제외)
       상행/하행    → '상행' / '하행'  (단어 경계만 — '율하행복주택' 같은 오탐 방지)
     없거나 깨진 이름이면 '' */
  function camDirTokenBefore(s, idx) {
    const before = s.slice(0, idx);
    const op = Math.max(before.lastIndexOf('('), before.lastIndexOf('['));
    const cl = Math.max(before.lastIndexOf(')'), before.lastIndexOf(']'));
    let seg;
    if (op > cl) seg = before.slice(op + 1);            // 괄호 안 문구: '(부산방향)' · '(전화국 사거리 방면)'
    else seg = before.trim().split(/\s+/).pop() || '';  // 괄호 밖: 바로 앞 낱말 (…대전방향)
    if (seg.indexOf(',') >= 0) seg = seg.split(',').pop();
    return seg.replace(/[<>ㅁ·]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function camDirTrim(tok, suf) {
    let full = tok + suf;
    if (full.length > 10) {
      const room = 10 - 1 - suf.length;
      if (tok.length > room) tok = tok.slice(0, Math.max(1, room)) + '…';
      full = tok + suf;
    }
    return full;
  }
  function extractCamDir(name) {
    const s = String(name || '').trim();
    if (!s) return '';
    // 1) A→B / A->B
    let ai = s.indexOf('→'), al = 1;
    const a2 = s.indexOf('->');
    if (a2 >= 0 && (ai < 0 || a2 < ai)) { ai = a2; al = 2; }
    if (ai >= 0) {
      let t = s.slice(ai + al);
      t = t.split(/[\)\]},;\/|]/)[0].trim();
      t = t.replace(/\s+/g, ' ');
      t = t.replace(/\s*(방면|방향)$/, '').trim();
      if (t && !/^양방향?$/.test(t)) {
        if (t.length > 10) t = t.slice(0, 9) + '…';
        return '→ ' + t;
      }
    }
    // 2) 상행 / 하행 (단어 경계)
    if (/(?:^|[\s(])상행(?=$|[\s)])/.test(s)) return '상행';
    if (/(?:^|[\s(])하행(?=$|[\s)])/.test(s)) return '하행';
    // 3) ○○방면 / ○○방향 — '양방향'(왕복 표기)은 건너뛴다
    for (let si = 0; si < 2; si++) {
      const suf = si === 0 ? '방면' : '방향';
      for (let i = s.indexOf(suf); i >= 0; i = s.indexOf(suf, i + 1)) {
        if (/(?:^|[\s(<ㅁ])양$/.test(s.slice(0, i).trimEnd())) continue;
        const tok = camDirTokenBefore(s, i);
        if (!tok) continue;
        return camDirTrim(tok, suf);
      }
    }
    return '';
  }
  // 경로선 기준 좌/우(우측통행) 판정: 중앙 4m 이내 = center, 오른쪽 = same(내 차선 쪽), 왼쪽 = opp(반대 차선 추정)
  function camSideTag(lateral, signed) {
    if (!(lateral > 4)) return 'center';
    return signed >= 0 ? 'same' : 'opp';
  }

  /* ---------------- v57: 박스형/이동식/다기능 카메라 + 고가도로 층 구분(최선 노력) ---------------- */
  // 이름에 명시적으로 '이동식·박스형·다기능 단속·암행'이 있을 때만 이동식/박스형으로 판정한다.
  // (예: '용이동', '메가박스' 같은 지명·상호는 제외 — 데이터에 명시된 건수는 사실상 0건)
  function camMobileTag(name) {
    const s = String(name || '');
    if (/박스형/.test(s)) return '박스';
    if (/이동식|다기능\s*단속|다기능\s*카메라/.test(s)) return '이동';
    if (/(?:^|[\s(])암행/.test(s)) return '이동';
    return '';
  }
  // v60: type 5(이동식·박스형)는 레코드의 booth 플래그(1=부스 있음 → '박스', 0=없음/미상 → '이동')로 박스/이동을 가른다.
  //  기존 고정식 레코드(type 0~4)는 v57 처럼 이름에 '박스형/이동식'이 명시된 경우만 판정한다.
  function camMobileKind(c) {
    if (!c) return '';
    const arr = Array.isArray(c);
    const t = Number(arr ? c[3] : c.type);
    if (t === 5) {
      const booth = arr ? c[4] : c.booth;
      return booth ? '박스' : '이동';
    }
    return camMobileTag(arr ? (c[5] || '') : (c.name || ''));
  }
  // v57: 속도제한이 있는 카메라(기타 type 3 포함) + 속도제한 미표기라도 이동식/박스형으로 명시된 카메라는 표시·알림에 포함
  function isWarnCam(c) {
    if (!c) return false;
    if (Number(c.lim) > 0) return true;
    if (Number(c.type) === 5) return true; // v60: 제한속도 미표기 이동식·박스형도 주의 경고 대상
    return !!camMobileTag(c.name);
  }
  // 카메라 이름이 도로 층(고가 위 / 하부·지하차도)을 시사하는지
  function camLevelTag(name) {
    const s = String(name || '');
    if (!s) return '';
    if (/하부|지하차도|교각|측면|고가\s*밑|고가\s*아래/.test(s)) return 'under';
    if (/고가/.test(s)) return 'over';
    return '';
  }
  function isOverpassManeuver(m) {
    if (!m) return false;
    const t = Number(m.kakaoType);
    if (t === 15 || t === 16 || t === 17) return false; // v58: 지하차도 진입(15)·고가/지하 옆길(16/17)은 고가 위 주행 아님
    const txt = String(m.kakaoGuidance || '') + ' ' + String(m.kakaoName || '') + ' ' + String(m.road || '');
    if (/옆길|지하차도/.test(txt)) return false;
    if (t === 14) return true;
    return /고가/.test(txt);
  }
  function isUnderpassManeuver(m) {
    if (!m) return false;
    const txt = String(m.kakaoGuidance || '') + ' ' + String(m.kakaoName || '') + ' ' + String(m.road || '');
    if (Number(m.kakaoType) === 15) return true;
    return /지하차도/.test(txt);
  }
  // v58: 고가도로 전용 화살표 종류 — 'enter'(고가도로 진입·고가 위 직진) | 'side'(고가 옆길로 빠짐) | ''
  //  카카오 guides.type: 14 고가도로 진입 · 15 지하차도 진입 · 16 고가도로 옆길 · 17 지하차도 옆길 (지하차도는 제외)
  //  타입이 없어도 안내 문구에 '고가' + '옆길/진출' 이면 옆길, '고가' 만 있으면 진입으로 본다.
  function overpassArrowKind(m) {
    if (!m) return '';
    const t = Number(m.kakaoType);
    const txt = String(m.kakaoGuidance || '') + ' ' + String(m.kakaoName || '') + ' ' + String(m.road || '');
    if (t === 15 || t === 17 || /지하차도/.test(txt)) return '';
    const sideTxt = /옆길|진출|빠지는|빠져/.test(txt);
    const enterTxt = /진입|올라|들어/.test(txt);
    if (/고가/.test(txt) && sideTxt) return 'side';
    if (t === 16) return 'side';
    if (t === 14) return 'enter';
    if (/고가/.test(txt) && enterTxt) return 'enter';
    return '';
  }
  // 현재 진행거리(prog) 시점에 고가도로 위를 달리고 있는지 — 앞선 안내(고가 진입/옆길·지하차도)로 추정
  function onOverpassAt(prog) {
    const ms = (S.route && S.route.maneuvers) || [];
    let on = false;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.dist > prog + 5) break;
      if (m.type === 'arrive') break;
      const txt = String(m.kakaoGuidance || '') + ' ' + String(m.kakaoName || '') + ' ' + String(m.road || '');
      if (isUnderpassManeuver(m) || /옆길|출구/.test(txt)) on = false;
      else if (isOverpassManeuver(m)) on = true;
    }
    return on;
  }
  // 고가 위 주행 + 카메라 이름이 '하부/지하차도/교각/측면' → '하부?' · 고가 밖 주행 + 카메라 이름이 '고가' → '고가?'
  // (GPS·공공데이터에 고도(z)가 없어 완벽 분리는 불가 — 안전상 삭제하지 않고 흐림 + 꼬리표만)
  function camLevelConflict(name, prog) {
    const lv = camLevelTag(name);
    if (!lv) return '';
    const on = onOverpassAt(prog == null ? (S.progress || 0) : prog);
    if (on && lv === 'under') return '하부?';
    if (!on && lv === 'over') return '고가?';
    return '';
  }

  function openCamPopup(marker, c) {
    if (!S.infoWin || !S.map) return;
    try {
      S.infoWin.setContent(camPopup(c));
      S.infoWin.open(S.map, marker);
    } catch (e) { /* noop */ }
  }

  /* ---------------- v61: 사용자 등록 단속카메라 (내등록 박스형) · 좌하단 고스트 추가 버튼 + 제한속도 수정 바 ---------------- */
  function userCamById(id) {
    const list = S.userCams || [];
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function saveUserCams() {
    try { localStorage.setItem(USER_CAM_KEY, JSON.stringify(S.userCams || [])); return true; }
    catch (e) { toast('사용자 카메라를 저장하지 못했습니다'); return false; }
  }
  // 추가·수정·삭제 직후: 코리도어(경로 중) · 지도 핀 · HUD 즉시 갱신
  function refreshUserCams() {
    const route = S.route;
    if (route && S.camIndex) {
      loadRouteCameras(route).then(() => {
        if (S.route === route) updateCameraHud(S.sim.on ? S.sim.speed : S.pos.speed);
      }).catch(() => {});
    }
    renderMapCameras();
    if (route && S.navActive) drawCorridorMarkers();
    updateStatusLine();
  }
  // 좌하단 고스트 버튼 원터치: 현재 위치(S.pos 우선 · 없으면 지도 중심)에 내등록 박스형(lim 0) 추가
  function userCamAdd() {
    let lat = null, lng = null;
    if (S.pos && S.pos.lat != null && S.pos.lng != null && isFinite(Number(S.pos.lat)) && isFinite(Number(S.pos.lng))) {
      lat = Number(S.pos.lat); lng = Number(S.pos.lng);
    }
    if (lat == null && S.map && !S.mapFailed) {
      try {
        const c = S.map.getCenter();
        if (c) {
          lat = typeof c.lat === 'function' ? +c.lat() : +c.lat;
          lng = typeof c.lng === 'function' ? +c.lng() : +c.lng;
        }
      } catch (e) { lat = null; lng = null; }
    }
    if (lat == null || !isFinite(lat) || !isFinite(lng)) { lat = HOME.lat; lng = HOME.lng; }
    const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const rec = { id: id, lat: lat, lng: lng, lim: 0, booth: 1, name: '[내등록] 박스형', ts: Date.now() };
    S.userCams.push(rec);
    saveUserCams();
    refreshUserCams();
    toast('카메라 추가됨', 1400);
    openUserCamEdit(id);
    return rec;
  }
  function renderUserCamEditBar(c) {
    const bar = $('userCamEditBar');
    if (!bar) return;
    const lim = c ? c.lim : 0;
    const chips = bar.querySelectorAll('.uce-chip');
    for (let i = 0; i < chips.length; i++) chips[i].classList.toggle('on', parseInt(chips[i].dataset.lim, 10) === lim);
  }
  function scheduleUserCamEditClose(ms) {
    clearTimeout(S.userCamEdit.timer);
    if (!S.userCamEdit.id) return;
    S.userCamEdit.timer = setTimeout(() => closeUserCamEdit(), ms || USER_CAM_AUTO_CLOSE_MS);
  }
  function openUserCamEdit(id) {
    const c = userCamById(id);
    if (!c) return;
    S.userCamEdit.id = id;
    renderUserCamEditBar(c);
    const bar = $('userCamEditBar');
    if (bar) bar.classList.remove('hidden');
    if (document.body) document.body.classList.add('uce-open');
    scheduleUserCamEditClose(USER_CAM_AUTO_CLOSE_MS);
  }
  function closeUserCamEdit() {
    clearTimeout(S.userCamEdit.timer);
    S.userCamEdit.timer = null;
    S.userCamEdit.id = '';
    const bar = $('userCamEditBar');
    if (bar) bar.classList.add('hidden');
    if (document.body) document.body.classList.remove('uce-open');
  }
  function setUserCamLim(id, lim) {
    const c = userCamById(id);
    if (!c) return;
    lim = Number(lim);
    if (lim !== 0 && USER_CAM_SPEEDS.indexOf(lim) < 0) lim = 0; // v62: 스택의 30·50·60·100만 허용(0=박스형 유지)
    c.lim = lim;
    saveUserCams();
    refreshUserCams();
    renderUserCamEditBar(c);
    toast(lim > 0 ? ('제한속도 ' + lim + 'km/h 저장') : '박스형(제한속도 없음) 저장', 1200);
    scheduleUserCamEditClose(USER_CAM_SAVE_CLOSE_MS);
  }
  function deleteUserCam(id) {
    const before = (S.userCams || []).length;
    S.userCams = (S.userCams || []).filter((u) => u.id !== id);
    if (S.userCams.length === before) return;
    saveUserCams();
    refreshUserCams();
    closeUserCamEdit();
    toast('카메라 삭제됨', 1400);
  }

  /* ---------------- v48: 같은 위치 양방향 중복 단속카메라 1개 통합 ----------------
     같은 제한속도(lim) & 같은 대분류(일반 과속 / 구간단속) 이면서 직선거리 60m 이내인 카메라는
     딱 1개만 표시한다. (예: 물금초 앞 양방향 30km/h 카메라 2대 33m 간격 → 1개)
     기타(type 3: 주정차·전용차로)는 병합하지 않는다. 입력 순서를 유지하고, 앞 항목(경로상 먼저/중심에 가까운)을 대표로 남긴다. */
  const CAM_DEDUP_M = 60;
  function camDedupKey(c) {
    if (Number(c.type) === 5) return 'mobile|' + c.lim + '|' + (c.booth ? 1 : 0); // v60: 이동식·박스형은 박스/이동·제한속도까지 같을 때만 60m 병합(고정식과 합치지 않음)
    return (c.type === 2 ? 'section' : 'speed') + '|' + c.lim;
  }
  function camTuple(c) {
    return [c.lat, c.lng, c.lim, c.type, Number(c.type) === 5 ? (c.booth ? 1 : 0) : (c.cnt || 1), c.name];
  }
  function dedupCameras(items) {
    const kept = [];
    const buckets = new Map();
    const cellLat = 0.00055, cellLng = 0.0007; // 3×3 이웃 셀 탐색으로 어느 위도에서도 60m 이상 커버
    for (let i = 0; i < items.length; i++) {
      const c = items[i];
      if (c.id) { kept.push(Object.assign({}, c)); continue; } // v61: 사용자 등록 카메라는 병합하지 않고 단독 유지(언제든 수정·삭제 가능)
      if (c.type === 3) { kept.push(Object.assign({}, c)); continue; }
      const key = camDedupKey(c);
      const gy = Math.floor(c.lat / cellLat), gx = Math.floor(c.lng / cellLng);
      let merged = false;
      for (let dy = -1; dy <= 1 && !merged; dy++) {
        for (let dx = -1; dx <= 1 && !merged; dx++) {
          const bk = buckets.get(key + '|' + (gy + dy) + '|' + (gx + dx));
          if (!bk) continue;
          for (let j = 0; j < bk.length; j++) {
            const k = bk[j];
            if (hav(c.lat, c.lng, k.lat, k.lng) <= CAM_DEDUP_M) {
              k.cnt = (k.cnt || 1) + (c.cnt || 1);
              // v56: 통합 시 방향 라벨이 비어 있지 않은 쪽 이름을 우선 보존 · 우리 차선(same) 쪽이 있으면 그 기준
              const kd = extractCamDir(k.name), cd = extractCamDir(c.name);
              if ((cd && !kd) || (c.side === 'same' && k.side === 'opp')) {
                if (cd || !kd) k.name = c.name;
                if (c.side) k.side = c.side;
              }
              merged = true;
              break;
            }
          }
        }
      }
      if (merged) continue;
      const k = Object.assign({}, c);
      kept.push(k);
      const kk = key + '|' + gy + '|' + gx;
      if (!buckets.has(kk)) buckets.set(kk, []);
      buckets.get(kk).push(k);
    }
    return kept;
  }

  function renderMapCameras() {
    clearMarkerList(S.camMarkers);
    S.mapShown = 0;
    if (!S.camShow || !S.camIndex || !S.map || S.mapFailed) { updateStatusLine(); return; }
    // 경로 안내 중에는 내 경로선 35m 이내 카메라만 지도에 표시(경로 밖·옆 골목 카메라는 숨김). 주변 전체 표시는 안내 중이 아닐 때만.
    if (S.route && S.navActive) { updateStatusLine(); return; }
    const zoom = S.map.getZoom();
    // v46: 전체 보기(overview) 또는 줌 < 13.5 이면 지도 위 단속카메라 숫자 마커 숨김
    if (S.overview || zoom < 13.5) { updateStatusLine(); return; }
    const b = viewBox(0.02);
    const centerLat = b.centerLat, centerLng = b.centerLng;
    const maxN = zoom < 14.5 ? 140 : zoom < 16 ? 260 : zoom < 17.5 ? 420 : 600;
    const includeSlow = zoom >= 16;
    const cand = [];
    S.tiles.forEach((arr) => {
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        if (c[0] < b.south || c[0] > b.north || c[1] < b.west || c[1] > b.east) continue;
        if (!includeSlow && c[3] === 3) continue;
        if (!includeSlow && c[2] <= 0 && c[3] !== 2 && c[3] !== 5) continue; // v60: 이동식·박스형(lim 0)도 지도 표시
        cand.push({ lat: c[0], lng: c[1], lim: c[2], type: c[3], cnt: c[4] || 1, booth: c[3] === 5 ? (c[4] ? 1 : 0) : 0, name: c[5] || '' });
      }
    });
    // v60: 이동식·박스형 단속 지점 (mobile_box.json · 1회 로드) — 화면 안 항목만 후보에 추가
    if (S.mobileCams) {
      for (let i = 0; i < S.mobileCams.length; i++) {
        const c = S.mobileCams[i];
        if (c[0] < b.south || c[0] > b.north || c[1] < b.west || c[1] > b.east) continue;
        cand.push({ lat: c[0], lng: c[1], lim: c[2], type: 5, cnt: 1, booth: c[4] ? 1 : 0, name: c[5] || '' });
      }
    }
    // v61: 사용자 등록 카메라(내등록 박스형 · type 5 · booth 1 · 주황 핀) — 화면 안 항목만 후보에 추가
    if (S.userCams && S.userCams.length) {
      for (let i = 0; i < S.userCams.length; i++) {
        const c = S.userCams[i];
        if (+c.lat < b.south || +c.lat > b.north || +c.lng < b.west || +c.lng > b.east) continue;
        cand.push({ id: c.id, lat: +c.lat, lng: +c.lng, lim: c.lim, type: 5, cnt: 1, booth: 1, name: c.name, user: true });
      }
    }
    cand.sort((a, b2) => {
      const pa = a.type === 3 ? 1 : 0, pb = b2.type === 3 ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return hav(a.lat, a.lng, centerLat, centerLng) - hav(b2.lat, b2.lng, centerLat, centerLng);
    });
    // v48: 같은 제한속도·같은 대분류 60m 이내 중복 카메라는 1개만 표시
    const dedupList = dedupCameras(cand);
    // v61: 사용자 등록 카메라는 maxN 제한에 잘리지 않게 항상 포함
    const list = dedupList.filter((c) => c.id).concat(dedupList.filter((c) => !c.id).slice(0, maxN));
    const small = zoom < 15.5;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const arr = camTuple(c);
      const mk = new naver.maps.Marker({
        position: toLatLng(c.lat, c.lng), map: S.map, icon: camIcon(arr, small, false),
        zIndex: c.type === 3 ? 300 : 420
      });
      naver.maps.Event.addListener(mk, 'click', c.id ? (() => openUserCamEdit(c.id)) : (() => openCamPopup(mk, arr)));
      S.camMarkers.push(mk);
    }
    S.mapShown = list.length;
    updateStatusLine();
  }

  function drawCorridorMarkers() {
    clearMarkerList(S.corridorMarkers);
    if (!S.route || !S.navActive || !S.camShow || !S.map || S.mapFailed) { updateStatusLine(); return; }
    // v46: 전체 보기(overview) 또는 줌 < 13.5 이면 지도 위 단속카메라 숫자 마커 숨김 · 내 위치/진행↑ 복귀 시 다시 표시
    const zoom = S.map.getZoom();
    if (S.overview || zoom < 13.5) { S.mapShown = 0; updateStatusLine(); return; }
    // 내 경로선에서 좌우 35m 이내에 있는 단속카메라만 표시 (v48: nearCams 는 60m 중복 병합 완료 목록)
    const list = (S.route.nearCams || []).slice(0, 500);
    const small = zoom < 15.5;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const arr = camTuple(c);
      const lv = camLevelConflict(c.name, S.progress); // v57: 고가/하부 층 불일치 의심 꼬리표
      const mk = new naver.maps.Marker({
        position: toLatLng(c.lat, c.lng), map: S.map, icon: camIcon(arr, small, true, c.side, lv), zIndex: 460
      });
      naver.maps.Event.addListener(mk, 'click', c.id ? (() => openUserCamEdit(c.id)) : (() => openCamPopup(mk, arr)));
      S.corridorMarkers.push(mk);
    }
    S.mapShown = S.corridorMarkers.length;
    updateStatusLine();
  }

  /* ---------------- 상태 표시 ---------------- */
  function setStatus(text) { $('statusLine').textContent = text; }

  function updateStatusLine() {
    const el = $('statusLine');
    if (!el) return;
    if (S.mapErrorMsg) {
      el.textContent = '⚠ ' + S.mapErrorMsg;
      el.classList.add('error');
      return;
    }
    el.classList.remove('error');
    const parts = [];
    if (S.camIndex) parts.push('카메라 ' + S.camIndex.total.toLocaleString('ko-KR') + '대');
    else parts.push('카메라 불러오는 중…');
    if (S.mobileCams) parts.push('이동식·박스형 ' + S.mobileCams.length.toLocaleString('ko-KR') + '곳');
    if (S.camIndex && S.camIndex.dataDate) parts.push('기준 ' + S.camIndex.dataDate);
    if (S.mapShown && S.camShow) parts.push('지도 표시 ' + S.mapShown.toLocaleString('ko-KR'));
    if (S.pos.source === 'gps') parts.push('GPS 추적 중');
    else if (S.geoDenied) parts.push('위치 권한 없음 · 우리집 기준');
    else parts.push(S.route ? '출발지: 우리집' : '위치 확인 중…');
    el.textContent = parts.join(' · ');
  }

  function toast(msg, ms) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => el.classList.add('hidden'), ms || 3200);
  }

  /* ---------------- 오디오 · 음성 (ko-kr-assistant-3 내장 MP3 + speechSynthesis 보조) ---------------- */
  // 내장 내비 안내 MP3 클립 (nav/audio/*.mp3 · 1번 목소리 ko-kr-assistant-3 밝은 여성)
  const CLIP_NAMES = ['start', 'left', 'right', 'slight_left', 'slight_right', 'uturn', 'roundabout', 'straight',
    'fork_left', 'fork_right', 'cam_speed', 'cam_section', 'overspeed', 'arrive', 'sim_start', 'reroute'];
  // 4단계 우선순위 (숫자가 작을수록 높음) — P1 단속·안전 | P2 도착·임박 회전(≤100m, v53) | P3 사전 안내(>100m)·출발 | P4 직진·시뮬 시작
  const CLIP_PRIO = {
    overspeed: 1, cam_speed: 1, cam_section: 1,
    arrive: 2, left: 2, right: 2, uturn: 2, slight_left: 2, slight_right: 2, roundabout: 2, fork_left: 2, fork_right: 2, reroute: 2,
    start: 3, straight: 4, sim_start: 4
  };
  // v37: 갈림길·진입로·출구(fork / on ramp / off ramp) 전용 좌/우 방향 클립
  function forkClipOf(next) {
    const t = next && next.type;
    if (t !== 'fork' && t !== 'on ramp' && t !== 'off ramp') return null;
    const mod = (next && next.modifier) || '';
    if (mod.indexOf('left') >= 0) return 'fork_left';
    if (mod.indexOf('right') >= 0) return 'fork_right';
    return null;
  }
  // 회전별 MP3 폴백 클립 — ko TTS 음성이 없는 기기(테슬라)나 speak() 실패 시 이 클립으로 재생
  function maneuverClip(next, desc) {
    const mod = (next && next.modifier) || '';
    if (desc && desc.kind === 'arrive') return 'arrive';
    if (mod === 'uturn' || (desc && desc.verb === '유턴')) return 'uturn';
    if ((next && next.type) === 'roundabout') return 'roundabout';
    const fk = forkClipOf(next);
    if (fk) return fk;
    if (mod === 'left') return 'left';
    if (mod === 'right') return 'right';
    if (mod === 'slight left') return 'slight_left';
    if (mod === 'slight right') return 'slight_right';
    if (mod.indexOf('left') >= 0) return 'left';
    if (mod.indexOf('right') >= 0) return 'right';
    return 'straight';
  }
  const OVERSPEED_COOLDOWN_MS = 7000; // 같은 overspeed 연속 스팸 방지 쿨타임
  const MINOR_GAP_MS = 3000; // P4(자잘한 완만한 커브)는 직전 안내 후 이 시간 이상 조용할 때만

  // v35: 단일 공용 Audio 엘리먼트(S.audioEl) 하나만 쓴다 — 13개 클립을 풀로 미리 만들지 않는다.
  // (v32 는 13개 <audio> 를 만들고 unlockAudio 에서 전부 volume=0 play() 했다가 테슬라에서 전부 겹쳐 재생됐다)
  function clipUrl(name) {
    const s = String(name);
    if (s.indexOf('eta/') === 0) return './audio/eta/' + s.slice(4) + '.mp3';
    if (s.indexOf('cam/') === 0) return './audio/cam/' + s.slice(4) + '.mp3'; // v37 단속 멘트 조각
    if (s.indexOf('merge/') === 0) return './audio/merge/' + s.slice(6) + '.mp3'; // v45 합류 안내 조각
    return './audio/' + s + '.mp3';
  }
  function audioEl() {
    if (!S.audioEl) {
      try {
        const a = new Audio();
        a.preload = 'auto';
        try { a.setAttribute('playsinline', ''); } catch (e) { /* noop */ }
        S.audioEl = a;
      } catch (e) { recordAudioErr(e); return null; }
    }
    return S.audioEl;
  }
  function preloadClips() { audioEl(); }

  // ko 음성(TTS) 사용 가능 여부 — 테슬라 리눅스 크로미움처럼 ko 음성이 0개면 즉시 false → MP3 폴백
  function ttsKoAvailable() {
    if (!('speechSynthesis' in window)) return false;
    try {
      const vs = speechSynthesis.getVoices ? speechSynthesis.getVoices() : [];
      for (let i = 0; i < vs.length; i++) if (/^ko([-_]|$)/i.test(vs[i].lang || '')) return true;
    } catch (e) { /* noop */ }
    return false;
  }

  function recordAudioErr(err) {
    const nm = (err && err.name) || 'Error';
    const msg = (err && err.message) || (err == null ? 'unknown' : String(err));
    S.lastAudioErr = nm + ': ' + msg;
    return S.lastAudioErr;
  }

  // 자동재생 차단(NotAllowedError) → "화면 한 번 터치" 안내 1회 + 첫 터치에서 잠금 해제
  function notifyAudioBlocked() {
    S.audioUnlocked = false;
    if (S.autoBlockToastShown) return;
    S.autoBlockToastShown = true;
    toast('🔊 소리를 켜려면 화면을 한 번 터치하세요', 6000);
    if (!S.autoBlockBound) {
      S.autoBlockBound = true;
      const onTap = () => {
        document.removeEventListener('pointerdown', onTap, true);
        document.removeEventListener('keydown', onTap, true);
        S.audioUnlocked = false;
        unlockAudio();
      };
      document.addEventListener('pointerdown', onTap, true);
      document.addEventListener('keydown', onTap, true);
    }
  }

  // v36: AudioContext 지연 생성(언락·ETA/단속 WebAudio 예약 재생이 같은 컨텍스트를 공유)
  // v37: 내비 음성 전용 마스터 GainNode(S.masterGain) — 설정의 안내 음량(%)이 실시간 반영된다
  function ensureAudioCtx() {
    if (S.audioCtx) return S.audioCtx;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        S.audioCtx = new AC();
        try {
          if (typeof S.audioCtx.createGain === 'function') {
            const g = S.audioCtx.createGain();
            g.gain.value = clamp(S.voiceVol / 100, 0, 1);
            g.connect(S.audioCtx.destination);
            S.masterGain = g;
          }
        } catch (e2) { S.masterGain = null; }
      }
    } catch (e) { recordAudioErr(e); }
    return S.audioCtx;
  }

  // v35: 오디오 언락은 AudioContext 무음 1샘플 버퍼 1회 재생만 — MP3 파일 play() 는 절대 호출하지 않는다!
  function unlockAudio() {
    if (S.audioUnlocked) return;
    S.audioUnlocked = true;
    try {
      const ctx = ensureAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') { const r = ctx.resume(); if (r && r.catch) r.catch(() => { }); }
      try {
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      } catch (e2) { /* noop */ }
    } catch (e) { recordAudioErr(e); }
  }

  // v36: 진행 중인 WebAudio 예약 노드(ETA 조각 등)를 즉시 정지 — 새 안내가 끼어들 때 겹침 0 보장
  function stopActiveNodes() {
    const ns = S.activeNodes;
    if (!ns || !ns.length) return;
    S.activeNodes = [];
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i];
      try { n.onended = null; } catch (e) { /* noop */ }
      try { n.stop(); } catch (e) { /* noop */ }
      try { if (n.disconnect) n.disconnect(); } catch (e) { /* noop */ }
    }
  }

  // v36/v37: 조각 MP3 를 fetch → decodeAudioData 로 디코딩(캐시 · ETA 는 etaBufs 최대 24개, 단속은 camBufs 최대 16개)
  function loadClipBuffer(ctx, name, cache, cap) {
    if (cache.has(name)) return Promise.resolve(cache.get(name));
    return fetch(clipUrl(name), { cache: 'force-cache' }).then((r) => {
      if (!r || !r.ok) throw new Error('clip fetch HTTP ' + (r && r.status));
      return r.arrayBuffer();
    }).then((ab) => new Promise((res, rej) => {
      let done = false;
      const ok = (b) => { if (done) return; done = true; if (b && b.duration > 0) res(b); else rej(new Error('clip decode empty ' + name)); };
      const fail = (e) => { if (done) return; done = true; rej(e || new Error('clip decode failed ' + name)); };
      try {
        const p = ctx.decodeAudioData(ab, ok, fail);
        if (p && typeof p.then === 'function') p.then(ok, fail);
      } catch (e) { fail(e); }
    })).then((buf) => {
      cache.set(name, buf);
      while (cache.size > (cap || 24)) { const k = cache.keys().next().value; cache.delete(k); }
      return buf;
    });
  }

  // 지금 소리가 재생 중인지 (MP3 · WebAudio 예약 재생 · speechSynthesis)
  function voiceBusy() {
    const v = S.voice, now = performance.now();
    if (S.activeNodes && S.activeNodes.length) return true;
    if (S.curClip) {
      try { if (!S.curClip.paused && !S.curClip.ended) return true; } catch (e) { /* noop */ }
    }
    if (v.speaking && now < v.until) return true;
    if (v.prio && now < v.until) return true;
    return false;
  }

  // 이전 안내(MP3·WebAudio 예약 재생·speechSynthesis)를 모두 멈춰 겹침 방지
  function stopVoice() {
    S.voice.seq++;
    S.voice.prio = 0; S.voice.until = 0; S.voice.speaking = false; S.voice.curName = ''; S.voice.startGuardUntil = 0;
    stopActiveNodes();
    try {
      const a = S.audioEl;
      if (a) { a.onended = null; a.onerror = null; a.onplaying = null; a.onpause = null; a.pause(); a.currentTime = 0; }
      S.curClip = null;
    } catch (e) { /* noop */ }
    if ('speechSynthesis' in window) { try { speechSynthesis.cancel(); } catch (e) { /* noop */ } }
  }

  // 내장 MP3 클립 재생 — 4단계 우선순위 큐
  // opts: 숫자(우선순위) 또는 { prio, force }
  //  - 현재 재생 중인 안내보다 우선순위가 높을 때(숫자가 작을 때)만 끊고 즉시 재생
  //  - 같거나 낮으면 겹치지 않게 깔끔히 무시(skip)
  //  - 재생 실패/차단은 조용히 무시, '소리 끔' 토글 준수
  function playClip(name, opts) {
    const o = (typeof opts === 'number') ? { prio: opts } : (opts || {});
    if (!S.voiceOn && !o.force) return false;
    try {
      const a = audioEl();
      if (!a) return false;
      const prio = o.prio || CLIP_PRIO[name] || 3;
      const v = S.voice, now = performance.now();
      // 같은 overspeed 연속 스팸 방지 (7초 쿨타임)
      if (name === 'overspeed' && !o.force && now - v.lastOver < OVERSPEED_COOLDOWN_MS) return false;
      // 현재 재생 중인 안내보다 우선순위가 높을 때만 중단 · 같거나 낮으면 무시
      // (o.internal: ETA 조각 체인이 자기 자신을 이어 재생할 때만 사용 · o.seq: 체인 seq 유지)
      if (!o.force && !o.internal && voiceBusy() && v.prio && v.prio <= prio) return false;
      const my = (o.seq != null) ? o.seq : (++v.seq);
      // v36: WebAudio 예약 노드(ETA 등)가 남아 있으면 즉시 정지 — 겹침 0
      stopActiveNodes();
      // 단일 공용 엘리먼트: 이전 재생을 반드시 멈추고 리스너 제거 후 새 클립 재생 → 두 MP3가 동시에 재생될 수 없다
      try {
        a.onended = null; a.onerror = null; a.onplaying = null; a.onpause = null;
        a.pause();
        a.currentTime = 0;
      } catch (e) { /* noop */ }
      if ('speechSynthesis' in window) { try { speechSynthesis.cancel(); } catch (e) { /* noop */ } }
      a.muted = false; a.volume = clamp(S.voiceVol / 100, 0, 1); // v37: 설정 안내 음량
      a.src = clipUrl(name);
      try { a.load(); } catch (e) { /* noop */ }
      S.curClip = a;
      v.prio = prio; v.speaking = false; v.curName = name; v.lastSpokenAt = now;
      if (name === 'overspeed') v.lastOver = now;
      let dur = 0;
      try { if (isFinite(a.duration) && a.duration > 0) dur = a.duration * 1000; } catch (e) { /* noop */ }
      v.until = now + (dur > 0 ? dur + 250 : 3000);
      // 재생 실패(자동재생 차단 NotAllowedError 등)를 삼키지 않고 S.lastAudioErr 에 기록
      const fail = (err) => {
        if (v.seq !== my) return; // 이미 다음 안내로 교체됨 — 중단(AbortError)은 무시
        recordAudioErr(err);
        if (err && err.name === 'NotAllowedError') notifyAudioBlocked();
        if (S.curClip === a) { S.curClip = null; v.prio = 0; v.until = 0; v.curName = ''; }
        if (typeof o.onError === 'function') { try { o.onError(err); } catch (e) { /* noop */ } }
      };
      a.onended = () => {
        if (v.seq === my && S.curClip === a) { S.curClip = null; v.prio = 0; v.until = 0; v.curName = ''; }
        if (v.seq === my && typeof o.onEnd === 'function') { try { o.onEnd(); } catch (e) { /* noop */ } }
      };
      const p = a.play();
      if (p && typeof p.then === 'function') {
        p.then(() => { if (v.seq === my && typeof o.onStart === 'function') { try { o.onStart(); } catch (e) { /* noop */ } } }).catch(fail);
      } else if (typeof o.onStart === 'function') { try { o.onStart(); } catch (e) { /* noop */ } }
      return true;
    } catch (e) { recordAudioErr(e); return false; }
  }

  // 동적 문장(상가명 포함 · 갈림길·합류 등) 보조: speechSynthesis — playClip과 같은 우선순위 큐에 참여
  // opts: 숫자(우선순위) 또는 { prio, force }
  // 동적 문장(상가명 포함 · 갈림길·합류 등) 보조: speechSynthesis — ko 음성이 없으면(테슬라 등) 확실한 내장 MP3 로 자동 폴백
  // opts: 숫자(우선순위) 또는 { prio, force, fallbackClip, onend }
  function speak(text, opts) {
    const o = (typeof opts === 'number') ? { prio: opts } : (opts || {});
    if (!S.voiceOn && !o.force) return false;
    if (!text) return false;
    const prio = o.prio || 3;
    const v = S.voice, now = performance.now();
    const fbClip = o.fallbackClip || null;
    let fell = false;
    const doFallback = () => {
      if (fell || !fbClip) return;
      fell = true;
      if (S.voiceOn || o.force) playClip(fbClip, { prio: prio, force: !!o.fallbackForce });
    };
    if (!o.force && voiceBusy() && v.prio && v.prio <= prio) return false;
    if (!S.audioUnlocked || !('speechSynthesis' in window) || S.ttsBroken || !ttsKoAvailable()) {
      // 테슬라 리눅스 크로미움: ko 음성 0개 → speechSynthesis 무음 대신 MP3 폴백
      doFallback();
      return false;
    }
    try {
      v.seq++;
      const my = v.seq;
      stopActiveNodes();
      if (S.curClip) { try { S.curClip.onended = null; S.curClip.pause(); S.curClip.currentTime = 0; } catch (e) { /* noop */ } S.curClip = null; }
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR'; u.rate = 1.05; u.pitch = 1; u.volume = clamp(S.voiceVol / 100, 0, 1); // v37: 설정 안내 음량
      const vs = speechSynthesis.getVoices ? speechSynthesis.getVoices() : [];
      const ko = vs.find((x) => /^ko([-_]|$)/i.test(x.lang || ''));
      if (ko) u.voice = ko;
      v.prio = prio; v.speaking = true; v.curName = 'speech'; v.lastSpokenAt = now;
      v.until = now + Math.max(1800, String(text).length * 190);
      let started = false, finished = false, wd = 0;
      const fin = (err) => {
        if (finished) return;
        finished = true;
        clearTimeout(wd);
        const superseded = v.seq !== my;
        if (!superseded) { v.speaking = false; v.prio = 0; v.until = 0; v.curName = ''; }
        if (err) {
          if (err.name !== 'interrupted' && err.name !== 'canceled') S.ttsBroken = true;
          recordAudioErr(err);
        }
        if (typeof o.onend === 'function') { try { o.onend(); } catch (e) { /* noop */ } }
        if (err && !superseded) doFallback();
      };
      // 워치독: 700ms 안에 onstart 가 안 오면 speechSynthesis 가 조용϶ 실패한 것 → MP3 폴백
      wd = setTimeout(() => {
        if (started || finished) return;
        if (v.seq !== my) { finished = true; return; }
        S.ttsBroken = true;
        try { speechSynthesis.cancel(); } catch (e) { /* noop */ }
        fin({ name: 'SpeechTimeout', message: 'ko TTS 응답 없음' });
      }, 700);
      u.onstart = () => { started = true; };
      u.onend = () => fin(null);
      u.onerror = (e) => fin({ name: (e && e.error) || 'SpeechError', message: 'speechSynthesis error' });
      speechSynthesis.speak(u);
      return true;
    } catch (e) {
      recordAudioErr(e);
      S.ttsBroken = true;
      doFallback();
      return false;
    }
  }

  // 출발 안내(v36): "목적지까지 N분 소요됩니다." — 100% 내장 MP3 조각 조합 (speechSynthesis·start.mp3 미사용)
  // ./audio/eta/prefix.mp3 → m_N(또는 h_H[+m_M]) → suffix.mp3
  // v36: 조각들을 fetch → AudioContext.decodeAudioData 로 전부 미리 디코딩한 뒤 WebAudio 시간축에 연속 예약한다
  //      (t = currentTime + 0.02 · 다음 조각 start = 이전 start + duration - 0.03). HTMLAudioElement 의 src 교체·재초기화로
  //      조각 사이 0.5~1.5초 텀이 생기던 문제를 없앤다. v35 단일 Audio 엘리먼트 onended 체인은 폴백으로만 유지.
  // 이 멘트는 끝까지 재생(P1 단속·과속 경고만 끊을 수 있음). 재생 중 겹치는 첫 회전 안내는 생략(startGuardUntil).
  const ETA_LEAD_S = 0.02;       // 첫 조각 재생 시작 여유(초)
  const ETA_JOIN_OVERLAP_S = 0.03; // 조각 끝 30ms(뒤 무음 35ms 여유)와 다음 조각 앞 15ms 여유를 겹침 → 말소리 사이 실제 간격 약 0.02초
  function etaClipParts(minutes) {
    const m = Math.max(1, Math.round(minutes));
    const parts = ['eta/prefix'];
    if (m < 60) parts.push('eta/m_' + m);
    else {
      const h = Math.min(6, Math.floor(m / 60)), mm = m % 60;
      parts.push('eta/h_' + h);
      if (mm > 0) parts.push('eta/m_' + mm);
    }
    parts.push('eta/suffix');
    return parts;
  }

  // v37: 조각 MP3 연속 예약 재생 공용 헬퍼 — v36 ETA 출발 멘트에서 분리(단속 멘트 v37 과 함께 사용)
  // parts: 클립 이름 배열 · opts: { seq, cache, cacheCap, planKey, onScheduled(totalMs, plan), onEnded(), onFail() }
  //  - 조각을 전부 fetch·decodeAudioData 로 미리 디코딩한 뒤 t = currentTime + 0.02 부터
  //    다음 조각 start = 이전 start + duration - 0.03 으로 WebAudio 시간축에 연속 예약(말소리 사이 ~20ms, 겹침 0).
  //  - S.activeNodes 에 예약 노드를 추적해 새 안내·정지 시 stopActiveNodes() 로 즉시 끊는다.
  //  - WebAudio 미지원·언락 전·디코딩 실패 시에만 opts.onFail() 폴백.
  function playSeqWebAudio(parts, opts) {
    const v = S.voice, my = opts.seq, o = opts;
    if (v.seq !== my) return false;
    const ctx = ensureAudioCtx();
    if (!S.audioUnlocked || !ctx || typeof ctx.decodeAudioData !== 'function' || typeof ctx.createBufferSource !== 'function' || typeof fetch !== 'function') { if (o.onFail) o.onFail(); return false; }
    // 컨텍스트가 suspended 면 resume 대기(최대 300ms) — 자동재생 차단이면 폴백으로 넘겨 토스트 안내
    const running = ctx.state === 'running' ? Promise.resolve(true) : new Promise((res) => {
      let done = false;
      const fin = (ok) => { if (!done) { done = true; res(ok); } };
      try {
        const r = ctx.resume && ctx.resume();
        if (r && typeof r.then === 'function') r.then(() => fin(ctx.state === 'running'), () => fin(false));
      } catch (e) { /* noop */ }
      setTimeout(() => fin(ctx.state === 'running'), 300);
    });
    const bufsP = Promise.all(parts.map((p) => loadClipBuffer(ctx, p, o.cache || S.etaBufs, o.cacheCap || 24)));
    Promise.all([running, bufsP]).then((rs) => {
      const ok = rs[0], bufs = rs[1];
      if (v.seq !== my) return; // 디코딩 중 다른 안내·정지로 중단됨
      if (!ok) { if (o.onFail) o.onFail(); return; }
      let t = ctx.currentTime + ETA_LEAD_S;
      const nodes = [], plan = [];
      let lastEnd = t;
      for (let i = 0; i < bufs.length; i++) {
        const b = bufs[i];
        const src = ctx.createBufferSource();
        src.buffer = b;
        src.connect(S.masterGain || ctx.destination); // v37: 마스터 음량 GainNode 경유
        plan.push({ name: parts[i], start: t, dur: b.duration });
        src.start(t);
        nodes.push(src);
        lastEnd = t + b.duration;
        if (i < bufs.length - 1) t += b.duration - ETA_JOIN_OVERLAP_S;
      }
      S.activeNodes = nodes;
      if (o.planKey) S[o.planKey] = plan;
      const totalMs = Math.max(300, (lastEnd - ctx.currentTime) * 1000);
      if (o.onScheduled) o.onScheduled(totalMs, plan);
      const lastNode = nodes[nodes.length - 1];
      if (lastNode) lastNode.onended = () => {
        if (S.activeNodes === nodes) S.activeNodes = [];
        if (o.onEnded) o.onEnded();
      };
    }).catch((e) => {
      if (v.seq !== my) return;
      stopActiveNodes();
      recordAudioErr(e);
      if (o.onFail) o.onFail();
    });
    return true;
  }

  function announceStartVoice(route) {
    const v = S.voice;
    if (!S.voiceOn) { v.startGuardUntil = 0; return false; }
    const secs = route && isFinite(route.duration) ? Number(route.duration) : 0;
    const parts = etaClipParts(secs > 0 ? secs / 60 : 1);
    const now = performance.now();
    // 지금 재생 중인 안내보다 우선순위가 높을 때(P1 과속·단속 등)만 끊고 재생, 아니면 양보
    if (voiceBusy() && v.prio && v.prio <= 3) { v.startGuardUntil = 0; return false; }
    v.seq++;
    const my = v.seq;
    v.prio = 3;
    v.until = now + 8000;
    v.startGuardUntil = now + 6000;
    // 남아 있는 이전 예약 노드·단일 Audio 재생 정리(겹침 0)
    stopActiveNodes();
    try {
      const a = S.audioEl;
      if (a) { a.onended = null; a.onerror = null; a.onplaying = null; a.onpause = null; a.pause(); a.currentTime = 0; }
      S.curClip = null;
    } catch (e) { /* noop */ }
    const finish = () => {
      if (v.seq !== my) return;
      v.startGuardUntil = 0; v.prio = 0; v.until = 0; v.curName = '';
    };
    // 조각들을 미리 HTTP 캐시에 받아 둔다 (v35 유지 · WebAudio fetch 도 같은 캐시를 쓴다)
    try {
      for (let i = 0; i < parts.length; i++) {
        const u = clipUrl(parts[i]);
        if (typeof fetch === 'function') fetch(u, { cache: 'force-cache' }).catch(() => { });
      }
    } catch (e) { /* noop */ }
    // v35 폴백: 단일 공용 Audio 엘리먼트 onended 순차 체인 (WebAudio 사용 불가·언락 전·디코딩 실패 시에만)
    const step = (i) => {
      if (v.seq !== my) return; // 다른 안내(P1 등)나 정지로 중단됨
      if (i >= parts.length) { finish(); return; }
      const last = i === parts.length - 1;
      const ok = playClip(parts[i], {
        prio: 3, internal: true, seq: my,
        onStart: () => {
          if (v.seq !== my) return;
          let d = 0;
          try { const a = S.audioEl; if (a && isFinite(a.duration) && a.duration > 0) d = a.duration * 1000; } catch (e) { /* noop */ }
          const t = performance.now();
          if (t + (d > 0 ? d + 400 : 2600) > v.until) v.until = t + (d > 0 ? d + 400 : 2600);
          if (!last) v.startGuardUntil = Math.max(v.startGuardUntil, t + (d > 0 ? d + 1200 : 2400));
        },
        onEnd: () => {
          if (v.seq !== my) return;
          if (last) finish(); else step(i + 1);
        },
        onError: () => { finish(); }
      });
      if (!ok) finish();
    };
    // v36 WebAudio: 조각을 모두 디코딩한 뒤 샘플 단위로 연속 예약 재생(무간격) — v37 공용 헬퍼
    playSeqWebAudio(parts, {
      seq: my, cache: S.etaBufs, cacheCap: 24, planKey: 'etaPlan',
      onScheduled: (totalMs) => {
        const pnow = performance.now();
        v.until = pnow + totalMs + 600;
        v.startGuardUntil = Math.max(v.startGuardUntil, pnow + totalMs + 900);
        v.lastSpokenAt = pnow;
      },
      onEnded: finish,
      onFail: () => step(0) // WebAudio 사용 불가·디코딩 실패 시에만 v35 단일 Audio 순차 체인 폴백
    });
    return true;
  }

  // v37: 단속 멘트 — "전방에 N킬로미터 과속/구간 단속입니다."
  //  - nav/audio/cam/prefix.mp3 → spd_XX.mp3 → suffix_speed/section.mp3 (ko-kr-assistant-3 · 1.15배속 · 24kHz 모노 48kbps)
  //  - 제한속도가 30~120 중 10단위에 정확히 해당할 때만 WebAudio 연속 예약 재생(P1 최우선 · 무간격)
  //  - 그 외(20·25 등)나 WebAudio 불가·디코딩 실패 시에는 기존 cam_speed.mp3 / cam_section.mp3 로 폴백(가장 가까운 10단위 매칭 안 함)
  const CAM_SPD_LIMITS = [30, 40, 50, 60, 70, 80, 90, 100, 110, 120];
  function camVoiceParts(lim, kind) {
    const n = Number(lim);
    if (CAM_SPD_LIMITS.indexOf(n) < 0) return null;
    return ['cam/prefix', 'cam/spd_' + n, kind === 'section' ? 'cam/suffix_section' : 'cam/suffix_speed'];
  }
  function playCamVoice(lim, kind) {
    const v = S.voice;
    if (!S.voiceOn) return false;
    const clip = kind === 'section' ? 'cam_section' : 'cam_speed';
    const parts = camVoiceParts(lim, kind);
    if (!parts) return playClip(clip, 1);
    const now = performance.now();
    // 같은 P1 안내가 이미 재생 중이면 겹치지 않게 양보(playClip 의 P1 규칙과 동일)
    if (voiceBusy() && v.prio && v.prio <= 1) return false;
    v.seq++;
    const my = v.seq;
    v.prio = 1;
    v.until = now + 5000;
    v.lastSpokenAt = now;
    // 남아 있는 이전 예약 노드·단일 Audio 재생 정리(겹침 0)
    stopActiveNodes();
    try {
      const a = S.audioEl;
      if (a) { a.onended = null; a.onerror = null; a.onplaying = null; a.onpause = null; a.pause(); a.currentTime = 0; }
      S.curClip = null;
    } catch (e) { /* noop */ }
    if ('speechSynthesis' in window) { try { speechSynthesis.cancel(); } catch (e) { /* noop */ } }
    const finish = () => {
      if (v.seq !== my) return;
      v.prio = 0; v.until = 0; v.curName = '';
    };
    // 조각들을 미리 HTTP 캐시에 받아 둔다
    try {
      for (let i = 0; i < parts.length; i++) if (typeof fetch === 'function') fetch(clipUrl(parts[i]), { cache: 'force-cache' }).catch(() => { });
    } catch (e) { /* noop */ }
    const fallback = () => {
      if (v.seq !== my) return;
      if (!playClip(clip, { prio: 1, internal: true, seq: my })) finish();
    };
    playSeqWebAudio(parts, {
      seq: my, cache: S.camBufs, cacheCap: 16, planKey: 'camPlan',
      onScheduled: (totalMs) => {
        const pnow = performance.now();
        v.until = pnow + totalMs + 600;
        v.lastSpokenAt = pnow;
      },
      onEnded: finish,
      onFail: fallback // 기존 cam_speed / cam_section 단일 클립 폴백
    });
    return true;
  }

  // v40: 단속카메라 통과 차임 "띵동!" — E5(659Hz) → G5(784Hz) 사인 2음 상승, 부드러운 감쇠, 약 0.35초, S.masterGain 경유(안내 음량 슬라이더 연동)
  function playCamPassChime() {
    const ctx = S.audioCtx || ensureAudioCtx();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended') { const r = ctx.resume(); if (r && r.catch) r.catch(() => { }); }
      const t0 = (ctx.currentTime || 0) + 0.01;
      const notes = [{ f: 659.25, off: 0, dur: 0.16 }, { f: 783.99, off: 0.15, dur: 0.2 }];
      const out = S.masterGain || ctx.destination;
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine';
        const s = t0 + n.off;
        try {
          if (o.frequency && o.frequency.setValueAtTime) o.frequency.setValueAtTime(n.f, s);
          else if (o.frequency) o.frequency.value = n.f;
        } catch (e1) { if (o.frequency) o.frequency.value = n.f; }
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.3, s + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, s + n.dur);
        o.connect(g); g.connect(out);
        o.start(s); o.stop(s + n.dur + 0.02);
      }
      S.chimeCount = (S.chimeCount || 0) + 1;
      S.lastChimeAt = Date.now();
      return true;
    } catch (e) { recordAudioErr(e); return false; }
  }

  // v40: 추적하던 단속카메라가 진행거리 뒤로 넘어가면(막 통과) 1회성 "띵동!" 차임
  function checkCamPass() {
    const w = S.ann && S.ann.camWatched;
    if (!w || !w.key) return;
    if (S.progress > w.rdist && !S.ann.camPass.has(w.key)) {
      S.ann.camPass.add(w.key);
      S.ann.camWatched = null;
      const played = playCamPassChime();
      (S.camPassLog = S.camPassLog || []).push({ key: w.key, lim: w.lim, type: w.type, rdist: Math.round(w.rdist), at: Date.now(), played: played });
      window.__navCam && (window.__navCam.lastPass = S.camPassLog[S.camPassLog.length - 1]);
    }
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

  /* ---------------- 턴 카드 화살표 인라인 SVG (v32) ----------------
     테슬라 리눅스 크로미움은 ↰ ↱ ↖ ↗ ↶ ◎ 같은 유니코드 화살표를 빈 네모(□ tofu)로 그린다.
     IMG_2892 실차 사진에서 210m 왼쪽 파란 □ 사고의 원인 → 전부 인라인 SVG 로 교체. */
  const TURN_ARROW_SVG = {
    straight: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21 V4 M5.5 10.5 L12 4 L18.5 10.5"/></svg>',
    // v49: 일반 좌/우회전은 모서리가 굽은 곡선 대신 뚜렷한 90° 직각(┌─ / ─┐) 화살표
    left: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 21 V7 H5" stroke-linejoin="miter"/><path d="M9 3 L5 7 L9 11"/></svg>',
    right: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 21 V7 H19" stroke-linejoin="miter"/><path d="M15 3 L19 7 L15 11"/></svg>',
    slight_left: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21 V15.5 L7 6.5"/><path d="M7 12 V6.5 H12.5"/></svg>',
    slight_right: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21 V15.5 L17 6.5"/><path d="M11.5 6.5 H17 V12"/></svg>',
    uturn: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21 V10 Q8 4.5 12 4.5 Q16 4.5 16 10 V17"/><path d="M12 13.5 L16 17.5 L20 13.5"/></svg>',
    roundabout: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M19.2 12 A7.2 7.2 0 1 1 14.4 5"/><path d="M11.4 1.9 L14.4 5 L11.4 8.1"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>',
    // v39: Y자 갈림길 전용 — 진행할 가지는 진하게 + 화살촉, 반대 가지는 흐리게
    fork_right: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21 V15 Q12 12 9.5 10 L5 5.5" opacity=".3"/><path d="M12 21 V15 Q12 12 14.5 10 L19 5.5"/><path d="M13.9 5.2 L19.5 4.5 L18.8 10.1"/></svg>',
    fork_left: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21 V15 Q12 12 14.5 10 L19 5.5" opacity=".3"/><path d="M12 21 V15 Q12 12 9.5 10 L5 5.5"/><path d="M10.1 5.2 L4.5 4.5 L5.2 10.1"/></svg>',
    // v59: 고가도로 화살표 4종(overpass_*)은 아래 overpassIconSvg() 가 만든다 (IMG_3180 실제 표지 스타일)
    arrive: '<svg viewBox="3 2 18 20.5" fill="none" stroke="currentColor" stroke-width="2.6"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.8" fill="currentColor" stroke="none"/></svg>'
  };
  /* ---------------- 고가도로 원근 아이콘 (v59 · IMG_3180 실제 표지 참고) ----------------
     가운데 고가 덱(차콜 아스팔트 사다리꼴 + 흰 점선 중앙선 + 밝은 난간) + 양옆 옆길 2개(고가보다 살짝 낮게 시작해 아래로 넓어짐).
     좌표계 0 0 44 52 (cx=22) — 턴 카드 화살표(88×74)와 아래 카드 미리보기(132×124)가 같은 그림을 쓴다.
     턴 카드 배경이 다크 네이비(#141922)라 도로면은 차콜(#222a38~#3f4b5f) + 난간·외곽은 밝은 회색·흰색(#eef3fa · #8b9bb0)으로 대비.
     kind: 'enter'(가운데 고가로 ↑) | 'side-right'(오른쪽 옆길 ↗) | 'side-left'(왼쪽 옆길 ↖) */
  function overpassIconBody(kind) {
    const cx = 22, W = 44, topY = 2.5, sideTopY = 14.5, botY = 47;
    const isSide = kind !== 'enter';
    const toRight = kind !== 'side-left';
    const deckL = (y) => +(15.5 - 5 * (y - 2.5) / 44.5).toFixed(2); // 덱 왼쪽 난간 x(y)
    const deckR = (y) => +(W - deckL(y)).toFixed(2);
    const sideL = 'M7.8 ' + sideTopY + ' L' + deckL(sideTopY) + ' ' + sideTopY + ' L10.5 ' + botY + ' L0.8 ' + botY + ' Z';
    const sideR = 'M' + deckR(sideTopY) + ' ' + sideTopY + ' L36.2 ' + sideTopY + ' L43.2 ' + botY + ' L33.5 ' + botY + ' Z';
    const deckD = 'M15.5 ' + topY + ' L28.5 ' + topY + ' L33.5 ' + botY + ' L10.5 ' + botY + ' Z';
    const SIDE_ON = { fill: '#3f4c60', stroke: '#e2eaf5', sw: 1.5 };
    const SIDE_OFF = { fill: '#242d3c', stroke: '#8b9bb0', sw: 1.15 };
    const sL = (isSide && !toRight) ? SIDE_ON : SIDE_OFF;
    const sR = (isSide && toRight) ? SIDE_ON : SIDE_OFF;
    let b = '';
    // 1) 양옆 옆길 2개
    b += '<path d="' + sideL + '" fill="' + sL.fill + '" stroke="' + sL.stroke + '" stroke-width="' + sL.sw + '" stroke-linejoin="round"/>';
    b += '<path d="' + sideR + '" fill="' + sR.fill + '" stroke="' + sR.stroke + '" stroke-width="' + sR.sw + '" stroke-linejoin="round"/>';
    // 2) 가운데 고가 덱 — 진입이면 밝은 그라데이션 + 흰 난간, 옆길이면 살짝 흐리게
    if (isSide) b += '<path d="' + deckD + '" fill="#222a38" stroke="#7f8ea4" stroke-width="1.3" stroke-linejoin="round" opacity=".92"/>';
    else b += '<defs><linearGradient id="ovpDeck59" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3f4b5f"/><stop offset="1" stop-color="#28313f"/></linearGradient></defs>' +
      '<path d="' + deckD + '" fill="url(#ovpDeck59)" stroke="#eef3fa" stroke-width="1.7" stroke-linejoin="round"/>';
    // 3) 난간 2줄(덱 양쪽 안쪽 가는 선) + 가운데 흰 점선 중앙선
    if (!isSide) {
      b += '<path d="M17.1 4.4 L12.1 46.2 M26.9 4.4 L31.9 46.2" stroke="#a7b6ca" stroke-width=".85" stroke-linecap="round" opacity=".9"/>';
      b += '<path d="M' + cx + ' 5.2 V18.4" stroke="#f4f8fd" stroke-width="1.3" stroke-dasharray="2.1 2.3"/>';
    }
    // 4) 흰 굵은 화살표 — 진입: 가운데 ↑ / 옆길: 아래 가운데에서 시작해 옆길로 휘어 ↗(↖)
    const fx = (v) => (toRight ? v : W - v);
    let pts;
    if (!isSide) {
      pts = cx + ',20 29.5,30.4 25,30.4 25,50.6 19,50.6 19,30.4 14.5,30.4';
    } else {
      const P0 = [cx, 50.6], C1 = [cx, 42], C2 = [26.6, 33.0], B = [31.1, 25.2], u = [0.5, -0.866];
      const hs = 3.1, hw = 6.8, hl = 9.5, N = 9;
      const tip = [B[0] + u[0] * hl, B[1] + u[1] * hl];
      const bez = (t) => { const m = 1 - t; return [m * m * m * P0[0] + 3 * m * m * t * C1[0] + 3 * m * t * t * C2[0] + t * t * t * B[0], m * m * m * P0[1] + 3 * m * m * t * C1[1] + 3 * m * t * t * C2[1] + t * t * t * B[1]]; };
      const l1 = [], l2 = [];
      for (let i = 0; i <= N; i++) {
        const t = i / N, a = bez(Math.max(0, t - 0.02)), c = bez(Math.min(1, t + 0.02));
        let dx = c[0] - a[0], dy = c[1] - a[1]; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
        const q = bez(t);
        l1.push([q[0] - dy * hs, q[1] + dx * hs]);
        l2.push([q[0] + dy * hs, q[1] - dx * hs]);
      }
      const px = -u[1], py = u[0];
      const poly = l1.concat([[B[0] + px * hw, B[1] + py * hw], tip, [B[0] - px * hw, B[1] - py * hw]], l2.reverse());
      pts = poly.map((q) => fx(q[0]).toFixed(1) + ',' + q[1].toFixed(1)).join(' ');
    }
    b += '<polygon points="' + pts + '" fill="none" stroke="#3b9bff" stroke-width="4.2" stroke-linejoin="round" opacity=".38"/>';
    b += '<polygon points="' + pts + '" fill="#ffffff" stroke="#0b1322" stroke-width="1.5" stroke-linejoin="round"/>';
    return b;
  }
  function overpassIconSvg(kind, side) {
    return '<svg viewBox="0 0 44 52" fill="none" xmlns="http://www.w3.org/2000/svg" data-kind="overpass-' + kind + (side ? '-' + side : '') + '">' + overpassIconBody(kind) + '</svg>';
  }
  // v59: 고가도로 4종 화살표 — 진입은 좌우 같은 아이콘(가운데 ↑), 옆길은 좌우 미러링
  TURN_ARROW_SVG.overpass_enter = overpassIconSvg('enter', 'right');
  TURN_ARROW_SVG.overpass_enter_left = overpassIconSvg('enter', 'left');
  TURN_ARROW_SVG.overpass_side_right = overpassIconSvg('side-right');
  TURN_ARROW_SVG.overpass_side_left = overpassIconSvg('side-left');
  function setTurnArrow(key) {
    const el = $('turnArrow');
    if (el) el.innerHTML = TURN_ARROW_SVG[key] || TURN_ARROW_SVG.straight;
  }
  // v58: 아래 카드 다이어그램 교체 — 고가도로 다이어그램이면 .ovp 클래스로 살짝 넓혀 보이게
  function setTurnDiagram(svgHtml) {
    const box = $('turnSvg');
    if (!box) return;
    box.innerHTML = svgHtml || '';
    box.classList.toggle('ovp', /data-kind="overpass-/.test(svgHtml || ''));
  }

  /* ---------------- 경로 계산 · 해석 ---------------- */
  // v39: 갈림길·진입로·출구는 좌우 90도 회전이 아니라 Y자 분기 화살표
  function forkArrowKey(mod) {
    return String(mod || '').indexOf('left') >= 0 ? 'fork_left' : 'fork_right';
  }
  // v39: Y자 갈림길 미니 다이어그램용 화살촉 (tip 기준, 진행 방향 dx/dy)
  function forkArrowHead(tx, ty, dx, dy, s, col, extra) {
    const L = Math.hypot(dx, dy) || 1;
    const ux = dx / L, uy = dy / L;
    const bx = tx - ux * s, by = ty - uy * s;
    const px = -uy * s * 0.62, py = ux * s * 0.62;
    return '<polygon points="' + tx.toFixed(1) + ',' + ty.toFixed(1) + ' ' +
      (bx + px).toFixed(1) + ',' + (by + py).toFixed(1) + ' ' +
      (bx - px).toFixed(1) + ',' + (by - py).toFixed(1) + '" fill="' + col + '"' + (extra || '') + '/>';
  }
  // v58: 고가도로 진입/옆길이면 모양 화살표(overpass_*)로 바꾸고 문구를 '고가도로 진입' / '고가도로 옆길' 로 통일
  function describeManeuver(m) {
    const d = describeManeuverCore(m);
    const ok = (d && d.kind !== 'arrive' && !d.merge && m && m.type !== 'merge') ? overpassArrowKind(m) : '';
    if (ok) {
      const left = String(m.modifier || '').indexOf('left') >= 0;
      d.ovp = ok;
      d.arrowKey = ok === 'enter' ? (left ? 'overpass_enter_left' : 'overpass_enter') : (left ? 'overpass_side_left' : 'overpass_side_right');
      d.verb = ok === 'enter' ? '고가도로 진입' : '고가도로 옆길';
      d.side = null;
    }
    return d;
  }
  function describeManeuverCore(m) {
    const mod = m.modifier || 'straight';
    // 좌/우 회전 계열에만 방향 단어를 둔다 (유턴·직진·회전교차로 등은 null)
    const side = { left: '왼쪽', right: '오른쪽', 'slight left': '왼쪽', 'slight right': '오른쪽' }[mod] || null;
    const sideWord = side || '오른쪽';
    const turn = mod === 'left' ? '좌회전' : mod === 'right' ? '우회전' :
      mod === 'slight left' ? '좌회전' : mod === 'slight right' ? '우회전' :
        mod === 'uturn' ? '유턴' : mod === 'straight' ? '직진' : '회전';
    const arrowKey = { left: 'left', right: 'right', 'slight left': 'slight_left', 'slight right': 'slight_right', uturn: 'uturn', straight: 'straight' }[mod] || 'straight';
    switch (m.type) {
      case 'turn':
      case 'end of road':
        if (mod === 'straight') return { kind: 'straight', arrowKey: 'straight', verb: '직진', side: null };
        return { kind: 'turn', arrowKey: arrowKey, verb: turn, side: side };
      case 'continue':
        if (mod === 'left' || mod === 'right') return { kind: 'turn', arrowKey: arrowKey, verb: turn, side: side };
        return { kind: 'straight', arrowKey: 'straight', verb: '직진', side: null };
      case 'new name':
        return { kind: 'straight', arrowKey: 'straight', verb: '직진', side: null };
      case 'fork':
        return { kind: 'turn', arrowKey: forkArrowKey(mod), verb: sideWord + ' 갈림길', side: side };
      case 'merge': {
        // v45: 합류 — 방향이 없으면(카카오 86 기본값 등) 방향 단어 없이 '합류'
        const hasDir = mod.indexOf('left') >= 0 || mod.indexOf('right') >= 0;
        return {
          kind: 'turn', merge: true,
          arrowKey: !hasDir ? 'straight' : (mod.indexOf('left') >= 0 ? 'slight_left' : 'slight_right'),
          verb: hasDir ? sideWord + ' 합류' : '합류',
          side: hasDir ? side : null
        };
      }
      case 'on ramp':
        return { kind: 'turn', arrowKey: forkArrowKey(mod), verb: sideWord + ' 진입로', side: side };
      case 'off ramp':
        return { kind: 'turn', arrowKey: forkArrowKey(mod), verb: sideWord + ' 출구', side: side };
      case 'roundabout':
        return { kind: 'turn', arrowKey: 'roundabout', verb: '회전교차로' + (m.exit ? ' ' + m.exit + '번째 출구' : ''), side: null };
      case 'arrive':
        return { kind: 'arrive', arrowKey: 'arrive', verb: '목적지', side: null };
      default:
        return { kind: 'turn', arrowKey: arrowKey, verb: turn, side: side };
    }
  }

  // v45: 합류 지점 판별 — OSRM maneuver.type 'merge' 또는 카카오 guides.type 86(분기 후 합류)
  function isMergeManeuver(m) {
    return !!(m && (m.type === 'merge' || m.kakaoType === 86));
  }

  // v45: 교차로의 다른 진입 가능 도로가 진행 방향(out) 기준 어느 쪽에 있는지 — 'left' | 'right' | 'both' | ''
  function junctionSideOf(it) {
    const br = it && it.bearings, en = it && it.entry;
    if (!br || !en || typeof it.out !== 'number' || it.out < 0 || it.out >= br.length) return '';
    let r = false, l = false;
    for (let j = 0; j < br.length; j++) {
      if (j === it.out || j === it.in || !en[j]) continue;
      const delta = ((Number(br[j]) - Number(br[it.out])) % 360 + 540) % 360 - 180;
      if (delta >= 35) r = true;
      else if (delta <= -35) l = true;
    }
    if (r && l) return 'both';
    if (r) return 'right';
    if (l) return 'left';
    return '';
  }

  // v45: "N번째 블록" 카운트 기준 — 목표 회전/도착 지점 100m 이내의 같은 방향 갈림길만 센다.
  //  (예: 목표 우회전이 200m 앞이고 50m 앞에 우회전 갈림길이 있으면 목표와 150m 차 → 세지 않음 · 일반 "우회전")
  const BLOCK_NEAR_M = 100;
  function blockDirNeed(desc) {
    if (!desc || desc.kind === 'straight' || desc.kind === 'arrive') return '';
    const v = String(desc.verb || '');
    if (v.indexOf('좌회전') >= 0 || desc.side === '왼쪽') return 'left';
    if (v.indexOf('우회전') >= 0 || desc.side === '오른쪽') return 'right';
    return '';
  }
  function countsAsBlockJunction(j, targetDist, desc) {
    if (!j || !(targetDist - j.dist <= BLOCK_NEAR_M)) return false;
    const need = blockDirNeed(desc);
    if (!need) return true;
    const js = j.side || '';
    return js === need || js === 'both';
  }

  // "오른쪽 4번째 블록 우회전" / "왼쪽 2번째 블록에서 좌회전" 처럼 N번째 블록 표현을 만든다.
  // 합류·진입로처럼 verb 안에 이미 방향(왼쪽/오른쪽)이 들어 있으면 방향을 겹쳐 쓰지 않는다.
  function blockManeuverText(desc, k) {
    if (k === 0) {
      // v45: "바로" 문구만 제거("앞" 유지) — 거리 숫자 옆에서 "앞 좌회전" 처럼 간결하게
      const front = '앞 ' + desc.verb;
      return { screen: front, voice: front };
    }
    const withSide = !!(desc.side && desc.verb !== '유턴' && desc.verb.indexOf(desc.side) < 0);
    const n = k + 1;
    return {
      screen: (withSide ? desc.side + ' ' : '') + n + '번째 블록 ' + desc.verb,
      voice: (withSide ? desc.side + ' ' : '') + n + '번째 블록에서 ' + desc.verb
    };
  }

  // OSRM route → 앱 내부 경로 구조 (v52: 경유지 다중 leg 합치기 — 모든 legs 의 steps 를 순서대로)
  function parseRoute(r) {
    const line = r.geometry.coordinates.map((c) => [c[1], c[0]]);
    const cum = [0];
    for (let i = 1; i < line.length; i++) {
      cum.push(cum[i - 1] + hav(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]));
    }
    const legs = r.legs || [];
    const firstSteps = (legs[0] && legs[0].steps) || [];
    const maneuvers = [];
    for (let li = 0; li < legs.length; li++) {
      const steps = (legs[li] && legs[li].steps) || [];
      const lastLeg = li === legs.length - 1;
      for (let i = 0; i < steps.length; i++) {
        if (i === 0) continue; // 각 leg 첫 step 은 출발·경유지 출발 지점
        if (!lastLeg && i === steps.length - 1) continue; // 중간 경유지 leg 의 arrive step 은 최종 도착이 아니므로 건너뜀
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
            if (j.dist < pm.dist - 0.5) junctions.push({ dist: j.dist, lat: it.location[1], lng: it.location[0], side: junctionSideOf(it) });
          }
        }
        junctions.sort((a, b) => a.dist - b.dist);
        // 차선 안내(OSRM intersections[].lanes): 회전 지점 바로 그 교차로에 실제 lanes가 있을 때만 사용
        let lanes = null;
        const firstInt = (st.intersections && st.intersections[0]) || null;
        const lastInt = (ints && ints.length) ? ints[ints.length - 1] : null;
        if (firstInt && firstInt.lanes && firstInt.lanes.length &&
            hav(firstInt.location[1], firstInt.location[0], m.location[1], m.location[0]) <= 15) {
          lanes = firstInt.lanes;
        } else if (lastInt && lastInt.lanes && lastInt.lanes.length &&
            hav(lastInt.location[1], lastInt.location[0], m.location[1], m.location[0]) <= 35) {
          lanes = lastInt.lanes;
        }
        if (lanes) {
          lanes = lanes.filter((l) => l && typeof l === 'object').map((l) => ({
            valid: !!l.valid,
            ind: (Array.isArray(l.indications) ? l.indications : []).filter((t) => typeof t === 'string')
          }));
          if (!lanes.length) lanes = null;
        }
        maneuvers.push({
          idx: i,
          dist: pm.dist,
          lat: m.location[1],
          lng: m.location[0],
          type: m.type,
          modifier: m.modifier || 'straight',
          exit: m.exit,
          road: (st.name || prev.name || '').trim(),
          ref: st.ref || prev.ref || '',
          junctions: junctions,
          lanes: lanes,
          shop: undefined
        });
      }
    }
    maneuvers.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < maneuvers.length; i++) maneuvers[i].idx = i + 1;
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      if (p[0] < minLat) minLat = p[0]; if (p[0] > maxLat) maxLat = p[0];
      if (p[1] < minLng) minLng = p[1]; if (p[1] > maxLng) maxLng = p[1];
    }
    return {
      line: line, cum: cum, totalDist: cum[cum.length - 1], duration: r.duration,
      startRoad: (firstSteps[0] && firstSteps[0].name || '').trim(),
      maneuvers: maneuvers, bbox: { minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng },
      corridor: [], warnCams: [], szZones: []
    };
  }

  async function fetchOsrm(urlBase, a, b, wps) {
    // v52: 경유지가 있으면 origin;wp1;wp2;...;dest 순서로 합쳐 요청 (OSRM 다중 경유지 지원)
    const pts = [a];
    for (let i = 0; i < (wps || []).length; i++) pts.push(wps[i]);
    pts.push(b);
    const coords = pts.map((p) => p.lng.toFixed(6) + ',' + p.lat.toFixed(6)).join(';');
    const u = urlBase + coords +
      '?steps=true&overview=full&geometries=geojson&annotations=false';
    const res = await fetch(u);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  /* ---------------- 🚗 실시간 카카오모빌리티 길찾기 (v39) ----------------
     - 엔드포인트: GET https://apis-navi.kakaomobility.com/v1/directions (자동차 길찾기 · 실시간 교통 반영)
     - REST API 키는 이 기기 localStorage(nav_km_key_v1)에만 저장. 코드·저장소에 키 없음.
     - 키가 없거나 API 오류(HTTP 오류·result_code≠0·타임아웃)면 기존 OSRM 길찾기로 자동 폴백. */
  const KM_KEY_STORE = 'nav_km_key_v1';
  const KM_API = 'https://apis-navi.kakaomobility.com/v1/directions';
  const KM_TIMEOUT_MS = 12000;

  function kmLoadKey() {
    try { return String(localStorage.getItem(KM_KEY_STORE) || '').trim(); } catch (e) { return ''; }
  }
  function kmStoreKey(k) {
    try { if (k) localStorage.setItem(KM_KEY_STORE, k); else localStorage.removeItem(KM_KEY_STORE); return true; }
    catch (e) { return false; }
  }
  function kmMaskKey(k) {
    k = String(k || '');
    if (!k) return '';
    return k.length <= 8 ? '········' : '········' + k.slice(-4);
  }
  function kmRenderKeyUI() {
    const st = $('kmKeyState'), txt = $('kmKeyStateTxt'), inp = $('kmKeyInput');
    const has = !!(S.km && S.km.key);
    if (st) { st.classList.toggle('on', has); st.classList.toggle('off', !has); }
    if (txt) txt.textContent = has ? '키 저장됨 · 카카오모빌리티 실시간 길찾기 사용' : '키 없음 · OSRM 무료 길찾기 사용';
    if (inp) inp.placeholder = has ? ('저장됨 (' + kmMaskKey(S.km.key) + ') · 바꾸려면 새 키 입력') : 'REST API 키 입력';
    // v55: ⓘ 팝업의 현재 길찾기 엔진 1줄도 즉시 갱신
    const ie = $('infoKmEngine');
    if (ie) ie.textContent = '현재 길찾기: ' + (has ? '카카오모빌리티 (실시간 교통)' : 'OSRM (무료 · 교통 미반영)');
  }
  function kmSetKey(raw) {
    const k = String(raw || '').replace(/\s+/g, '');
    S.km.key = k;
    kmStoreKey(k);
    kmRenderKeyUI();
  }
  function kmInit() {
    // URL ?kmkey= 는 1회 저장 후 주소에서 제거(히스토리·스크린샷에 키가 남지 않게)
    let urlKey = '';
    try {
      const p = new URLSearchParams(location.search);
      urlKey = String(p.get('kmkey') || '').trim();
      if (urlKey) {
        p.delete('kmkey');
        const qs = p.toString();
        const clean = location.pathname + (qs ? '?' + qs : '') + location.hash;
        try { history.replaceState(null, '', clean); } catch (e) { /* noop */ }
      }
    } catch (e) { urlKey = ''; }
    let stored = kmLoadKey();
    if (urlKey) { stored = urlKey.replace(/\s+/g, ''); kmStoreKey(stored); }
    S.km.key = stored;
    kmRenderKeyUI();
  }

  function kmDirectionsUrl(a, b, wps) {
    let u = KM_API + '?origin=' + a.lng.toFixed(6) + ',' + a.lat.toFixed(6) +
      '&destination=' + b.lng.toFixed(6) + ',' + b.lat.toFixed(6) +
      '&priority=RECOMMEND&road_details=true';
    // v52: 경유지 최대 5곳 — waypoints=lng1,lat1|lng2,lat2|... (encodeURIComponent 처리)
    const wp = (wps || []).slice(0, WP_MAX);
    if (wp.length) {
      const s = wp.map((p) => p.lng.toFixed(6) + ',' + p.lat.toFixed(6)).join('|');
      u += '&waypoints=' + encodeURIComponent(s);
    }
    return u;
  }
  function fetchKakaoRoute(key, a, b, wps) {
    return fetchWithTimeout(kmDirectionsUrl(a, b, wps), { headers: { Authorization: 'KakaoAK ' + key } }, KM_TIMEOUT_MS);
  }

  // 카카오 guides.type → 앱 maneuver type/modifier
  // 공식 표: 0 직진 · 1 좌회전 · 2 우회전 · 3 유턴 · 5 왼쪽 방향 · 6 오른쪽 방향 · 7~9 고속도로 출구 ·
  //   10~12 고속도로 입구 · 14 고가도로 진입 · 15 지하차도 진입 · 16/17 고가/지하차도 옆길 ·
  //   18~29 시계 방향 · 30~41 로터리 · 42~44 도시고속도로 출구 · 45~47 도시고속도로 입구 · 48/49 고속도로 진입 ·
  //   70~81 회전교차로 · 82 왼쪽 직진 · 83 오른쪽 직진 · 84 톨게이트 진입 · 85 원톨링 · 86 분기 후 합류 ·
  //   100 출발지 · 101 목적지 · 1000 경유지 · 300 톨게이트 · 301 휴게소
  function kakaoGuideTextDir(g) {
    const s = String(g || '');
    const l = s.indexOf('왼쪽') >= 0 || s.indexOf('좌회전') >= 0;
    const r = s.indexOf('오른쪽') >= 0 || s.indexOf('우회전') >= 0;
    if (l && !r) return 'left';
    if (r && !l) return 'right';
    return '';
  }
  function kakaoGuideToManeuver(type, guidance, geoDir) {
    const t = Number(type);
    const td = kakaoGuideTextDir(guidance);
    const dir = td || geoDir || '';
    const sl = dir === 'left' ? 'slight left' : 'slight right';
    switch (t) {
      case 1: return { type: 'turn', modifier: 'left' };
      case 2: return { type: 'turn', modifier: 'right' };
      case 3: case 23: return { type: 'turn', modifier: 'uturn' };
      case 5: return { type: 'fork', modifier: 'left' };
      case 6: return { type: 'fork', modifier: 'right' };
      // 고속도로/도시고속도로 출구 → off ramp (fork_left/right · Y자 갈림길)
      case 7: case 42: return { type: 'off ramp', modifier: sl };
      case 8: case 43: return { type: 'off ramp', modifier: 'slight left' };
      case 9: case 44: return { type: 'off ramp', modifier: 'slight right' };
      // 고속도로/도시고속도로 입구 → on ramp
      case 10: case 45: return { type: 'on ramp', modifier: sl };
      case 11: case 46: case 48: return { type: 'on ramp', modifier: 'slight left' };
      case 12: case 47: case 49: return { type: 'on ramp', modifier: 'slight right' };
      // 고가도로·지하차도 진입/옆길: 문구나 지오메트리 방향이 분명하면 갈림길, 아니면 직진
      case 14: case 15: case 16: case 17:
        if (td) return { type: 'fork', modifier: td };
        if (geoDir === 'left' || geoDir === 'right') return { type: 'fork', modifier: geoDir };
        return { type: 'continue', modifier: 'straight' };
      // 시계 방향 안내(18~29)
      case 18: case 19: return { type: 'fork', modifier: 'slight right' };
      case 20: case 21: case 22: return { type: 'turn', modifier: 'right' };
      case 24: case 25: case 26: return { type: 'turn', modifier: 'left' };
      case 27: case 28: return { type: 'fork', modifier: 'slight left' };
      case 29: return { type: 'continue', modifier: 'straight' };
      // 로터리(30~41)·회전교차로(70~81)
      case 30: case 31: case 32: case 33: case 34: case 35: case 36: case 37: case 38: case 39: case 40: case 41:
      case 70: case 71: case 72: case 73: case 74: case 75: case 76: case 77: case 78: case 79: case 80: case 81:
        return { type: 'roundabout', modifier: 'straight' };
      case 82: return { type: 'fork', modifier: 'slight left' };
      case 83: return { type: 'fork', modifier: 'slight right' };
      // v45: 86 분기 후 합류 → merge (합류 전용 300m·100m 음성)
      case 86: return { type: 'merge', modifier: dir === 'left' ? 'slight left' : dir === 'right' ? 'slight right' : 'straight' };
      case 84: case 85: case 61: case 62: case 300: case 301: case 1000: case 102:
      case 0: case 4: return { type: 'continue', modifier: 'straight' };
      case 101: return { type: 'arrive', modifier: 'straight' };
      default: {
        const s = String(guidance || '');
        if (s.indexOf('유턴') >= 0) return { type: 'turn', modifier: 'uturn' };
        if (s.indexOf('좌회전') >= 0) return { type: 'turn', modifier: 'left' };
        if (s.indexOf('우회전') >= 0) return { type: 'turn', modifier: 'right' };
        if (td) return { type: 'fork', modifier: td === 'left' ? 'slight left' : 'slight right' };
        return { type: 'continue', modifier: 'straight' };
      }
    }
  }

  // 경로 위 dist 지점의 진행 방향 변화각(도): + 오른쪽(시계) / - 왼쪽.
  // guides 문구에 방향이 없는 유형(14~17 등)의 좌우 판정 보조용. (기본 60도 이상만 분명한 방향으로 본다)
  // v58: 고가도로·지하차도 진입/옆길(14~17)은 완만한 분기(28도)도 좌/우로 판정
  function kakaoGeoDirAt(line, cum, dist, minDeg) {
    const total = cum[cum.length - 1] || 0;
    if (total < 40) return '';
    const route = { line: line, cum: cum, totalDist: total };
    const a = pointAtDist(route, Math.max(0, dist - 18));
    const b = pointAtDist(route, Math.min(total, dist + 18));
    const d = shortestDelta(a.heading, b.heading);
    const th = minDeg == null ? 60 : minDeg;
    if (d >= th) return 'right';
    if (d <= -th) return 'left';
    return '';
  }

  // expected(경로상 누적 거리) 부근만 투영해 guide 좌표의 경로상 거리를 구한다 (루프 도로에서 먼 구간에 붙지 않게)
  function kakaoGuideDist(line, cum, expected, gx, gy) {
    const total = cum[cum.length - 1];
    const e = clamp(expected, 0, total);
    let lo = 0, hi = cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= e) lo = mid; else hi = mid;
    }
    const ci = (e - cum[lo] <= cum[hi] - e) ? lo : hi;
    const ky = 110540, kx = Math.cos(gy * Math.PI / 180) * 111320;
    const px = gx * kx, py = gy * ky;
    let bestD2 = Infinity, best = e;
    const i0 = Math.max(0, ci - 12), i1 = Math.min(line.length - 2, ci + 12);
    for (let i = i0; i <= i1; i++) {
      const a = line[i], b = line[i + 1];
      const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let t = L2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / L2;
      t = clamp(t, 0, 1);
      const qx = ax + dx * t, qy = ay + dy * t;
      const d2 = (px - qx) * (px - qx) + (py - qy) * (py - qy);
      if (d2 < bestD2) { bestD2 = d2; best = cum[i] + (cum[i + 1] - cum[i]) * t; }
    }
    return best;
  }

  // 카카오모빌리티 routes[0] → 앱 내부 경로 구조 (parseRoute 와 동일 스키마)
  function parseKakaoRoute(kr) {
    const secs = (kr && kr.sections) || [];
    const line = [], cum = [0];
    for (let si = 0; si < secs.length; si++) {
      const roads = secs[si].roads || [];
      for (let ri = 0; ri < roads.length; ri++) {
        const v = roads[ri].vertexes || [];
        for (let k = 0; k + 1 < v.length; k += 2) {
          const lng = Number(v[k]), lat = Number(v[k + 1]);
          if (!isFinite(lat) || !isFinite(lng)) continue;
          if (line.length) {
            const last = line[line.length - 1];
            if (Math.abs(last[0] - lat) < 1e-9 && Math.abs(last[1] - lng) < 1e-9) continue;
            cum.push(cum[cum.length - 1] + hav(last[0], last[1], lat, lng));
          }
          line.push([lat, lng]);
        }
      }
    }
    if (line.length < 2) throw new Error('카카오 경로 좌표 없음');
    const geoTotal = cum[cum.length - 1];
    const sm = kr.summary || {};
    const apiDist = Number(sm.distance) || 0;
    const scale = apiDist > 0 ? geoTotal / apiDist : 1;

    const maneuvers = [];
    let secStart = 0, mIdx = 0, lastDist = -Infinity;
    for (let si = 0; si < secs.length; si++) {
      const sec = secs[si];
      const roads = sec.roads || [];
      const gs = sec.guides || [];
      let gsum = 0;
      for (let gi = 0; gi < gs.length; gi++) {
        const g = gs[gi];
        gsum += Number(g.distance) || 0;
        const t = Number(g.type);
        if (t === 100) continue; // 출발지
        const expected = (secStart + gsum) * scale;
        const gx = Number(g.x), gy = Number(g.y);
        let dist = kakaoGuideDist(line, cum, expected, gx, gy);
        const map = kakaoGuideToManeuver(t, g.guidance, kakaoGeoDirAt(line, cum, dist, (t >= 14 && t <= 17) ? 28 : 60));
        if (map.type === 'arrive') dist = geoTotal;
        // 같은 지점의 중복 안내는 건너뜀 (도착 안내는 유지)
        // v52: 경유지(continue) 지점과 같은 위치에 유턴·회전 안내가 겹치면 회전 안내를 남긴다
        if (map.type !== 'arrive' && dist <= lastDist + 1) {
          const prevM = maneuvers[maneuvers.length - 1];
          const replacePrev = !!(prevM && prevM.type === 'continue' && map.type !== 'continue' && Math.abs(dist - lastDist) <= 1.5);
          if (!replacePrev) continue;
          maneuvers.pop();
          lastDist = maneuvers.length ? maneuvers[maneuvers.length - 1].dist : -Infinity;
        }
        let road = '';
        if (map.type !== 'arrive') {
          const ri = Number(g.road_index);
          const rd = (isFinite(ri) && ri >= 0 && roads[ri]) ? roads[ri] : null;
          road = String((rd && rd.name) || '').trim();
          if (!road) {
            const gn = String(g.name || '').trim();
            if (gn && gn !== '출발지' && gn !== '목적지' && gn !== '경유지') road = gn;
          }
        }
        mIdx++;
        maneuvers.push({
          idx: mIdx, dist: dist, lat: gy, lng: gx,
          type: map.type, modifier: map.modifier, exit: map.exit,
          road: road, ref: '', junctions: [], lanes: null, shop: undefined,
          kakaoType: t, kakaoGuidance: String(g.guidance || ''), kakaoName: String(g.name || '')
        });
        lastDist = dist;
      }
      secStart += Number(sec.distance) || 0;
    }
    maneuvers.sort((a, b) => a.dist - b.dist);
    for (let i = 0; i < maneuvers.length; i++) maneuvers[i].idx = i + 1;
    if (!maneuvers.length || maneuvers[maneuvers.length - 1].type !== 'arrive') {
      const lp = line[line.length - 1];
      maneuvers.push({
        idx: maneuvers.length + 1, dist: geoTotal, lat: lp[0], lng: lp[1],
        type: 'arrive', modifier: 'straight', road: '', ref: '', junctions: [], lanes: null, shop: undefined,
        kakaoType: 101, kakaoGuidance: '목적지', kakaoName: '목적지'
      });
    }
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      if (p[0] < minLat) minLat = p[0]; if (p[0] > maxLat) maxLat = p[0];
      if (p[1] < minLng) minLng = p[1]; if (p[1] > maxLng) maxLng = p[1];
    }
    const firstRoads = (secs[0] && secs[0].roads) || [];
    return {
      line: line, cum: cum, totalDist: geoTotal,
      duration: Number(sm.duration) || 0,
      distance: apiDist || geoTotal,
      toll: Number(sm.fare && sm.fare.toll) || 0,
      startRoad: String((firstRoads[0] && firstRoads[0].name) || '').trim(),
      maneuvers: maneuvers,
      bbox: { minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng },
      corridor: [], warnCams: [], szZones: [],
      routeSource: 'kakao'
    };
  }

  async function computeRoute(dest, origin, opts) {
    opts = opts || {};
    origin = origin || { lat: S.pos.lat, lng: S.pos.lng };
    S.destination = dest;
    hideStartCard();
    // v52: 경유지 목록 — opts.waypoints 가 있으면 그것을, 없으면 WP_LIST 사용.
    //  출발지·목적지와 15m 이내로 겹치는 경유지는 제외(카카오 API 오류 방지)
    const wantWps = (opts.waypoints !== undefined ? opts.waypoints : WP_LIST) || [];
    const wps = [];
    for (let i = 0; i < wantWps.length && wps.length < WP_MAX; i++) {
      const w = wantWps[i];
      if (!w || !isFinite(w.lat) || !isFinite(w.lng)) continue;
      if (hav(w.lat, w.lng, origin.lat, origin.lng) <= 15) continue;
      if (hav(w.lat, w.lng, dest.lat, dest.lng) <= 15) continue;
      wps.push(w);
    }
    const useKm = !!(S.km && S.km.key);
    setStatus(useKm ? '카카오 실시간 경로 계산 중…' : '경로 계산 중…');
    try {
      let route = null;
      if (useKm) {
        // 1순위: 카카오모빌리티 실시간 교통 반영 자동차 길찾기 (키는 이 기기에만 저장)
        let kmErr = '';
        try {
          const kd = await fetchKakaoRoute(S.km.key, origin, dest, wps);
          const kr = kd && kd.routes && kd.routes[0];
          if (kr && (kr.result_code === 0 || kr.result_code == null) && kr.sections && kr.sections.length) {
            route = parseKakaoRoute(kr);
          } else {
            kmErr = 'result_code ' + (kr && kr.result_code) + ' ' + ((kr && kr.result_msg) || '');
          }
        } catch (e) { kmErr = (e && e.message) || String(e); }
        if (kmErr) console.warn('카카오 길찾기 실패 → OSRM 폴백:', kmErr);
      }
      if (!route) {
        // 키 없음/카카오 오류 → 기존 OSRM 무료 길찾기로 자동 폴백 (v52: 경유지 포함)
        let data = null;
        try { data = await fetchOsrm(OSRM_PRIMARY, origin, dest, wps); } catch (e) { data = null; }
        if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
          data = await fetchOsrm(OSRM_FALLBACK, origin, dest, wps);
        }
        if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
          throw new Error('경로를 찾지 못했습니다' + (data && data.code ? ' (' + data.code + ')' : ''));
        }
        route = parseRoute(data.routes[0]);
        route.routeSource = 'osrm';
      }
      S.routeSource = route.routeSource;
      route.originWasFallback = (S.pos.source !== 'gps');
      route.dest = dest;
      route.via = wps.slice();
      route.viaCount = wps.length;
      // v58: 경유지 없는 루트를 스냅샷으로 남겨 둔다 — 경유 취소 후 재계산이 실패해도 원래 목적지로 계속 안내
      if (!wps.length) { S.origRoute = route; S.origDestKey = wpDestKey(dest); }
      S.route = route;
      S.progress = 0;
      const wasNavActive = S.navActive; // v57: 안내 시작 시 왼쪽 메뉴 자동 접기 판별
      S.navActive = true;
      if (!wasNavActive && !opts.reroute) setSidebarCollapsed(true); // v57: 경로 안내 시작 → 왼쪽 사이드바 자동 접힘 ('펼치기'로 언제든 열기)
      S.overview = false; // v46: 새 경로 계산 → 전체 보기 해제
      S.progDrawn = -1;
      S.roadGeo = null;
      S.ann = { man: new Set(), cam: new Set(), over: new Set(), camPass: new Set(), camWatched: null, arrived: false };
      S.offRouteSince = 0;
      resetTurnAdvance(); // v57: 새 경로 → 턴 카드 즉시 전환 상태 초기화
      clearTimeout(S.rerouteRetry); S.rerouteRetry = null; // v54: 새 경로가 잡히면 예약된 재시도 취소
      drawRoute(route);
      renderMapCameras();
      drawCorridorMarkers();
      if (S.destMarker) { try { S.destMarker.setMap(null); } catch (e) { /* noop */ } S.destMarker = null; }
      if (S.map && !S.mapFailed && window.naver && naver.maps) {
        try {
          S.destMarker = new naver.maps.Marker({
            position: toLatLng(dest.lat, dest.lng), map: S.map, icon: destIcon(), zIndex: 800
          });
          const dname = dest.name || '목적지';
          naver.maps.Event.addListener(S.destMarker, 'click', () => {
            if (!S.infoWin) return;
            S.infoWin.setContent('<div class="pop"><b>' + esc(dname) + '</b><div class="pop-sub">도착지</div></div>');
            S.infoWin.open(S.map, S.destMarker);
          });
        } catch (e) { /* noop */ }
      }
      if (!opts.keepNavView) fitRoute(route);
      if (opts.keepNavView) {
        // v58: 경유 취소 후 — 경로 전체 맞춤으로 튀지 않고 주행 추종 뷰·안내를 그대로 이어 간다
        followStopAnim();
        S.overview = false;
        S.follow = true;
        S.userZoom = null;
        applyFollowView(S.pos.lat, S.pos.lng, drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed));
        updateRecenter();
      }
      drawWaypointMarkers();
      // 출발 멘트를 먼저 시작해 보호 가드를 세운 뒤 턴 카드·첫 회전 안내를 검사 (첫 회전 안내가 멘트를 끊지 않게)
      if (!S.sim.on && !opts.noStartVoice) announceStartVoice(route);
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
      loadRouteSchoolZones(route);
      prefetchShops(route);
      closeDrawer();
      closeParkPanel();
      closeChargePanel();
      return route;
    } catch (err) {
      console.error(err);
      toast('경로 계산 실패: ' + err.message, 4000);
      setStatus('경로 계산 실패 — 잠시 후 다시 시도하세요');
      return null;
    }
  }

  // v52: 경유지 중 이미 지나간 곳(현재 진행거리 이전)을 제외한 나머지 — 자동 재탐색 시 되돌아가지 않게
  function remainingWaypoints() {
    if (!WP_LIST.length) return [];
    if (!S.route || !S.route.line || !S.route.cum || !S.route.via || !S.route.via.length) return WP_LIST.slice();
    const out = [];
    for (let i = 0; i < WP_LIST.length; i++) {
      const w = WP_LIST[i];
      const p = projectToLine(w.lat, w.lng, S.route.line, S.route.cum);
      const passed = (p && p.lateral <= 120 && p.dist <= S.progress + 30);
      if (!passed) out.push(w);
    }
    return out;
  }

  // v54: 경로 이탈 자동 재탐색 — 하단 토스트 + "경로를 이탈하여 재탐색합니다." 음성(P2) → 현재 위치에서 다시 계산
  //  실패 시 4초 후 1회 자동 재시도(목적지가 바뀌거나 안내가 종료되면 중단)
  // v57: 램프 구간 보호 — fork/on ramp/off ramp 150m 이내에서는 이탈 판정을 50m · 3초로 완화
  //  (입체 램프에서 GPS 가 옆 차로·아래 도로로 편향돼도 정상 주행 중 오작동 재탐색 방지)
  const RAMP_ZONE_M = 150;
  const OFF_ROUTE_M = 30, OFF_ROUTE_MS = 2000;
  const RAMP_OFF_M = 50, RAMP_OFF_MS = 3000;
  function inRampZone(prog) {
    const ms = (S.route && S.route.maneuvers) || [];
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.type === 'fork' || m.type === 'on ramp' || m.type === 'off ramp') {
        if (Math.abs(m.dist - prog) <= RAMP_ZONE_M) return true;
      }
    }
    return false;
  }
  const REROUTE_COOLDOWN_MS = 8000; // 터널·고가도로 GPS 흔들림으로 API 과다 호출 방지
  const REROUTE_RETRY_MS = 4000;
  async function rerouteFromHere(lat, lng) {
    if (S.rerouting || !S.destination) return;
    S.rerouting = true;
    S.lastRerouteAt = performance.now();
    const dest = S.destination;
    const origin = { lat: lat, lng: lng };
    const wps = remainingWaypoints();
    toast('경로를 이탈하여 재탐색합니다', 3000);
    playClip('reroute', { prio: 2 });
    let rt = null;
    try {
      rt = await computeRoute(dest, origin, { waypoints: wps, reroute: true });
    } finally { S.rerouting = false; }
    if (rt) return;
    // v54: 경로 계산 실패 → 4초 후 1회 자동 재시도 (목적지 변경·안내 종료 시 중단)
    clearTimeout(S.rerouteRetry);
    S.rerouteRetry = setTimeout(() => {
      S.rerouteRetry = null;
      if (S.rerouting || !S.navActive || !S.destination || S.destination !== dest) return;
      S.rerouting = true;
      S.lastRerouteAt = performance.now();
      Promise.resolve(computeRoute(dest, origin, { waypoints: wps, reroute: true }))
        .catch(() => null)
        .finally(() => { S.rerouting = false; });
    }, REROUTE_RETRY_MS);
  }

  function drawRoute(route) {
    clearSchoolZoneLines();
    if (S.routeCase) { try { S.routeCase.setMap(null); } catch (e) { /* noop */ } S.routeCase = null; }
    if (S.routeLine) { try { S.routeLine.setMap(null); } catch (e) { /* noop */ } S.routeLine = null; }
    if (S.routePassedCase) { try { S.routePassedCase.setMap(null); } catch (e) { /* noop */ } S.routePassedCase = null; }
    if (S.routePassed) { try { S.routePassed.setMap(null); } catch (e) { /* noop */ } S.routePassed = null; }
    S.routeLL = null;
    S.progDrawn = -1;
    S.arrowRoute = null;
    if (!S.map || S.mapFailed || !window.naver || !naver.maps) return;
    const rc = routeColors();
    try {
      const path = route.line.map((p) => toLatLng(p[0], p[1]));
      S.routeLL = path;
      // 굵고 선명한 경로선: 흰 외곽선 20px + 네비 블루 본선 16px, 지나간 구간은 얇은 회색 외곽 + 반투명 흰색 선
      S.routeCase = new naver.maps.Polyline({
        map: S.map, path: path, strokeColor: rc['case'], strokeWeight: 20, strokeOpacity: 0.98,
        strokeLineCap: 'round', strokeLineJoin: 'round', zIndex: 10
      });
      S.routeLine = new naver.maps.Polyline({
        map: S.map, path: path, strokeColor: rc.line, strokeWeight: 16, strokeOpacity: 1,
        strokeLineCap: 'round', strokeLineJoin: 'round', zIndex: 11
      });
      S.routePassedCase = new naver.maps.Polyline({
        map: S.map, path: [], strokeColor: '#64748b', strokeWeight: 20, strokeOpacity: 0.28,
        strokeLineCap: 'round', strokeLineJoin: 'round', zIndex: 12
      });
      S.routePassed = new naver.maps.Polyline({
        map: S.map, path: [], strokeColor: '#ffffff', strokeWeight: 16, strokeOpacity: 0.7,
        strokeLineCap: 'round', strokeLineJoin: 'round', zIndex: 13
      });
    } catch (e) { console.warn('drawRoute failed', e); }
    updateRouteProgress();
  }

  function routeColors() {
    // 밝은 네이버 지도 → 선명한 네비 블루 본선 + 흰 외곽선
    return { line: '#0066ff', 'case': '#ffffff' };
  }

  // 지나간 경로 구간(반투명 흰색)을 현재 진행 지점까지 채우고, 앞으로 갈 파란 본선은 남은 구간만 남긴다.
  function updateRouteProgress() {
    if (!S.route) return;
    const prog = clamp(S.progress, 0, S.route.totalDist);
    if (S.progDrawn === prog) return;
    S.progDrawn = prog;
    const ll = S.routeLL;
    if (!ll) { updateRouteArrows(); return; }
    if (prog < 1) {
      try {
        if (S.routePassed) S.routePassed.setPath([]);
        if (S.routePassedCase) S.routePassedCase.setPath([]);
        if (S.routeCase) S.routeCase.setPath(ll);
        if (S.routeLine) S.routeLine.setPath(ll);
      } catch (e) { /* noop */ }
    } else {
      const line = S.route.line, cum = S.route.cum;
      let lo = 0, hi = cum.length - 1;
      while (lo < hi - 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= prog) lo = mid; else hi = mid;
      }
      const a = line[lo], b = line[hi];
      const seg = cum[hi] - cum[lo];
      const t = seg > 0 ? clamp((prog - cum[lo]) / seg, 0, 1) : 0;
      const tip = toLatLng(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      const passed = ll.slice(0, lo + 1).concat([tip]);
      const remain = [tip].concat(ll.slice(hi));
      try {
        if (S.routePassed) S.routePassed.setPath(passed);
        if (S.routePassedCase) S.routePassedCase.setPath(passed);
        if (S.routeCase) S.routeCase.setPath(remain);
        if (S.routeLine) S.routeLine.setPath(remain);
      } catch (e) { /* noop */ }
    }
    updateRouteArrows();
  }

  /* ---------------- 앞으로 갈 파란 경로선 위 진행 방향 화살표 ---------------- */
  // 앞으로 갈 파란선(#0066ff) 위에만 작은 흰색 화살촉을 화면 픽셀 기준 일정 간격(≈66px: 줌 18·위도 35.3에서 약 32m)으로 얹는다.
  // 지나간 구간(반투명 흰색)에는 표시하지 않고, 화면 밖 화살표는 숨긴다. DOM 노드는 최대 40개만 만들어 재사용.
  const ARROW_MAX = 40;
  const ARROW_SPACING_PX = 66;
  const ARROW_MIN_AHEAD_PX = 36;
  const ARROW_SVG = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<path d="M6 1.4 L10.9 10.6 L6 8.3 L1.1 10.6 Z" fill="#ffffff" stroke="rgba(0,32,80,.6)" stroke-width="1.1" stroke-linejoin="round"/></svg>';

  function arrowOverlayClass() {
    if (S.arrowCls) return S.arrowCls;
    function NavArrowOverlay() { naver.maps.OverlayView.call(this); }
    NavArrowOverlay.prototype = Object.create(naver.maps.OverlayView.prototype);
    NavArrowOverlay.prototype.constructor = NavArrowOverlay;
    NavArrowOverlay.prototype.onAdd = function () {
      let el = this._el;
      if (!el) {
        el = document.createElement('div');
        el.className = 'rnav-arrows';
        this._el = el;
      }
      const panes = this.getPanes();
      if (panes && panes.overlayLayer && el.parentNode !== panes.overlayLayer) panes.overlayLayer.appendChild(el);
    };
    NavArrowOverlay.prototype.onRemove = function () {
      if (this._el && this._el.parentNode) this._el.parentNode.removeChild(this._el);
    };
    NavArrowOverlay.prototype.draw = function () { paintRouteArrows(this); };
    S.arrowCls = NavArrowOverlay;
    return NavArrowOverlay;
  }

  function ensureArrowOverlay() {
    if (S.arrowOverlay) return S.arrowOverlay;
    if (!S.map || S.mapFailed || !window.naver || !naver.maps) return null;
    try {
      const ov = new (arrowOverlayClass())();
      ov.setMap(S.map);
      S.arrowOverlay = ov;
      if (ov._el) {
        for (let i = 0; i < S.arrowNodes.length; i++) {
          if (S.arrowNodes[i].parentNode !== ov._el) ov._el.appendChild(S.arrowNodes[i]);
        }
      }
      return ov;
    } catch (e) { console.warn('arrow overlay init failed', e); return null; }
  }

  // 현재 줌·위도에서 화살표 간격(미터)과 현재 위치 마커 앞 최소 거리(미터)
  function arrowMetrics(zoom, lat) {
    const mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom);
    return {
      spacing: clamp(ARROW_SPACING_PX * mpp, 6, 4000),
      minAhead: clamp(ARROW_MIN_AHEAD_PX * mpp, 4, 3000)
    };
  }

  function syncArrowNodes(n) {
    const host = S.arrowOverlay && S.arrowOverlay._el;
    while (S.arrowNodes.length < n) {
      const el = document.createElement('div');
      el.className = 'rnav-arr';
      el.innerHTML = ARROW_SVG;
      el.style.display = 'none';
      el._vis = false;
      if (host) host.appendChild(el);
      S.arrowNodes.push(el);
    }
    while (S.arrowNodes.length > n) {
      const el = S.arrowNodes.pop();
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
  }

  // 앞으로 갈 구간(현재 진행 지점 + minAhead 이후)에 화살표를 경로 거리 격자(k·간격)에 고정해 배치.
  // 격자가 경로 시작점 기준이라 주행 중에도 화살표가 도로 위에서 미끄러지지 않는다.
  function layoutRouteArrows(force) {
    if (!S.route || !S.map || S.mapFailed || !window.naver || !naver.maps) return;
    const zoom = S.map.getZoom();
    const latRef = S.pos && S.pos.lat != null ? S.pos.lat : S.route.line[0][0];
    const m = arrowMetrics(zoom, latRef);
    const prog = clamp(S.progress, 0, S.route.totalDist);
    if (!force && S.arrowZoom === zoom && S.arrowRoute === S.route && Math.abs(prog - S.arrowProg) < m.spacing * 0.45) {
      syncRouteArrows();
      return;
    }
    const ov = ensureArrowOverlay();
    if (!ov) return;
    S.arrowRoute = S.route;
    S.arrowZoom = zoom;
    S.arrowProg = prog;
    S.arrowSpacing = m.spacing;
    S.arrowMinAhead = m.minAhead;
    const items = [];
    const total = S.route.totalDist;
    const spacing = m.spacing;
    let k = Math.ceil((prog + m.minAhead) / spacing);
    for (; k * spacing <= total - 2 && items.length < ARROW_MAX; k++) {
      const s = k * spacing;
      const p = pointAtDist(S.route, s);
      const a = pointAtDist(S.route, Math.max(0, s - 4));
      const b = pointAtDist(S.route, Math.min(total, s + 4));
      const same = a.lat === b.lat && a.lng === b.lng;
      items.push({ s: s, lat: p.lat, lng: p.lng, deg: same ? p.heading : bearing(a.lat, a.lng, b.lat, b.lng), on: true });
    }
    S.arrowItems = items;
    syncArrowNodes(items.length);
    paintRouteArrows(ov);
  }

  // 진행 지점이 지나간 화살표는 즉시 숨긴다(파란선 앞쪽에만 남김)
  function syncRouteArrows() {
    if (!S.route || !S.arrowItems.length) return;
    const limit = S.progress + (S.arrowMinAhead || 0);
    let changed = false;
    for (let i = 0; i < S.arrowItems.length; i++) {
      const it = S.arrowItems[i];
      const on = it.s >= limit;
      if (it.on !== on) { it.on = on; changed = true; }
    }
    if (changed) paintRouteArrows(S.arrowOverlay);
  }

  // v52: 화살표 판 좌표 = 네이버 지도 투영(fromCoordToOffset)을 그대로 사용.
  //  같은 overlayLayer 판(z=101)에 그리는 파란 경로선 SVG path 와 완전히 같은 좌표계 → 판 이동량·map.setSize·2D↔3D 와 무관하게 오차 0
  function arrowPanePoint(proj, lat, lng) {
    if (proj && typeof proj.fromCoordToOffset === 'function') {
      try {
        const p = proj.fromCoordToOffset(new naver.maps.LatLng(lat, lng));
        if (p && isFinite(p.x) && isFinite(p.y)) return { x: p.x, y: p.y };
      } catch (e) { /* 폴백 */ }
    }
    return null;
  }

  // 화살표를 현재 지도 화면 픽셀 위치에 배치
  function paintRouteArrows(ov) {
    if (!ov || !ov._el || !S.map || S.mapFailed) return;
    const z = S.map.getZoom();
    if (S.route && S.arrowZoom !== z) { layoutRouteArrows(true); return; }
    const items = S.arrowItems, nodes = S.arrowNodes;
    if (!items.length) return;
    let proj = null;
    try { if (typeof S.map.getProjection === 'function') proj = S.map.getProjection(); } catch (e) { proj = null; }
    const c = S.map.getCenter();
    const frame = S.frame || { W: window.innerWidth, H: window.innerHeight, px: window.innerWidth / 2, py: window.innerHeight * CAR_PIVOT.y, M: 0 };
    // 폴백(투영 실패)용 판 이동량 보정
    const mapEl = $('map');
    const pane = ov._el.parentElement;
    let ox = 0, oy = 0;
    for (let e = pane; e && e !== mapEl; e = e.offsetParent) { ox += e.offsetLeft || 0; oy += e.offsetTop || 0; }
    const cw = llToWorld(c.lat(), c.lng(), z);
    // v52: 3D 원근 역보정 — 기울인 평면(scale 1.6 · rotateX 38°)의 세로 압축을 화살표에만 상쇄해
    //  2D·3D 모두 같은 크기·모양의 화살촉이 된다 (중심 좌표는 그대로 → 파란선 정중앙 유지)
    const inv = S.tiltApplied
      ? ' scale(' + (1 / TILT.scale).toFixed(4) + ', ' + (1 / (TILT.scale * TILT_COS)).toFixed(4) + ')'
      : '';
    for (let i = 0; i < items.length; i++) {
      const it = items[i], el = nodes[i];
      if (!el) continue;
      // 화면 밖 화살표는 #map overflow:hidden 으로 잘림 — 3D 에선 2D 회전 공식으로 가리면 보이는 화살표가 사라져 버림
      if (!it.on) {
        if (el._vis !== false) { el.style.display = 'none'; el._vis = false; }
        continue;
      }
      let pt = arrowPanePoint(proj, it.lat, it.lng);
      if (!pt) {
        const w = llToWorld(it.lat, it.lng, z);
        pt = { x: frame.M / 2 + (w.x - cw.x) - ox, y: frame.M / 2 + (w.y - cw.y) - oy };
      }
      const x = Math.round(pt.x * 10) / 10, y = Math.round(pt.y * 10) / 10;
      if (el._vis !== true) { el.style.display = ''; el._vis = true; }
      const deg = Math.round(it.deg * 10) / 10;
      if (el._tx !== x || el._ty !== y || el._deg !== deg || el._inv !== inv) {
        el._tx = x; el._ty = y; el._deg = deg; el._inv = inv;
        el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)' + inv + ' rotate(' + deg + 'deg)';
      }
    }
  }

  // 진행률 갱신 때 호출: 화살표 재배치가 필요하면 다시 계산, 아니면 보이기/숨김만 갱신
  function updateRouteArrows() {
    if (!S.route) return;
    layoutRouteArrows(false);
  }

  function clearRouteArrows() {
    S.arrowItems = [];
    S.arrowZoom = -1;
    S.arrowProg = -1;
    S.arrowSpacing = 0;
    S.arrowMinAhead = 0;
    S.arrowRoute = null;
    syncArrowNodes(0);
  }

  // 지도 위 빨간 ✕ 중간 교차로 마커는 제거됨 — ✕ 표시는 턴 카드 SVG 다이어그램·목록에만 표시

  function fitRoute(route) {
    S.follow = true;
    S.userZoom = null;
    S.routeFit = true; // v50: 경로 전체 맞춤 뷰 → 3D 라도 잠시 2D 수직 항공뷰로 편다
    followStopAnim();
    updateRecenter();
    if (!S.map || S.mapFailed) return;
    const bb = route.bbox;
    const portrait = window.innerWidth < 760 || (window.innerHeight > window.innerWidth);
    const padL = portrait ? 10 : 90, padR = portrait ? 10 : 100, padT = portrait ? 240 : 320, padB = portrait ? 120 : 90;
    const W = window.innerWidth, H = window.innerHeight;
    const availW = Math.max(120, W - padL - padR), availH = Math.max(120, H - padT - padB);
    const sw = llToWorld(bb.minLat, bb.minLng, 0), ne = llToWorld(bb.maxLat, bb.maxLng, 0);
    const spanX = Math.max(1e-9, Math.abs(ne.x - sw.x)), spanY = Math.max(1e-9, Math.abs(sw.y - ne.y));
    let z = Math.floor(Math.log2(Math.min(availW / spanX, availH / spanY)));
    z = clamp(z, 6, 18);
    const k = Math.pow(2, z);
    const bcx = (sw.x + ne.x) / 2 * k, bcy = (sw.y + ne.y) / 2 * k;
    // 경로 bbox 중심을 패딩 안 가용 영역의 한가운데에 둔다. (지도 중심은 화면 피벗 50%·78%에 나타나므로 그만큼 보정)
    const qx = padL + availW / 2, qy = padT + availH / 2;
    const cx = bcx + (W * CAR_PIVOT.x - qx);
    const cy = bcy + (H * CAR_PIVOT.y - qy);
    const center = worldToLl(cx, cy, z);
    mapSetView(center.lat, center.lng, z);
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
        corridor.push({ lat: lat, lng: lng, lim: c[2], type: c[3], cnt: c[4] || 1, name: c[5] || '', rdist: p.dist, lateral: p.lateral, side: camSideTag(p.lateral, p.side) });
      }
    }
    // v60: 이동식·박스형 단속 지점도 같은 코리도어(경로 좌우 150m → 경고는 35m)에 합친다
    if (S.mobileCams) {
      for (let i = 0; i < S.mobileCams.length; i++) {
        const c = S.mobileCams[i];
        const lat = c[0], lng = c[1];
        if (lat < bb.minLat - padLat || lat > bb.maxLat + padLat || lng < bb.minLng - padLng || lng > bb.maxLng + padLng) continue;
        const p = projectToLine(lat, lng, route.line, route.cum, segIdx);
        if (p.lateral > 150) continue;
        corridor.push({ lat: lat, lng: lng, lim: c[2], type: 5, cnt: 1, booth: c[4] ? 1 : 0, name: c[5] || '', rdist: p.dist, lateral: p.lateral, side: camSideTag(p.lateral, p.side) });
      }
    }
    // v61: 사용자 등록 카메라(내등록 박스형)도 같은 코리도어(경로 좌우 150m → 경고 35m)에 합친다
    if (S.userCams && S.userCams.length) {
      for (let i = 0; i < S.userCams.length; i++) {
        const c = S.userCams[i];
        const lat = +c.lat, lng = +c.lng;
        if (lat < bb.minLat - padLat || lat > bb.maxLat + padLat || lng < bb.minLng - padLng || lng > bb.maxLng + padLng) continue;
        const p = projectToLine(lat, lng, route.line, route.cum, segIdx);
        if (p.lateral > 150) continue;
        corridor.push({ id: c.id, lat: lat, lng: lng, lim: c.lim, type: 5, cnt: 1, booth: 1, name: c.name, rdist: p.dist, lateral: p.lateral, side: camSideTag(p.lateral, p.side), user: true });
      }
    }
    corridor.sort((a, b) => a.rdist - b.rdist);
    route.corridor = corridor;
    // v48: 같은 제한속도·같은 대분류(일반 과속/구간단속) 60m 이내 양방향 중복은 1개로 병합
    // → 지도 마커(drawCorridorMarkers) · HUD/음성/통과 차임(updateCameraHud) 모두 같은 병합 목록을 쓴다
    const near = dedupCameras(corridor.filter((c) => c.lateral <= 35));
    route.nearCams = near;
    // v57: 속도제한 있는 기타(type 3) 카메라 + 이동식/박스형으로 명시된 카메라까지 경고 대상에 포함
    route.warnCams = near.filter(isWarnCam);
    renderMapCameras();
    drawCorridorMarkers();
    updateCameraHud(S.sim.on ? S.sim.speed : S.pos.speed);
    if (S.route === route) updateStatusLine();
  }

  /* ---------------- 🚸 v47: 전국 어린이보호구역 (schoolzones/) ----------------
     공공데이터포털 전국어린이보호구역표준데이터 → schoolzones/{lat}_{lng}.json ([lat,lng,"시설명","종류"])
     경로 좌우 120m 이내 시설을 반경 300m + 가장 가까운 교차로(블록 경계) 컷으로 [startDist, endDist] 산출 */
  function szTileKeyOf(lat, lng) { return Math.floor(lat / SZ_GRID) + '_' + Math.floor(lng / SZ_GRID); }
  function szTileKeysForBox(minLat, maxLat, minLng, maxLng) {
    const keys = [];
    if (!S.szIndex || !S.szIndex.tiles) return keys;
    const a0 = Math.floor(minLat / SZ_GRID), a1 = Math.floor(maxLat / SZ_GRID);
    const b0 = Math.floor(minLng / SZ_GRID), b1 = Math.floor(maxLng / SZ_GRID);
    for (let a = a0; a <= a1; a++) {
      for (let b = b0; b <= b1; b++) {
        const k = a + '_' + b;
        if (S.szIndex.tiles[k]) keys.push(k);
      }
    }
    return keys;
  }
  function ensureSzTile(key) {
    if (S.szTiles.has(key)) return Promise.resolve(S.szTiles.get(key));
    if (S.szTilePromises.has(key)) return S.szTilePromises.get(key);
    const p = fetch('schoolzones/' + key + '.json', { cache: 'force-cache' })
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) => {
        S.szTiles.set(key, arr);
        S.szLoaded += arr.length;
        return arr;
      })
      .catch(() => [])
      .finally(() => { S.szTilePromises.delete(key); });
    S.szTilePromises.set(key, p);
    return p;
  }
  async function loadSzIndex() {
    try {
      const r = await fetch('schoolzones/index.json', { cache: 'no-cache' });
      if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status));
      S.szIndex = await r.json();
      if (S.route) loadRouteSchoolZones(S.route);
      updateStatusLine();
      renderInfo();
    } catch (e) {
      console.warn('schoolzone index load failed', e);
    }
  }

  // 경로 위 블록(교차로) 경계 후보: maneuvers(회전·분기·직진 결정점) + junctions(다른 길로 빠질 수 있는 교차로)
  function schoolZoneBlockCuts(route) {
    const cuts = [];
    const ms = route.maneuvers || [];
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (!m) continue;
      if (m.type === 'arrive') continue;
      if (typeof m.dist === 'number' && m.dist > 0) cuts.push(m.dist);
      const js = m.junctions || [];
      for (let j = 0; j < js.length; j++) {
        if (typeof js[j].dist === 'number' && js[j].dist > 0) cuts.push(js[j].dist);
      }
    }
    cuts.sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i < cuts.length; i++) {
      if (!out.length || cuts[i] - out[out.length - 1] > 2) out.push(cuts[i]);
    }
    return out;
  }

  // 시설 좌표 목록 → 보호구역 구간 [start, end] (반경 300m + 가장 가까운 블록 경계까지 컷 + 30m 이내 병합)
  function buildSchoolZones(route, facilities) {
    const segIdx = buildSegIndex(route.line);
    const cuts = schoolZoneBlockCuts(route);
    const total = route.totalDist;
    const raw = [];
    for (let i = 0; i < facilities.length; i++) {
      const f = facilities[i];
      if (!f || !isFinite(f.lat) || !isFinite(f.lng)) continue;
      const p = projectToLine(f.lat, f.lng, route.line, route.cum, segIdx);
      if (p.lateral > SZ_CORRIDOR) continue;
      const c = p.dist;
      const baseS = Math.max(0, c - SZ_RADIUS), baseE = Math.min(total, c + SZ_RADIUS);
      let s = baseS, e = baseE;
      // centerDist 이전에서 가장 가까운 교차로가 반경 안쪽이면 그 교차로가 시작
      for (let j = cuts.length - 1; j >= 0; j--) {
        const d = cuts[j];
        if (d < c - 0.5) { if (d >= baseS) s = d; break; }
      }
      // centerDist 이후에서 가장 가까운 교차로가 반경 안쪽이면 그 교차로가 종점
      for (let j = 0; j < cuts.length; j++) {
        const d = cuts[j];
        if (d > c + 0.5) { if (d <= baseE) e = d; break; }
      }
      if (!(e > s + 1)) continue;
      raw.push({ start: s, end: e, center: c, name: f.name || '어린이보호구역', kind: f.kind || '', lat: f.lat, lng: f.lng });
    }
    raw.sort((a, b) => a.start - b.start || a.end - b.end);
    const zones = [];
    for (let i = 0; i < raw.length; i++) {
      const z = raw[i];
      const last = zones[zones.length - 1];
      if (last && z.start <= last.end + 30) {
        if (z.end > last.end) last.end = z.end;
        if (last.names.length < 6) last.names.push(z.name);
        continue;
      }
      zones.push({ start: z.start, end: z.end, names: [z.name], kind: z.kind });
    }
    return zones;
  }

  function clearSchoolZoneLines() {
    for (let i = 0; i < S.szLines.length; i++) {
      try { S.szLines[i].setMap(null); } catch (e) { /* noop */ }
    }
    S.szLines = [];
  }

  // 경로상 [start, end] 구간을 노란 길로 색칠 (파란 본선 바로 아래 zIndex 10.5 · 굵기 26 · 투명도 0.72)
  function drawSchoolZoneLines(route) {
    clearSchoolZoneLines();
    if (!S.map || S.mapFailed || !window.naver || !naver.maps || !route || !route.szZones || !route.szZones.length) return;
    try {
      const line = route.line, cum = route.cum;
      for (let zi = 0; zi < route.szZones.length; zi++) {
        const z = route.szZones[zi];
        const a = Math.max(0, z.start), b = Math.min(route.totalDist, z.end);
        if (!(b > a)) continue;
        const pts = [pointAtDist(route, a)];
        for (let i = 0; i < line.length; i++) {
          if (cum[i] > a && cum[i] < b) pts.push({ lat: line[i][0], lng: line[i][1] });
        }
        pts.push(pointAtDist(route, b));
        const path = pts.map((p) => toLatLng(p.lat, p.lng));
        const pl = new naver.maps.Polyline({
          map: S.map, path: path, strokeColor: '#facc15', strokeWeight: 26, strokeOpacity: 0.72,
          strokeLineCap: 'round', strokeLineJoin: 'round', zIndex: 10.5
        });
        S.szLines.push(pl);
      }
    } catch (e) { console.warn('drawSchoolZoneLines failed', e); }
  }

  async function loadRouteSchoolZones(route) {
    if (!S.szIndex) return;
    const bb = route.bbox;
    const keys = szTileKeysForBox(bb.minLat - 0.003, bb.maxLat + 0.003, bb.minLng - 0.003, bb.maxLng + 0.003);
    for (let i = 0; i < keys.length; i += 6) {
      await Promise.all(keys.slice(i, i + 6).map(ensureSzTile));
    }
    if (S.route !== route) return;
    const facs = [];
    for (let k = 0; k < keys.length; k++) {
      const arr = S.szTiles.get(keys[k]);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i];
        facs.push({ lat: a[0], lng: a[1], name: a[2], kind: a[3] });
      }
    }
    route.szZones = buildSchoolZones(route, facs);
    route.szFacilityCount = facs.length;
    drawSchoolZoneLines(route);
    if (S.route === route) { updateSchoolZoneHud(S.progress); updateStatusLine(); }
  }

  function fmtSzDist(m) {
    m = Math.max(0, m);
    if (m >= 1000) return (m / 1000).toFixed(1) + 'km';
    return Math.max(0, Math.round(m / 10) * 10) + 'm';
  }

  function findSchoolZone(prog) {
    const zs = S.route && S.route.szZones;
    if (!zs || !zs.length) return null;
    for (let i = 0; i < zs.length; i++) {
      const z = zs[i];
      if (prog > z.end) continue;
      if (prog < z.start - SZ_SHOW_BEFORE) continue;
      if (prog < z.start) return { zone: z, inside: false, dist: z.start - prog };
      return { zone: z, inside: true, dist: Math.max(0, z.end - prog) };
    }
    return null;
  }

  // 어린이보호구역 배지: 진입 200m 전 ~ 종점까지 거리/단계 표시 후 자동 숨김
  function updateSchoolZoneHud(prog) {
    const el = $('schoolZoneWarn');
    if (!el) return;
    if (!S.navActive || !S.route) {
      el.classList.add('hidden');
      el.classList.remove('inside');
      return;
    }
    const hit = findSchoolZone(typeof prog === 'number' ? prog : S.progress);
    if (!hit) {
      el.classList.add('hidden');
      el.classList.remove('inside');
      return;
    }
    $('szDist').textContent = fmtSzDist(hit.dist);
    $('szPhase').textContent = hit.inside ? '종점' : '전';
    el.classList.toggle('inside', hit.inside);
    el.title = hit.zone.names.join(' · ') + ' 어린이보호구역';
    el.classList.remove('hidden');
  }

  /* ---------------- 코너 1층 상가명 (카카오 categorySearch → Overpass / Photon 폴백) ---------------- */
  const SHOP_PREFER_AMENITY = new Set([
    'cafe', 'restaurant', 'fast_food', 'convenience', 'pharmacy', 'bank', 'atm', 'ice_cream',
    'bar', 'pub', 'food_court', 'biergarten', 'fuel', 'clinic', 'dentist', 'doctors', 'veterinary', 'post_office'
  ]);
  const SHOP_SKIP_AMENITY = new Set([
    'parking', 'toilets', 'bus_station', 'bicycle_parking', 'charging_station', 'telephone',
    'waste_basket', 'bench', 'shelter', 'drinking_water', 'vending_machine', 'recycling',
    'clock', 'fountain', 'smoking_area', 'grave_yard', 'cemetery', 'bicycle_rental', 'taxi'
  ]);
  const SHOP_BAD_NAME = /(아파트|빌라|주차장|화장실|정류장|버스정류소|지하보도|육교|공영주차)/;

  function fetchWithTimeout(url, opts, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(); } catch (e) { /* noop */ } }, ms);
    const o = Object.assign({}, opts || {}, { signal: ctl.signal });
    return fetch(url, o).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).finally(() => clearTimeout(timer));
  }

  function overpassQuery(lat, lng) {
    const around = 'around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6);
    return '[out:json][timeout:6];(' +
      'nwr(' + around + ')["name"]["shop"];' +
      'nwr(' + around + ')["name"]["amenity"];' +
      'nwr(' + around + ')["name"]["office"];' +
      'nwr(' + around + ')["name"]["craft"];' +
      ');out center 40;';
  }

  function scoreShopCandidate(name, dist, kind, prefer, maxDist) {
    if (!name || name.length > 22) return null;
    if (SHOP_BAD_NAME.test(name)) return null;
    if (dist > (maxDist || 48)) return null;
    return { name: name, dist: Math.round(dist), kind: kind, score: dist + (prefer ? 0 : 28) };
  }

  function pickShopFromOverpass(elements, lat, lng) {
    let best = null;
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i], t = el.tags || {};
      const plat = el.lat != null ? el.lat : (el.center && el.center.lat);
      const plon = el.lon != null ? el.lon : (el.center && el.center.lon);
      if (plat == null || plon == null) continue;
      const am = t.amenity || '';
      if (SHOP_SKIP_AMENITY.has(am)) continue;
      const dist = hav(lat, lng, plat, plon);
      const prefer = !!t.shop || !!t.craft || SHOP_PREFER_AMENITY.has(am);
      const kind = t.shop ? 'shop=' + t.shop : (am ? 'amenity=' + am : (t.office ? 'office=' + t.office : (t.craft ? 'craft=' + t.craft : '')));
      const cand = scoreShopCandidate((t.name || '').trim(), dist, kind, prefer, 48);
      if (cand && (!best || cand.score < best.score)) best = cand;
    }
    return best ? { name: best.name, dist: best.dist, kind: best.kind } : null;
  }

  function pickShopFromPhoton(features, lat, lng) {
    let best = null;
    for (let i = 0; i < features.length; i++) {
      const f = features[i] || {};
      const p = f.properties || {};
      const c = f.geometry && f.geometry.coordinates;
      if (!c) continue;
      const key = p.osm_key || '';
      if (key !== 'shop' && key !== 'amenity' && key !== 'office' && key !== 'craft') continue;
      if (key === 'amenity' && SHOP_SKIP_AMENITY.has(p.osm_value || '')) continue;
      const dist = hav(lat, lng, c[1], c[0]);
      const prefer = key === 'shop' || key === 'craft' || SHOP_PREFER_AMENITY.has(p.osm_value || '');
      const cand = scoreShopCandidate(String(p.name || '').trim(), dist, key + '=' + (p.osm_value || ''), prefer, 60);
      if (cand && (!best || cand.score < best.score)) best = cand;
    }
    return best ? { name: best.name, dist: best.dist, kind: best.kind } : null;
  }

  async function photonShop(lat, lng) {
    const u = 'https://photon.komoot.io/reverse?lat=' + lat.toFixed(6) + '&lon=' + lng.toFixed(6) + '&limit=15';
    const d = await fetchWithTimeout(u, {}, 4000);
    return pickShopFromPhoton((d && d.features) || [], lat, lng);
  }

  function lookupShop(lat, lng) {
    const k = lat.toFixed(5) + ',' + lng.toFixed(5);
    if (S.shopCache.has(k)) return Promise.resolve(S.shopCache.get(k));
    if (S.shopPending.has(k)) return S.shopPending.get(k);
    const p = (async () => {
      let shop = null;
      // 1순위: 카카오 categorySearch (주요 1층 상가 카테고리, 반경 45m 거리순 → 가장 가까운 1곳)
      if (!S.kakaoPlaces) { try { await waitKakaoReady(1500); } catch (e) { /* noop */ } }
      if (S.kakaoPlaces && S.shopNet.kkFail < 3) {
        try {
          shop = await kakaoShop(lat, lng);
          S.shopNet.kkFail = 0;
        } catch (e) {
          S.shopNet.kkFail++;
          shop = null;
        }
      }
      // 폴백: 기존 Overpass → Photon
      if (!shop && S.shopNet.ovFail < 2) {
        const q = encodeURIComponent(overpassQuery(lat, lng));
        try {
          const d = await fetchWithTimeout(OVERPASS_URL + '?data=' + q, {}, 7000);
          S.shopNet.ovFail = 0;
          shop = pickShopFromOverpass((d && d.elements) || [], lat, lng);
        } catch (e) {
          S.shopNet.ovFail++;
          if (S.shopNet.ovFail < 2) {
            try {
              const d2 = await fetchWithTimeout(OVERPASS_FALLBACK + '?data=' + q, {}, 5000);
              shop = pickShopFromOverpass((d2 && d2.elements) || [], lat, lng);
              S.shopNet.ovFail = 0;
            } catch (e2) { /* 조용히 무시 */ }
          }
        }
      }
      if (!shop) {
        try { shop = await photonShop(lat, lng); } catch (e) { /* 조용히 무시 */ }
      }
      S.shopCache.set(k, shop);
      return shop;
    })().finally(() => { S.shopPending.delete(k); });
    S.shopPending.set(k, p);
    return p;
  }

  // 경로 계산 직후, 가까운 앞쪽 회전 지점부터 순차 조회 → 턴 카드 부제·음성에 반영
  function prefetchShops(route) {
    const token = ++S.shopToken;
    const ms = route.maneuvers || [];
    (async () => {
      let count = 0;
      for (let i = 0; i < ms.length && count < 30; i++) {
        if (token !== S.shopToken || S.route !== route || !S.navActive) return;
        const m = ms[i];
        if (!m || m.type === 'arrive' || m.lat == null || m.lng == null) continue;
        count++;
        let shop = null;
        try { shop = await lookupShop(m.lat, m.lng); } catch (e) { shop = null; }
        if (token !== S.shopToken || S.route !== route) return;
        m.shop = shop || false;
        if (S.navActive) {
          const next = findNextManeuver(S.progress);
          if (next === m) updateTurnCard();
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    })();
  }

  function shopSpot(sh) {
    return sh.dist <= 25 ? sh.name + ' 코너' : sh.name + ' 앞';
  }

  // 턴 카드 부제용 상가 문구: "스타벅스 앞 우회전" / "컴포즈커피 코너 좌회전"
  function shopPhrase(m, desc) {
    const sh = m && m.shop;
    if (!sh || !sh.name) return '';
    if (desc && desc.kind === 'straight') return sh.name + ' 앞 직진';
    const verb = (desc && desc.verb) || '';
    return shopSpot(sh) + ' ' + verb;
  }

  // v39: 카카오 guides.guidance → 턴 카드 메인 문구 (방면·IC 등 유용한 문장만. "우회전"·"12시 방향" 같은 중복 문구는 '')
  const KAKAO_GUIDE_GENERIC = /^(출발지|목적지|경유지|우회전|좌회전|직진|유턴|12시 방향|톨게이트 진입|원톨링 진입|지하차도 옆길|고가도로 옆길|고가도로 진입|지하차도 진입|도시고속도로 입구|도시고속도로 출구|고속도로 입구|고속도로 출구)$/;
  function kakaoGuideMain(m) {
    if (!m || m.kakaoType == null) return '';
    const g = String(m.kakaoGuidance || '').trim();
    if (!g || KAKAO_GUIDE_GENERIC.test(g)) return '';
    return g.replace(/방면으로\s+/g, ' 방면 ').replace(/\s+/g, ' ');
  }

  /* ---------------- 다음 회전 카드 ---------------- */
  function findNextManeuver(prog) {
    const ms = S.route.maneuvers;
    for (let i = 0; i < ms.length; i++) {
      if (ms[i].dist > prog + 1.5) return ms[i];
    }
    return null;
  }

  /* ---------------- v57: 좌/우 전환 후 턴 카드 즉시 다음 step 전환 ----------------
     GPS 지연으로 S.progress 가 교차로를 바로 넘기지 못해도,
     ① 교차로 15m 이내를 한 번이라도 찍고 ② 진행 heading 이 40° 이상 돌아 ③ 새 도로 방향과 맞으면 즉시 다음 maneuver 로 넘긴다.
     (진행거리가 교차로 12m 전에 도달했거나, 찍었던 거리가 다시 멀어져도 같은 조건이면 전환) */
  function resetTurnAdvance() {
    S.turnAdv = { nearIdx: 0, headingAtNear: null, advancedIdx: 0 };
  }
  function turnEffectiveProgress() {
    let pr = S.progress;
    const ta = S.turnAdv;
    if (ta && ta.advancedIdx && S.route) {
      const ms = S.route.maneuvers || [];
      for (let i = 0; i < ms.length; i++) {
        if (ms[i].idx === ta.advancedIdx && pr < ms[i].dist + 1.6) { pr = ms[i].dist + 1.6; break; }
      }
    }
    return pr;
  }
  function routeHeadingAfter(dist, ahead) {
    if (!S.route || !S.route.totalDist) return null;
    const total = S.route.totalDist;
    const a = pointAtDist(S.route, Math.min(total, dist + 6));
    const b = pointAtDist(S.route, Math.min(total, dist + (ahead || 24)));
    if (hav(a.lat, a.lng, b.lat, b.lng) < 4) return null;
    return bearing(a.lat, a.lng, b.lat, b.lng);
  }
  function updateTurnAdvance() {
    if (!S.route || !S.navActive) return;
    if (!S.turnAdv) resetTurnAdvance();
    const ta = S.turnAdv;
    const next = findNextManeuver(turnEffectiveProgress());
    if (!next || next.type === 'arrive') return;
    const d = next.dist - S.progress;
    if (d <= 15 && d >= -80 && ta.nearIdx !== next.idx) {
      ta.nearIdx = next.idx;
      ta.headingAtNear = S.pos.heading;
    }
    if (ta.nearIdx !== next.idx || ta.headingAtNear == null || S.pos.heading == null) return;
    const afterH = routeHeadingAfter(next.dist, 24);
    if (afterH == null) return;
    const h = S.pos.heading;
    const rot = Math.abs(shortestDelta(ta.headingAtNear, h));
    const aligned = Math.abs(shortestDelta(h, afterH)) <= 35;
    const geoPassed = S.progress >= next.dist - 12;
    const stuckBehind = d > 15;
    if (rot >= 40 && aligned && (geoPassed || d <= 40 || stuckBehind)) {
      ta.advancedIdx = next.idx;
      ta.nearIdx = 0; ta.headingAtNear = null;
    }
  }

  function shortBlockText(desc, k) {
    if (desc.kind === 'arrive') return '목적지';
    if (desc.merge) return '후 합류'; // v45: 합류 목록 행은 "<거리> 후 합류"
    if (desc.ovp) return (k > 0 ? (k + 1) + '번째 블록 ' : '앞 ') + desc.verb; // v58: 앞 고가도로 진입 · 앞 고가도로 옆길
    if (desc.kind === 'straight') return k > 0 ? (k + 1) + '번째 블록 직진' : '계속 직진';
    if (k === 0) return '앞 ' + desc.verb; // v45: "바로" 제거 · "앞" 유지
    return (k + 1) + '번째 블록 ' + desc.verb;
  }

  // v59: 아래 카드 미리보기 — 턴 카드 화살표와 같은 고가도로 원근 아이콘을 132×124로 키워 그린다
  //  (진입 = 가운데 ↑ / 옆길 = 오른쪽 또는 왼쪽 옆길로 휘는 굵은 화살표)
  function buildOverpassSvg(key) {
    const k = String(key || '');
    const isSide = k.indexOf('overpass_side') === 0 || k.indexOf('side') >= 0;
    const kind = isSide ? (k.indexOf('left') < 0 ? 'side-right' : 'side-left') : 'enter';
    return '<svg viewBox="0 0 132 124" xmlns="http://www.w3.org/2000/svg" data-kind="overpass-' + kind + '"><g transform="translate(13.55 0) scale(2.3846)">' + overpassIconBody(kind) + '</g></svg>';
  }

  // SVG 교차로 미니 다이어그램 (IMG_2863 스타일)
  function buildTurnSvg(next, desc, d, shown) {
    const W = 132, H = 124; // 기존 H=184 → 약 2/3 높이(화살표 길이 1/3 축소)
    const KY = H / 184;
    const Y = (y) => Math.round(y * KY * 10) / 10;
    const carX = 66, carY = Y(170);
    const topY = Y(46), bendY = Y(104);
    const mod = (next && next.modifier) || 'straight';
    // v58: 고가도로 진입/옆길 maneuver → 전용 고가도로 다이어그램
    if (desc && String(desc.arrowKey || '').indexOf('overpass_') === 0) return buildOverpassSvg(desc.arrowKey);
    // v39: 갈림길·진입로·출구(fork / on ramp / off ramp) → Y자 분기 다이어그램
    //   진행할 가지 = 밝은 흰색 본선 + 노란 화살촉(뒤에 노란 글로우), 반대 가지 = 어두운 반투명 회색
    const isFork = !!(next && (next.type === 'fork' || next.type === 'on ramp' || next.type === 'off ramp') && /left|right/.test(mod));
    if (isFork) {
      const toRight = mod.indexOf('right') >= 0;
      const splitY = Y(84), shoulderY = Y(48), endY = Y(24);
      const stem = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + splitY;
      const rPath = 'M' + carX + ' ' + splitY + ' Q' + carX + ' ' + Y(64) + ' ' + (carX + 18) + ' ' + shoulderY + ' L' + (W - 28) + ' ' + endY;
      const lPath = 'M' + carX + ' ' + splitY + ' Q' + carX + ' ' + Y(64) + ' ' + (carX - 18) + ' ' + shoulderY + ' L28 ' + endY;
      const tipR = { x: W - 28 + 6, y: endY - 6, dx: (W - 28) - (carX + 18), dy: endY - shoulderY };
      const tipL = { x: 28 - 6, y: endY - 6, dx: 28 - (carX - 18), dy: endY - shoulderY };
      const good = toRight ? tipR : tipL, bad = toRight ? tipL : tipR;
      const goodPath = toRight ? rPath : lPath, badPath = toRight ? lPath : rPath;
      return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" data-kind="fork-' + (toRight ? 'right' : 'left') + '">' +
        // 가지 말아야 할 반대쪽 가지 (어두운 반투명 회색)
        '<path d="' + badPath + '" fill="none" stroke="#5b6573" stroke-width="13" stroke-linecap="round" stroke-linejoin="round" opacity=".4"/>' +
        forkArrowHead(bad.x, bad.y, bad.dx, bad.dy, 11, '#5b6573', ' opacity=".4"') +
        // 공통 줄기
        '<path d="' + stem + '" fill="none" stroke="#6f7a8b" stroke-width="19" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>' +
        '<path d="' + stem + '" fill="none" stroke="#eef3fa" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>' +
        // 진행할 가지: 노란 글로우 + 흰 본선 + 노란 화살촉
        '<path d="' + goodPath + '" fill="none" stroke="#ffd43b" stroke-width="25" stroke-linecap="round" stroke-linejoin="round" opacity=".26"/>' +
        '<path d="' + goodPath + '" fill="none" stroke="#6f7a8b" stroke-width="19" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>' +
        '<path d="' + goodPath + '" fill="none" stroke="#ffffff" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>' +
        forkArrowHead(good.x, good.y, good.dx, good.dy, 15, '#ffd43b', ' stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"') +
        '<polygon points="' + (carX - 8) + ',' + (carY + 7) + ' ' + carX + ',' + (carY - 5) + ' ' + (carX + 8) + ',' + (carY + 7) + '" fill="#ffd43b" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>' +
        '</svg>';
    }
    let dir = 'straight';
    if (desc && desc.kind === 'arrive') dir = 'straight';
    else if (mod === 'uturn') dir = 'uturn';
    else if (mod.indexOf('left') >= 0) dir = 'left';
    else if (mod.indexOf('right') >= 0) dir = 'right';
    const arrowR = (x, y, col) => '<polygon points="' + (x - 3) + ',' + (y - 10) + ' ' + (x + 15) + ',' + y + ' ' + (x - 3) + ',' + (y + 10) + '" fill="' + col + '"/>';
    const arrowL = (x, y, col) => '<polygon points="' + (x + 3) + ',' + (y - 10) + ' ' + (x - 15) + ',' + y + ' ' + (x + 3) + ',' + (y + 10) + '" fill="' + col + '"/>';
    const arrowU = (x, y, col) => '<polygon points="' + (x - 11) + ',' + (y + 3) + ' ' + x + ',' + (y - 14) + ' ' + (x + 11) + ',' + (y + 3) + '" fill="' + col + '"/>';
    let mainPath = '', altPath = '', head = '', altHead = '';
    // v49: 일반 좌/우회전은 90° 직각 꺾임(┌─ / ─┐) · 갈림길(fork/on ramp/off ramp)은 위 isFork Y자 분기 그대로
    if (dir === 'right') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + topY + ' L' + (W - 26) + ' ' + topY;
      altPath = 'M' + carX + ' ' + topY + ' L26 ' + topY;
      head = arrowR(W - 24, topY, '#f1f5f9');
      altHead = arrowL(24, topY, '#667080');
    } else if (dir === 'left') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + topY + ' L26 ' + topY;
      altPath = 'M' + carX + ' ' + topY + ' L' + (W - 26) + ' ' + topY;
      head = arrowL(24, topY, '#f1f5f9');
      altHead = arrowR(W - 24, topY, '#667080');
    } else if (dir === 'uturn') {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + Y(106) + ' Q' + carX + ' ' + Y(64) + ' ' + (carX - 22) + ' ' + Y(64) + ' Q' + (carX - 44) + ' ' + Y(64) + ' ' + (carX - 44) + ' ' + Y(106) + ' L' + (carX - 44) + ' ' + Y(126);
      head = '<polygon points="' + (carX - 55) + ',' + (Y(126) - 2) + ' ' + (carX - 44) + ',' + (Y(142) + 2) + ' ' + (carX - 33) + ',' + (Y(126) - 2) + '" fill="#f1f5f9"/>';
    } else {
      mainPath = 'M' + carX + ' ' + carY + ' L' + carX + ' ' + Y(28);
      head = arrowU(carX, Y(26), '#f1f5f9');
    }
    // 지나칠 교차로: 도로 옆 막대 + 빨간 원형 ✕
    const sideSign = dir === 'left' ? -1 : 1;
    const jx = carX + sideSign * 40;
    const stubX = carX + sideSign * 24;
    const zoneTop = dir === 'straight' ? Y(68) : Y(108);
    const zoneBottom = Y(150);
    let marks = '';
    let lastY = zoneBottom + 100;
    const arr = (shown || []).slice().sort((a, b) => a.rem - b.rem);
    for (let i = 0; i < arr.length; i++) {
      const rem = arr[i].rem;
      const f = d > 0 ? clamp(rem / d, 0, 1) : 0;
      let y = zoneBottom - f * (zoneBottom - zoneTop);
      if (lastY <= zoneBottom) y = Math.min(y, lastY - 15.5);
      if (y < zoneTop) y = zoneTop;
      lastY = y;
      const ys = y.toFixed(1);
      marks += '<line x1="' + (carX + sideSign * 7) + '" y1="' + ys + '" x2="' + stubX + '" y2="' + ys + '" stroke="#8f99a8" stroke-width="6" stroke-linecap="round" opacity=".85"/>' +
        '<circle cx="' + jx + '" cy="' + ys + '" r="9.5" fill="#e5484d" stroke="#fff" stroke-width="1.8"/>' +
        '<path d="M' + (jx - 3.8) + ' ' + (y - 3.8).toFixed(1) + ' L' + (jx + 3.8) + ' ' + (y + 3.8).toFixed(1) + ' M' + (jx + 3.8) + ' ' + (y - 3.8).toFixed(1) + ' L' + (jx - 3.8) + ' ' + (y + 3.8).toFixed(1) + '" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>';
    }
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" data-kind="' + (dir === 'left' || dir === 'right' ? 'right-angle-' + dir : dir) + '">' +
      (altPath ? '<path d="' + altPath + '" fill="none" stroke="#667080" stroke-width="9" stroke-linecap="round" stroke-linejoin="miter" opacity=".55"/>' + altHead : '') +
      '<path d="' + mainPath + '" fill="none" stroke="#6f7a8b" stroke-width="19" stroke-linecap="round" stroke-linejoin="miter" opacity=".55"/>' +
      '<path d="' + mainPath + '" fill="none" stroke="#eef3fa" stroke-width="15" stroke-linecap="round" stroke-linejoin="miter"/>' +
      head + marks +
      '<polygon points="' + (carX - 8) + ',' + (carY + 7) + ' ' + carX + ',' + (carY - 5) + ' ' + (carX + 8) + ',' + (carY + 7) + '" fill="#ffd43b" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>' +
      '</svg>';
  }

  function buildTurnList(next, desc, d, k, shown, isPreview) {
    // "✕ 거리 지나가세요" 행은 표시하지 않음 (SVG 교차로 다이어그램의 빨간 ✕ 표시는 그대로 유지)
    // v57: 아래 카드 다음 방향 미리보기(isPreview)는 거리(밝은 흰색)·방향 글자(연회색)를 더 크게
    return '<div class="tl-row tl-turn' + (isPreview ? ' tl-next' : '') + '"><div class="tl-txt"><b>' + fmtDistShort(d) + '</b><span>' + esc(shortBlockText(desc, k)) + '</span></div></div>';
  }

  /* ---------------- 차선 안내 바 (OSRM intersections[].lanes — 실제 데이터 있을 때만) ---------------- */
  const LANE_SHOW_DIST = 500; // 회전 지점 500m 앞부터 차선 안내 표시
  const LANE_MAX = 8;         // 알약 폭이 넘치지 않게 동시에 그리는 차선 상한
  let laneBarKey = '';
  let laneBarMode = ''; // v46: '' | 'lane' | 'hp'
  let hipassBarKey = '';

  function hideLaneBar() {
    const bar = $('laneBar');
    if (bar) { bar.classList.add('hidden'); bar.classList.remove('hp'); }
    laneBarMode = ''; hipassBarKey = ''; laneBarKey = '';
  }

  function laneIndSet(lane) {
    const set = new Set();
    const ind = (lane && lane.ind) || [];
    for (let i = 0; i < ind.length; i++) set.add(ind[i]);
    return set;
  }

  // OSRM lanes[].indications → 24×40 차선 화살표 SVG path (한 차선에 여러 방향이면 합쳐서 그림)
  function laneGlyphPaths(lane) {
    const s = laneIndSet(lane);
    const st = s.has('straight') || s.has('none') || s.size === 0;
    const lt = s.has('left') || s.has('slight left') || s.has('sharp left');
    const rt = s.has('right') || s.has('slight right') || s.has('sharp right');
    const ut = s.has('uturn');
    const P = [];
    if (ut) return ['M17 38 V17 Q17 9 11.5 9 Q6 9 6 17 V28', 'M1 23 L6 29 L11 23'];
    if (st) P.push('M12 38 V10 M6.5 15.5 L12 9 L17.5 15.5');
    if (lt || rt) {
      if (!st) P.push('M12 38 V25');
      if (lt && rt) {
        P.push('M12 25 Q12 14 4 14', 'M10 8 L4 14 L10 20');
        P.push('M12 25 Q12 14 20 14', 'M14 8 L20 14 L14 20');
      } else if (lt) {
        if (s.has('slight left')) P.push('M12 25 L6.5 12', 'M5.1 18.3 L6.5 12 L12 15.4');
        else if (s.has('sharp left')) P.push('M12 25 L12 21 L6 21 L6 11', 'M1 16 L6 10 L11 16');
        else P.push('M12 25 Q12 14 4 14', 'M10 8 L4 14 L10 20');
      } else {
        if (s.has('slight right')) P.push('M12 25 L17.5 12', 'M18.9 18.3 L17.5 12 L12 15.4');
        else if (s.has('sharp right')) P.push('M12 25 L12 21 L18 21 L18 11', 'M13 16 L18 10 L23 16');
        else P.push('M12 25 Q12 14 20 14', 'M14 8 L20 14 L14 20');
      }
    }
    if (!P.length) P.push('M12 38 V10 M6.5 15.5 L12 9 L17.5 15.5');
    return P;
  }

  function renderLaneBar(lanes) {
    const bar = $('laneBar');
    if (!bar) return;
    if (!lanes || !lanes.length) { bar.classList.add('hidden'); laneBarMode = ''; return; }
    if (laneBarMode !== 'lane') { laneBarMode = 'lane'; laneBarKey = ''; bar.classList.remove('hp'); }
    const n = Math.min(lanes.length, LANE_MAX);
    let key = '';
    for (let i = 0; i < n; i++) key += (lanes[i].valid ? '1' : '0') + (lanes[i].ind || []).join(',') + '|';
    if (key !== laneBarKey) {
      laneBarKey = key;
      let html = '';
      for (let i = 0; i < n; i++) {
        const ln = lanes[i];
        const col = ln.valid ? '#ffffff' : 'rgba(255,255,255,0.28)';
        html += '<div class="lane' + (ln.valid ? ' valid' : '') + '">' +
          '<svg viewBox="0 0 24 40" aria-hidden="true" focusable="false">' +
          '<path d="' + laneGlyphPaths(ln).join(' ') + '" fill="none" stroke="' + col + '" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>';
      }
      bar.innerHTML = html;
    }
    bar.classList.remove('hidden');
  }

  /* ---------------- v46: 하이패스 차로 바 (전국 고속도로 톨게이트 1km 이내) ----------------
     공공데이터포털 한국도로공사_영업소별 하이패스차로 운영현황 → tollgates/hipass.json
     차로 코드: H=하이패스 · M=다차로하이패스 · F=화물차 하이패스 · G=일반 · X=미운영(표시 안 함) */
  const HIPASS_SHOW_DIST = 1000; // 톨게이트 1km 앞부터 표시
  const HIPASS_TOLL_DIST = 300;  // 300m 앞부터 통행료 표시

  function loadHipass() {
    if (S.hipassP) return S.hipassP;
    S.hipassP = fetch('tollgates/hipass.json', { cache: 'force-cache' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !d.gates) return;
        S.hipass = d;
        const idx = { exact: {}, base: {} };
        Object.keys(d.gates).forEach((name) => {
          const full = name.toUpperCase().replace(/\s+/g, '');
          idx.exact[full] = name;
          const base = full.replace(/\([^)]*\)/g, '').replace(/_.*$/, '');
          if (!base) return;
          if (!(base in idx.base)) idx.base[base] = name;
          else if (idx.base[base] !== name) idx.base[base] = null; // 동명이인(오포 등) → 추측하지 않음
        });
        S.hipassIdx = idx;
        if (S.route && S.navActive) updateTurnCard();
      })
      .catch(() => null);
    return S.hipassP;
  }

  function normTollKey(s) {
    return String(s || '').toUpperCase().replace(/\s+/g, '')
      .replace(/(영업소|요금소|톨게이트|나들목|개방식|TG|IC)/g, '');
  }

  function isTollManeuver(m) {
    if (!m) return false;
    const t = Number(m.kakaoType);
    if (t === 84 || t === 85 || t === 300) return true;
    const txt = String(m.kakaoName || '') + ' ' + String(m.kakaoGuidance || '') + ' ' + String(m.road || '');
    if (/톨게이트|영업소|요금소/.test(txt)) return true;
    return /(^|[\s(])TG($|[\s)])/i.test(txt);
  }

  // 카카오 guides 문맥으로 입구/출구 판정 (톨게이트 진입은 입구·출구 모두 type 84)
  function tollDirection(m) {
    const txt = String(m.kakaoGuidance || '') + ' ' + String(m.kakaoName || '') + ' ' + String(m.road || '');
    if (/출구/.test(txt)) return '출구';
    if (/입구/.test(txt)) return '입구';
    const ms = (S.route && S.route.maneuvers) || [];
    let i = -1;
    for (let j = 0; j < ms.length; j++) if (ms[j] === m) { i = j; break; }
    if (i < 0) return '';
    const ON = [10, 11, 12, 45, 46, 47, 48, 49], OFF = [7, 8, 9, 42, 43, 44];
    for (let j = i - 1; j >= 0 && j >= i - 2; j--) {
      if (m.dist - ms[j].dist > 2000) break;
      const t = Number(ms[j].kakaoType);
      if (ON.indexOf(t) >= 0) return '입구';
      if (t === 84 || t === 85 || t === 300) break;
    }
    for (let j = i + 1; j < ms.length && j <= i + 2; j++) {
      if (ms[j].dist - m.dist > 4000) break;
      const t = Number(ms[j].kakaoType);
      if (OFF.indexOf(t) >= 0) return '출구';
      if (t === 84 || t === 85 || t === 300) break;
    }
    return '';
  }

  // 가장 가까운 전방 톨게이트(1km 이내)
  function findTollAhead() {
    const ms = (S.route && S.route.maneuvers) || [];
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.dist <= S.progress + 1.5) continue;
      const d = m.dist - S.progress;
      if (d > HIPASS_SHOW_DIST) break;
      if (isTollManeuver(m)) return { m: m, d: d };
    }
    return null;
  }

  function hipassGatesFor(m) {
    if (!S.hipass || !S.hipass.gates) return null;
    const idx = S.hipassIdx || { exact: {}, base: {} };
    const q = normTollKey(m.kakaoName);
    if (!q) return null;
    let name = idx.exact[q] || null;
    if (!name && idx.base[q] !== undefined) name = idx.base[q];
    if (!name) return null;
    const gate = S.hipass.gates[name];
    if (!gate) return null;
    let dir = tollDirection(m);
    let lanes = '';
    if (dir) {
      // 방향을 판정했으면 그 방향 차로만 사용 (없으면 추측하지 않음)
      if (!gate[dir]) return null;
      lanes = gate[dir];
    } else {
      // 방향을 정할 수 없을 때: 방향별 차로가 모두 같으면(또는 한 방향뿐이면) 표시, 다르면 추측하지 않음
      const keys = Object.keys(gate);
      if (keys.length === 1) { dir = keys[0]; lanes = gate[keys[0]]; }
      else if (keys.length === 2 && gate[keys[0]] === gate[keys[1]]) { lanes = gate[keys[0]]; dir = ''; }
      else return null;
    }
    return { name: name, dir: dir, lanes: lanes.replace(/X/g, '') };
  }

  function renderHipassBar(toll, d) {
    const bar = $('laneBar');
    if (!bar) return false;
    const hit = hipassGatesFor(toll.m);
    if (!hit || !hit.lanes) {
      if (laneBarMode === 'hp') { bar.classList.add('hidden'); bar.classList.remove('hp'); laneBarMode = ''; hipassBarKey = ''; laneBarKey = ''; }
      return false;
    }
    const dstr = fmtDistShort(d);
    const fare = (d <= HIPASS_TOLL_DIST && S.route && S.route.toll > 0) ? ('통행료 ' + Number(S.route.toll).toLocaleString('ko-KR') + '원') : '';
    const key = hit.name + '|' + hit.dir + '|' + hit.lanes + '|' + dstr + '|' + fare;
    if (key !== hipassBarKey) {
      hipassBarKey = key;
      const dispName = (String(toll.m.kakaoName || '').trim() || (hit.name + 'TG'));
      const codes = hit.lanes.split('');
      let lanesHtml = '';
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 'H') lanesHtml += '<div class="hp-lane h"><b>Hi</b></div>';
        else if (c === 'M') lanesHtml += '<div class="hp-lane h"><b>Hi</b><i>다차로</i></div>';
        else if (c === 'F') lanesHtml += '<div class="hp-lane h f"><b>Hi</b><i>화물</i></div>';
        else if (c === 'G') lanesHtml += '<div class="hp-lane g"><b>일반</b></div>';
      }
      bar.innerHTML = '<div class="hp-head"><span class="hp-title"><b>' + esc(dispName) + '</b> 하이패스 차로' + (hit.dir ? ' (' + esc(hit.dir) + ')' : '') + '</span>' +
        '<span class="hp-meta"><span class="hp-dist">' + esc(dstr) + '</span>' + (fare ? '<span class="hp-toll">' + esc(fare) + '</span>' : '') + '</span></div>' +
        '<div class="hp-row">' + lanesHtml + '</div>';
    }
    bar.classList.add('hp');
    bar.classList.remove('hidden');
    if (laneBarMode !== 'hp') { laneBarMode = 'hp'; laneBarKey = ''; }
    return true;
  }

  function updateHipassBar() {
    if (!S.route || !S.navActive) return false;
    if (!S.hipass && !S.hipassP) loadHipass();
    const toll = findTollAhead();
    if (!toll) {
      if (laneBarMode === 'hp') { const bar = $('laneBar'); if (bar) { bar.classList.add('hidden'); bar.classList.remove('hp'); } laneBarMode = ''; hipassBarKey = ''; laneBarKey = ''; }
      return false;
    }
    return renderHipassBar(toll, toll.d);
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
    if (!S.route || !S.navActive) { card.classList.add('hidden'); hideLaneBar(); updateRoadPill(); return; }
    card.classList.remove('hidden');
    updateTurnAdvance(); // v57: 전환 후 즉시 다음 step 으로 넘겼는지 반영
    const next = findNextManeuver(turnEffectiveProgress());
    const ovpKindNow = next ? overpassArrowKind(next) : '';
    const ovpEl = $('turnOvp');
    if (ovpEl) { // v58: 고가 진입/옆길 화살표 아래 배지 — '고가 진입' / '고가 옆길'
      ovpEl.classList.toggle('hidden', !ovpKindNow);
      if (ovpKindNow) ovpEl.textContent = ovpKindNow === 'enter' ? '고가 진입' : '고가 옆길';
    }
    if (!next) {
      hideLaneBar();
      setTurnArrow('arrive');
      $('turnMain').textContent = '목적지에 도착했습니다';
      $('turnSub').textContent = S.destination ? shortDestName(S.destination) : '';
      $('turnDistNum').textContent = '0';
      $('turnDistUnit').textContent = 'm';
      setTurnDiagram(buildTurnSvg(null, { kind: 'arrive' }, 0, []));
      $('turnList').innerHTML = '<div class="tl-row tl-turn"><div class="tl-txt"><b>도착</b><span>목적지</span></div></div>';
      $('tcBody').classList.add('hidden');
      updateRoadPill();
      if (!S.ann.arrived) { S.ann.arrived = true; playClip('arrive'); }
      return;
    }
    const d = Math.max(0, next.dist - S.progress);
    const desc = describeManeuver(next);
    // v45: 카카오 86(분기 후 합류)이 다른 type 으로 들어와도 합류로 취급
    if (isMergeManeuver(next) && !desc.merge) { desc.merge = true; desc.verb = '합류'; desc.side = null; desc.arrowKey = 'straight'; }
    const ahead = [];
    for (let i = 0; i < next.junctions.length; i++) {
      const j = next.junctions[i];
      // v45: 목표 100m 이내 + 같은 방향 갈림길만 카운트(그 외는 설명·✕ 제외)
      if (j.dist > S.progress + 3 && j.dist < next.dist - 1 && countsAsBlockJunction(j, next.dist, desc)) {
        ahead.push({ dist: j.dist, rem: j.dist - S.progress, lat: j.lat, lng: j.lng });
      }
    }
    const k = ahead.length;
    const isMerge = isMergeManeuver(next) || !!desc.merge;
    const kg = desc.kind !== 'arrive' ? kakaoGuideMain(next) : '';
    let main, sub = '';
    if (desc.kind === 'arrive') {
      main = d <= 25 ? '목적지에 도착했습니다' : '목적지까지 진행';
      sub = (S.destination ? shortDestName(S.destination) : '') + (next.road ? ' · ' + next.road : '');
    } else if (isMerge) {
      // v45: 합류 지점 — "N m 후 합류" 를 카드 메인으로 선명하게
      main = fmtDist(d) + ' 후 합류';
      sub = kg || ((desc.side ? desc.side + ' 합류' : '') + (next.road ? (desc.side ? ' · ' : '') + next.road : ''));
    } else if (!desc.ovp && shopPhrase(next, desc)) {
      // 코너 상가명이 있으면 그것을 메인으로, 카카오 방면 안내는 아래 줄에 함께
      main = shopPhrase(next, desc);
      sub = kg;
    } else if (kg) {
      // v39: 카카오 guides.guidance(예: "남양산IC 구포 방면 우회전")를 턴 카드 메인으로
      main = kg;
      sub = '';
    } else if (desc.ovp) {
      // v58: 고가도로 진입/옆길 문구 (카카오 기본 문구가 빈 경우)
      main = blockManeuverText(desc, k).screen;
      if (next.road) main += ' · ' + next.road;
      sub = '';
    } else if (desc.kind === 'straight') {
      main = k > 0 ? (k + 1) + '번째 블록 직진' : '계속 직진';
      if (next.road) main += ' · ' + next.road;
      sub = '';
    } else {
      main = blockManeuverText(desc, k).screen;
      if (next.road) main += ' · ' + next.road;
      sub = '';
    }
    // 지나칠 교차로: 가까운 3곳까지, 목록은 먼 곳(위) → 가까운 곳(아래) 순
    const shown = ahead.slice(0, 3).reverse();
    setTurnArrow(desc.arrowKey);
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
    // v46: 아래 박스(.tc-body) — ① 100m 이내 같은 방향 N번째 블록 교차로가 있으면 교차로 다이어그램,
    //      ② 없으면 그 다음 방향(afterNext) 미리보기, ③ 둘 다 없으면 숨김
    const body = $('tcBody');
    if (shown.length > 0) {
      setTurnDiagram(buildTurnSvg(next, desc, d, shown));
      $('turnList').innerHTML = buildTurnList(next, desc, d, k, shown);
      body.classList.remove('hidden');
    } else {
      const ms = S.route.maneuvers || [];
      let ai = -1;
      for (let i = 0; i < ms.length; i++) if (ms[i] === next) { ai = i; break; }
      const afterNext = ai >= 0 && ai + 1 < ms.length ? ms[ai + 1] : null;
      if (afterNext) {
        const aDesc = describeManeuver(afterNext);
        const aD = Math.max(0, afterNext.dist - next.dist);
        setTurnDiagram(buildTurnSvg(afterNext, aDesc, aD, []));
        $('turnList').innerHTML = buildTurnList(afterNext, aDesc, aD, 0, [], true);
        body.classList.remove('hidden');
      } else {
        body.classList.add('hidden');
      }
    }
    // v46: 톨게이트 1km 이내면 하이패스 차로 바 우선 · 아니면 회전 차선 안내(OSRM lanes · 500m 이내)
    if (!updateHipassBar()) {
      renderLaneBar(next.lanes && next.lanes.length && desc.kind !== 'arrive' && d > 1 && d <= LANE_SHOW_DIST ? next.lanes : null);
    }
    updateRoadPill();
    // 음성: 500m / 150m 사전 안내 · 100m 임박("잠시 후 …") — v53: 임박 멘트를 80m → 100m 로 당김(기존 v37 은 80m)
    // v40: 갈림길 30m 직전 재안내 제거 — 갈림길·일반 회전 모두 500/150/100 (next.idx:th 키로 중복 재생 방지)
    // v45: 합류(merge · 카카오 86)는 100m(P2) 한 번만 · 일반 회전은 500/150/100
    const ths = isMerge ? [100] : [500, 150, 100];
    let chosen = null;
    if (isMerge) {
      if (d <= 100 && !S.ann.man.has(next.idx + ':100')) chosen = 100;
    } else {
      for (let i = 0; i < ths.length; i++) {
        const th = ths[i];
        if (d <= th && !S.ann.man.has(next.idx + ':' + th)) chosen = th;
      }
    }
    if (chosen != null) {
      // 단계 표시를 먼저 기록 — 아래에서 생략되더라도 끝난 뒤 뒤늦게 다시 나오지 않게
      for (let i = 0; i < ths.length; i++) {
        if (ths[i] >= chosen) S.ann.man.add(next.idx + ':' + ths[i]);
      }
      // 출발 멘트("목적지까지 N분 소요됩니다.")가 재생 중이거나 끝나기 전에는 겹치는 회전 안내를 대기 없이 생략
      if (performance.now() < S.voice.startGuardUntil) return;
      speakManeuver(next, desc, k, d, chosen);
    }
  }

  // P4(자잘한 완만한 커브)는 지금 아무 음성도 재생 중이 아니고 직전 안내에서 여유(MINOR_GAP_MS)가 있을 때만 재생
  function playMinorVoice(fn) {
    const now = performance.now(), v = S.voice;
    if (!S.voiceOn) return false;
    if (voiceBusy()) return false;
    if (now - (v.lastSpokenAt || 0) < MINOR_GAP_MS) return false;
    return fn();
  }

  function speakManeuver(next, desc, k, d, th) {
    const near = th === 100; // v53: "잠시 후" 멘트는 교차로 100m 이내에서만(기존 80m → v37 은 30m)
    const dd = Math.max(10, Math.round(d / 10) * 10) + '미터 앞';
    const lead = near ? '잠시 후, ' : dd + ', ';
    const sh = next && next.shop && next.shop.name ? next.shop : null;
    const mod = (next && next.modifier) || '';
    const isSlight = mod === 'slight left' || mod === 'slight right';
    // P2: 임박한 회전(100m 이내, v53) · P3: 사전 회전 안내(100m 초과) · P4: 자잘한 완만한 커브(조용할 때만)
    const turnPrio = d <= 100 ? 2 : 3;
    // 목적지 도착은 항상 안내
    if (desc.kind === 'arrive') { playClip('arrive', 2); return; }
    // v45: 합류(merge · 카카오 86) — 100m(P2)에서 "100미터 앞, 합류 지점입니다." 1회만
    if (isMergeManeuver(next) || desc.merge) {
      if (th === 100) playClip('merge/m_100', 2);
      return;
    }
    // 계속 직진 · 도로명만 바뀌는 직진 이어가기는 음성 생략 (화면 표시는 유지)
    if (desc.kind === 'straight') return;
    // 상가명이 없는 방향 전환·유턴·큰 분기는 내장 MP3 (우선순위 큐 적용)
    const fbClip = maneuverClip(next, desc);
    // v37: 갈림길·진입로·출구(fork / on ramp / off ramp)는 전용 방향 클립으로 명확히 안내
    // v40: 갈림길 클립은 임박(near)에서 딱 1회만 — 500m/150m 사전 안내에서는 무발화 (30m 단계도 없음 · v53: 100m)
    const forkClip = forkClipOf(next);
    if (forkClip) { if (near) playClip(forkClip, turnPrio); return; }
    if (!sh) {
      let clip = null;
      if (desc.verb === '유턴' || mod === 'uturn') clip = 'uturn';
      else if ((next && next.type) === 'roundabout') clip = 'roundabout';
      else if (mod === 'left') clip = 'left';
      else if (mod === 'right') clip = 'right';
      else if (mod === 'slight left') clip = 'slight_left';
      else if (mod === 'slight right') clip = 'slight_right';
      if (clip) {
        if (isSlight) { playMinorVoice(() => playClip(clip, 4)); return; }
        // v53: "잠시 후 …" 클립은 100m 임박에서만 재생 — 사전 안내(500m·150m)에서는 거리 문구 경로로 넘어간다
        // (ko 음성 없는 테슬라는 사전 단계에서 조용하고, 100m 에서 "잠시 후 좌/우회전입니다." 클립을 재생)
        if (near) { playClip(clip, turnPrio); return; }
      }
    }
    // 상가명이 들어간 동적 문장 · 갈림길·합류·진입로: speechSynthesis 보조 → ko 음성 없음/실패 시 fbClip MP3 로 자동 폴백
    let phrase;
    if (sh) {
      const spot = shopSpot(sh);
      if (k === 0) {
        phrase = lead + spot + '에서 ' + desc.verb + '입니다.';
      } else {
        const withSide = !!(desc.side && desc.verb !== '유턴' && desc.verb.indexOf(desc.side) < 0);
        const block = (withSide ? desc.side + ' ' : '') + (k + 1) + '번째 블록';
        phrase = lead + block + ', ' + spot + '에서 ' + desc.verb + '입니다.';
      }
    } else {
      phrase = lead + blockManeuverText(desc, k).voice + '입니다.';
    }
    if (isSlight) playMinorVoice(() => speak(phrase, { prio: 4, fallbackClip: fbClip }));
    // v53: 사전 안내에서 "잠시 후 …" 클립으로 폴백되지 않게 fallbackClip 은 100m 임박(near)에서만
    else speak(phrase, { prio: turnPrio, fallbackClip: near ? fbClip : null });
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
    } else {
      edge.classList.remove('on');
      lab.classList.add('hidden');
    }
  }

  function setSpeedLimitBadge(lim) {
    const el = $('camWarnLim');
    if (el && lim) el.textContent = String(lim);
  }

  // 구간단속 남은시간(mm:ss) · 평균속도 추적
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function resetCamSec() {
    S.camSec.key = ''; S.camSec.sumD = 0; S.camSec.sumT = 0;
  }

  function updateCamSecPanel(c, d, lim, isPassing) {
    const tr = S.camSec;
    const key = Math.round(c.rdist) + '_' + lim + '_' + c.type;
    const now = performance.now();
    const prog = S.progress;
    if (tr.key !== key) {
      tr.key = key; tr.prog = prog; tr.t = now; tr.sumD = 0; tr.sumT = 0;
    } else {
      const dt = (now - tr.t) / 1000;
      const dp = prog - tr.prog;
      // 구간 배지가 띄어 있는 동안의 실제 주행 거리/시간을 누적해 평균속도를 낸다 (정지·점프 구간은 건너뜀)
      if (dt > 0 && dt < 2.5 && dp > 0.05 && dp < 200) { tr.sumD += dp; tr.sumT += dt; }
      tr.prog = prog; tr.t = now;
    }
    $('camWarnAvg').textContent = tr.sumT > 0.2 ? String(Math.round((tr.sumD / tr.sumT) * 3.6)) : '--';
    // 남은시간 = 남은 거리 ÷ 제한속도 (mm:ss, 0 미만 방지)
    $('camWarnEta').textContent = isPassing ? '0:00' : fmtClock(d / (lim / 3.6));
  }

  // v56: 왼쪽 단속 배지 아래 방향 라벨(→ 일광초교 · 부산방향 · 상행) + 반대 차선 추정이면 '반대?' 칩 · 배지 흐림
  function updateCamDirBadge(c, lvTag) {
    const warn = $('camWarn'), el = $('camWarnDir');
    if (!warn || !el) return;
    const dir = extractCamDir(c && c.name);
    const opp = !!(c && c.side === 'opp');
    const lv = lvTag || ''; // v57: 고가/하부 층 불일치 의심 꼬리표
    const mk = camMobileKind(c); // v60: 이동식·박스형 꼬리표(박스/이동)
    warn.classList.toggle('opp', opp);
    warn.classList.toggle('lv', !!lv);
    if (!dir && !opp && !lv && !mk) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.innerHTML = (mk ? '<span class="cwd-mob">' + esc(mk) + '</span>' : '') +
      (opp ? '<span class="cwd-opp">반대?</span>' : '') +
      (lv ? '<span class="cwd-lv">' + esc(lv) + '</span>' : '') +
      (dir ? '<span class="cwd-txt">' + esc(dir) + '</span>' : '');
    el.classList.remove('hidden');
  }

  function updateCameraHud(speedKmh) {
    // v47: 단속카메라 유무와 무관하게 어린이보호구역 배지도 함께 갱신
    updateSchoolZoneHud(S.progress);
    const warn = $('camWarn');
    if (!S.navActive || !S.route) {
      warn.classList.add('hidden');
      warn.classList.remove('over', 'section', 'opp', 'lv', 'mob');
      updateCamDirBadge(null);
      resetCamSec();
      setOverspeed(false);
      setSpeedLimitBadge(null);
      if (S.ann) S.ann.camWatched = null;
      return;
    }
    // v40: 추적하던 단속카메라를 진행거리가 지나갔으면 1회성 통과 차임("띵동!")
    checkCamPass();
    const c = findUpcomingCam(S.progress);
    if (!c) {
      warn.classList.add('hidden');
      warn.classList.remove('over', 'section', 'opp', 'lv', 'mob');
      updateCamDirBadge(null);
      resetCamSec();
      setOverspeed(false);
      setSpeedLimitBadge(null);
      return;
    }
    const d = Math.max(0, c.rdist - S.progress);
    const lim = c.lim;
    const isPassing = d <= 20;
    const mobKind = camMobileKind(c); // v60: 이동식·박스형 → 박스/이동
    const limTxt = lim > 0 ? String(lim) : (mobKind || '!');
    $('camWarnLim').textContent = limTxt;
    $('camWarnLim').classList.toggle('three', limTxt.length >= 3 || /[가-힣]/.test(limTxt));
    $('camWarnDist').textContent = isPassing ? '통과!' : fmtDistShort(d);
    // 구간단속(type 2)만 원 안쪽 '구간' 글자 + 오른쪽 다크 박스(평균속도 / 남은시간) 표시
    const isSection = c.type === 2;
    warn.classList.toggle('section', isSection);
    warn.classList.toggle('mob', Number(c.type) === 5); // v60: 이동식·박스형 표지판 = 주황 테두리/거리 알약
    if (isSection) updateCamSecPanel(c, d, lim, isPassing); else resetCamSec();
    warn.classList.remove('hidden');
    const lv = camLevelConflict(c.name, S.progress);
    updateCamDirBadge(c, lv);
    setSpeedLimitBadge(lim > 0 ? lim : null);

    // v57: 속도제한 없는 이동식/박스형 카메라는 과속 기준·표지판 숫자가 없으므로 과속 발광 없이 주의 배지로만 표시

    // v41 최종: 50km/h 이하는 +7% (30→32.1 · 40→42.8 · 50→53.5), 그 초과는 +5km/h (60→65 · 70→75 · 80→85 · 100→105 · 110→115)
    const overLimit = lim <= 50 ? lim * 1.07 : lim + 5;
    const over = (speedKmh != null && !isNaN(speedKmh) && lim > 0 && speedKmh > overLimit && d <= 500);
    setOverspeed(over, lim, speedKmh);
    if (over) warn.classList.add('over'); else warn.classList.remove('over');

    const key = Math.round(c.rdist) + '_' + lim + '_' + c.type;
    // v40: 통과 차임 판별용으로 지금 HUD 가 추적 중인 카메라를 기억
    S.ann.camWatched = { key: key, rdist: c.rdist, lim: lim, type: c.type };
    // v45: 단속 멘트는 250m / 100m 두 번만 (통과 차임·과속 빨간 테두리 기준은 유지)
    const ths = [250, 100];
    let chosen = null;
    for (let i = 0; i < ths.length; i++) {
      if (d <= ths[i] && !S.ann.cam.has(key + ':' + ths[i])) chosen = ths[i];
    }
    const camFire = chosen != null;
    if (camFire) for (let i = 0; i < ths.length; i++) if (ths[i] >= chosen) S.ann.cam.add(key + ':' + ths[i]);
    // P1 동시 발생 시 과속 경고를 먼저 재생 (같은 P1인 단속 예고는 우선순위 규칙상 생략)
    if (over && !S.ann.over.has(key)) {
      S.ann.over.add(key);
      playClip('overspeed', 1);
      beep(4, 1040, 0.09);
    } else if (!over) {
      S.ann.over.delete(key);
    }
    if (camFire) {
      playCamVoice(c.lim, c.type === 2 ? 'section' : 'speed'); // v37: "전방에 N킬로미터 과속/구간 단속입니다."
      beep(2);
    }
  }

  /* ---------------- HUD (하단 상태바) ---------------- */
  function shortDestName(d) {
    if (!d) return '';
    if (Math.abs(d.lat - FAVS.home.lat) < 0.0005 && Math.abs(d.lng - FAVS.home.lng) < 0.0005) return FAVS.home.label;
    for (let i = 0; i < FAV_LIST.length; i++) {
      const f = FAV_LIST[i];
      if (Math.abs(d.lat - f.lat) < 0.0005 && Math.abs(d.lng - f.lng) < 0.0005) return f.name;
    }
    if (Math.abs(d.lat - FAVS.work.lat) < 0.0005 && Math.abs(d.lng - FAVS.work.lng) < 0.0005) return FAVS.work.label;
    return d.name || '목적지';
  }

  // 하단 상태바 현재 속도 표시는 제거됨(테슬라 계기판과 중복) — 호출부 호환용 빈 함수
  function updateHudSpeed() { /* no-op */ }

  function updateBottomBar() {
    if (!$('bottomBar')) return;
    const viaEl = $('barVia');
    if (viaEl) {
      const vn = WP_LIST.length;
      viaEl.classList.toggle('hidden', vn === 0);
      if (vn) viaEl.textContent = '경유 ' + vn + '곳';
    }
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
    applyMapTilt(); // v50: 3D 기울기 상태를 follow/overview 변화에 맞춰 갱신
    // v51: 우측 '진행↑' 토글 버튼 제거 — 현재 위치 복귀·재중심은 왼쪽 사이드바 '내 위치' 버튼(#btnMyLoc) 하나뿐
    // v45: 왼쪽 사이드바 '내 위치' 버튼도 추종 ON 일 때 .on 활성 표시
    const ml = $('btnMyLoc');
    if (ml) {
      ml.classList.toggle('on', !!S.follow);
      ml.title = S.follow ? '내 위치로 재중심 (진행 방향 추종 중)' : '내 위치로 재중심 · 진행 방향 추종으로';
    }
  }

  function recenterNow() {
    S.follow = true;
    S.userZoom = null;
    S.overview = false; // v46: 주행 확대 뷰 복귀 → 지도 카메라 마커 다시 표시
    updateRecenter();
    if (!S.map || S.mapFailed) return;
    followStopAnim();
    updatePosMarker(S.pos.lat, S.pos.lng, S.pos.heading);
    if (S.route && S.navActive) {
      applyFollowView(S.pos.lat, S.pos.lng, drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed));
      rotateMapTo(headingUpTarget(S.pos.heading)); // Heading-Up 각도로 부드럽게 복귀
    } else {
      rotateMapTo(0);
      mapSetViewFocus(S.pos.lat, S.pos.lng, Math.max(S.map.getZoom(), 15));
    }
    drawCorridorMarkers(); renderMapCameras();
  }

  /* ---------------- 위치 반영 (GPS / 시뮬 공용) ---------------- */
  function updatePosMarker(lat, lng, hdg) {
    if (!S.posMarker || S.mapFailed) return;
    try {
      S.posMarker.setPosition(toLatLng(lat, lng));
      const el = S.posMarker.getElement ? S.posMarker.getElement() : null;
      const rot = el && el.querySelector ? el.querySelector('.pos-rot') : null;
      if (rot) rot.style.transform = posRotTransform(hdg);
      else S.posMarker.setIcon(posIcon(hdg));
    } catch (e) { /* noop */ }
  }

  function setPosition(lat, lng, heading, speedKmh, opts) {
    opts = opts || {};
    if (heading != null && !isNaN(heading)) S.pos.heading = heading;
    S.pos.lat = lat; S.pos.lng = lng; S.pos.speed = speedKmh;
    const onRoute = !!(S.route && S.navActive);
    const followDriving = !!(onRoute && S.follow && !opts.noCenter && !S.overview);
    // 추종 주행 중에는 부드러운 보간 애니메이션(followSmoothTo)이 마커를 (50%, 78%)에 고정한 채 지도를 움직인다
    if (!followDriving) updatePosMarker(lat, lng, S.pos.heading);
    updateHudSpeed(speedKmh);

    if (onRoute) {
      const p = projectToLine(lat, lng, S.route.line, S.route.cum, null, S.progress); // v57: 현재 진행거리 앞뒤 창 우선 매칭(램프 층 점프 방지)
      if (p.lateral <= 120 && p.dist >= S.progress - 120) {
        if (p.dist < S.progress - 40) resetTurnAdvance();
        S.progress = Math.min(S.route.totalDist, p.dist);
      }
      // v54: 이탈 판정 30m · 2초 유지 → 자동 재탐색 (8초 쿨다운 · 시뮬·fromReroute 제외)
      // v57: 램프 구간 150m 이내는 50m · 3초로 완화
      const rampZone = inRampZone(S.progress);
      const offLim = rampZone ? RAMP_OFF_M : OFF_ROUTE_M;
      const offHold = rampZone ? RAMP_OFF_MS : OFF_ROUTE_MS;
      const off = p.lateral > offLim && p.dist > 5;
      if (off) {
        if (!S.offRouteSince) S.offRouteSince = performance.now();
        else {
          const tOff = performance.now();
          const cooled = !S.lastRerouteAt || tOff - S.lastRerouteAt > REROUTE_COOLDOWN_MS;
          if (tOff - S.offRouteSince > offHold && !S.rerouting && !S.sim.on && cooled) {
            S.offRouteSince = 0;
            if (!opts.fromReroute) rerouteFromHere(lat, lng);
          }
        }
      } else S.offRouteSince = 0;

      updateTurnCard();
      updateCameraHud(speedKmh);
      updateBottomBar();
      updateRouteProgress();
      if (followDriving) {
        // 클로즈업 주행 뷰: 내 차는 화면 중앙 하단(50%, 78%)에 고정, 지도만 부드럽게 이동
        followSmoothTo(lat, lng, S.pos.heading, followZoomFor(speedKmh));
      }
    } else {
      if (S.follow && S.map && !S.mapFailed) mapSetViewFocus(lat, lng, Math.max(S.map.getZoom(), 15));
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
      const p = computeRoute({ name: FAVS.work.name, lat: FAVS.work.lat, lng: FAVS.work.lng }, { lat: FAVS.home.lat, lng: FAVS.home.lng }, { noStartVoice: true });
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
    S.overview = false;
    updateRecenter();
    $('simBar').classList.remove('hidden');
    updateSimTexts();
    clearInterval(S.sim.timer);
    S.sim.timer = setInterval(simTick, 150);
    // 출발 멘트·보호 가드를 먼저 세우고 첫 위치 반영(첫 회전 안내 검사)
    announceStartVoice(S.route);
    applySimPos();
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
      $('camWarn').classList.remove('opp', 'lv');
      updateCamDirBadge(null);
      $('schoolZoneWarn').classList.add('hidden');
      $('schoolZoneWarn').classList.remove('inside');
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

  /* ---------------- 카카오 Places SDK (서비스 라이브러리) ---------------- */
  const KAKAO_SHOP_CODES = ['CS2', 'CE7', 'FD6', 'PM9', 'BK9', 'HP8', 'MT1']; // 편의점·카페·음식점·약국·은행·병원·대형마트

  function initKakao() {
    if (!S.kakaoReadyP) S.kakaoReadyP = new Promise((res) => { S.kakaoReadyResolve = res; });
    const done = (ok) => { if (S.kakaoReadyResolve) { const r = S.kakaoReadyResolve; S.kakaoReadyResolve = null; r(ok); } };
    const boot = (tryNo) => {
      if (S.kakaoPlaces || S.kakaoLoading) return;
      const k = window.kakao;
      if (!k || !k.maps || typeof k.maps.load !== 'function') {
        if (tryNo < 4) { setTimeout(() => boot(tryNo + 1), 700); return; }
        S.kakaoErr = 'kakao SDK 미로드' + (window.__navKakaoError ? ' (' + window.__navKakaoError + ')' : '');
        done(false);
        return;
      }
      S.kakaoLoading = true;
      try {
        k.maps.load(() => {
          try {
            if (k.maps.services && k.maps.services.Places) {
              S.kakaoPlaces = new k.maps.services.Places();
              S.kakaoReady = true;
            } else {
              S.kakaoErr = 'kakao.maps.services 없음';
            }
          } catch (e) { S.kakaoErr = String((e && e.message) || e); }
          S.kakaoLoading = false;
          done(!!S.kakaoPlaces);
        });
      } catch (e) {
        S.kakaoErr = String((e && e.message) || e);
        S.kakaoLoading = false;
        done(false);
      }
    };
    boot(0);
  }

  function waitKakaoReady(ms) {
    if (S.kakaoPlaces) return Promise.resolve(true);
    if (!S.kakaoReadyP) return Promise.resolve(false);
    return Promise.race([
      S.kakaoReadyP,
      new Promise((res) => setTimeout(() => res(false), ms || 1500))
    ]);
  }

  function kakaoStatusKind(st) {
    const svc = window.kakao && window.kakao.maps && window.kakao.maps.services;
    const S_ = (svc && svc.Status) || {};
    if (st === (S_.OK || 'OK')) return 'ok';
    if (st === (S_.ZERO_RESULT || 'ZERO_RESULT')) return 'zero';
    return 'error';
  }

  // 카카오 Places 호출 공통 래퍼: 콜백 인자 순서/타임아웃 방어 → Status.OK면 배열, 0건이면 [] 반환
  function kakaoPlacesCall(kind, arg, opts) {
    return new Promise((resolve, reject) => {
      if (!S.kakaoPlaces || !window.kakao || !window.kakao.maps) { reject(new Error('kakao_not_ready')); return; }
      let done = false;
      const timer = setTimeout(() => { if (done) return; done = true; reject(new Error('kakao_timeout')); }, 3500);
      const cb = (a, b) => {
        if (done) return;
        done = true; clearTimeout(timer);
        let data = a, st = b;
        if (!Array.isArray(a) && Array.isArray(b)) { data = b; st = a; } // (status, data) 순서 방어
        const k = kakaoStatusKind(st);
        if (k === 'ok') resolve(Array.isArray(data) ? data : []);
        else if (k === 'zero') resolve([]);
        else reject(new Error('kakao_status_' + st));
      };
      try {
        if (kind === 'keyword') S.kakaoPlaces.keywordSearch(arg, cb, opts);
        else S.kakaoPlaces.categorySearch(arg, cb, opts);
      } catch (e) {
        if (!done) { done = true; clearTimeout(timer); reject(e); }
      }
    });
  }

  function kakaoKeywordSearch(q) {
    const svc = window.kakao.maps.services;
    const opts = { size: 12, sort: (svc.SortBy && svc.SortBy.ACCURACY) || 'accuracy' };
    try { opts.location = new window.kakao.maps.LatLng(S.pos.lat, S.pos.lng); } catch (e) { /* noop */ }
    return kakaoPlacesCall('keyword', q, opts);
  }

  function kakaoCategorySearch(code, lat, lng, size) {
    const svc = window.kakao.maps.services;
    const opts = {
      location: new window.kakao.maps.LatLng(lat, lng),
      radius: 45,
      size: size || 1,
      sort: (svc.SortBy && svc.SortBy.DISTANCE) || 'distance'
    };
    return kakaoPlacesCall('category', code, opts);
  }

  function pickShopFromKakao(list, lat, lng, fallbackCode) {
    let best = null;
    for (let i = 0; i < (list || []).length; i++) {
      const it = list[i] || {};
      const nm = String(it.place_name || '').trim();
      let dist = parseFloat(it.distance);
      if (!isFinite(dist)) {
        const pLat = parseFloat(it.y), pLng = parseFloat(it.x);
        if (!isFinite(pLat) || !isFinite(pLng)) continue;
        dist = hav(lat, lng, pLat, pLng);
      }
      const cand = scoreShopCandidate(nm, dist, 'kakao=' + (it.category_group_code || fallbackCode || ''), true, 48);
      if (cand && (!best || cand.score < best.score)) best = cand;
    }
    return best ? { name: best.name, dist: best.dist, kind: best.kind } : null;
  }

  // 반경 45m 안 주요 1층 상가 중 가장 가까운 1곳. 콤마 다중 코드가 거부되면 코드별(size 1) 순차 조회로 폴백
  async function kakaoShop(lat, lng) {
    let multiFailed = false;
    try {
      const list = await kakaoCategorySearch(KAKAO_SHOP_CODES.join(','), lat, lng, 8);
      const hit = pickShopFromKakao(list, lat, lng, 'multi');
      if (hit) return hit;
      if (Array.isArray(list)) return null; // 정상 응답(0건·필터 제외) → 추가 쿼터 사용 안 함
    } catch (e) { multiFailed = true; }
    if (!multiFailed) return null;
    let best = null;
    for (let i = 0; i < KAKAO_SHOP_CODES.length; i++) {
      try {
        const arr = await kakaoCategorySearch(KAKAO_SHOP_CODES[i], lat, lng, 1);
        const hit = pickShopFromKakao(arr, lat, lng, KAKAO_SHOP_CODES[i]);
        if (hit && (!best || hit.dist < best.dist)) best = hit;
      } catch (e2) { /* 다음 코드 계속 */ }
    }
    return best;
  }

  /* ---------------- 검색 ---------------- */
  async function searchPlaces(q) {
    const results = [], seen = new Set();
    const add = (name, sub, lat, lng, dist) => {
      if (!name || isNaN(lat) || isNaN(lng)) return;
      const k = lat.toFixed(5) + ',' + lng.toFixed(5);
      if (seen.has(k)) return;
      seen.add(k);
      results.push({ name: name, sub: sub || '', lat: lat, lng: lng, dist: isFinite(dist) ? dist : null });
    };
    // 1순위: 카카오 Places 키워드 검색 (내 위치 기준 정확도순 → 가까운 지점·정확한 상호 상단)
    if (!S.kakaoPlaces) { try { await waitKakaoReady(1500); } catch (e) { /* noop */ } }
    if (S.kakaoPlaces) {
      try {
        const arr = await kakaoKeywordSearch(q);
        for (let i = 0; i < arr.length; i++) {
          const p = arr[i] || {};
          const lat = parseFloat(p.y), lng = parseFloat(p.x);
          const dist = parseFloat(p.distance);
          const addr = String(p.road_address_name || p.address_name || '').trim();
          const sub = [addr, isFinite(dist) ? fmtDist(dist) : ''].filter(Boolean).join(' · ');
          add(String(p.place_name || '').trim(), sub, lat, lng, dist);
        }
      } catch (e) { /* 카카오 실패/0건 → 기존 Photon/Nominatim 폴백 */ }
    }
    // 폴백: 카카오 결과가 0건이거나 실패/미로드일 때만
    if (!results.length) {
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
  // v50: 탭 바 없이 설정 화면 하나 — 데이터 출처·한계는 헤더 ⓘ 버튼으로 토글 (검색 패널은 사이드바 검색 버튼에서만)
  const PANEL_TITLES = { search: '목적지 검색', settings: '설정', info: '데이터 출처 · 한계' };
  let drawerPanel = 'settings';

  function openDrawer(panel) {
    closeFavPanel();
    closeParkPanel();
    closeChargePanel();
    closeWpPanel();
    $('drawer').classList.remove('hidden');
    $('drawerMask').classList.remove('hidden');
    showPanel(panel || 'settings');
  }
  function closeDrawer() {
    $('drawer').classList.add('hidden');
    $('drawerMask').classList.add('hidden');
  }
  function showPanel(name) {
    if (!name || !$('panel-' + name)) name = 'settings';
    drawerPanel = name;
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('hidden', p.id !== 'panel-' + name));
    $('drawerTitle').textContent = PANEL_TITLES[name] || '설정';
    const infoBtn = $('drawerInfo');
    if (infoBtn) { infoBtn.classList.toggle('on', name === 'info'); infoBtn.setAttribute('aria-pressed', name === 'info' ? 'true' : 'false'); }
    if (name === 'settings') { updateSimTexts(); tlRenderKeyUI(); }
    if (name === 'info') renderInfo();
    if (name === 'search') setTimeout(() => { try { $('searchInput').focus(); } catch (e) { } }, 80);
  }
  function toggleInfoPanel() { showPanel(drawerPanel === 'info' ? 'settings' : 'info'); }

  /* ---------------- 🧭 v50: 주행 뷰 2D / 3D ---------------- */
  function updateViewButtons() {
    const a = $('setView2d'), b = $('setView3d');
    if (a) { a.classList.toggle('on', !S.view3d); a.setAttribute('aria-pressed', S.view3d ? 'false' : 'true'); }
    if (b) { b.classList.toggle('on', !!S.view3d); b.setAttribute('aria-pressed', S.view3d ? 'true' : 'false'); }
  }
  function setView3d(on, opts) {
    on = !!on;
    S.view3d = on;
    try { localStorage.setItem(VIEW3D_KEY, on ? '1' : '0'); } catch (e) { /* noop */ }
    updateViewButtons();
    applyMapTilt();
    if (!opts || !opts.silent) {
      if (on && !(S.route && S.navActive && S.follow)) toast('3D 주행 뷰 — 길안내 주행 중에 비스듬히 보입니다', 1900);
      else toast(on ? '주행 뷰 3D' : '주행 뷰 2D', 1200);
    }
  }

  /* ---------------- 안내 종료 · 사이드바 접기 ---------------- */
  function stopNav() {
    if (!S.route && !S.navActive) { toast('진행 중인 안내가 없습니다'); return; }
    if (S.sim.on) stopSim(false);
    followStopAnim();
    rotStop();
    S.navActive = false;
    S.overview = false;
    S.destination = null;
    S.route = null;
    S.progress = 0;
    clearTimeout(S.rerouteRetry); S.rerouteRetry = null; // v54: 안내 종료 → 예약된 재시도 취소
    S.offRouteSince = 0;
    resetTurnAdvance(); // v57
    // v52: 안내 종료 시 경유지 자동 초기화 (메모리 전용 · localStorage 저장 안 함)
    clearTimeout(S.wpRecomputeTimer);
    WP_LIST = [];
    resetWpAddForm();
    renderWaypoints();
    drawWaypointMarkers();
    closeWpPanel();
    S.progDrawn = -1;
    S.roadGeo = null;
    S.shopToken++;
    S.ann = { man: new Set(), cam: new Set(), over: new Set(), camPass: new Set(), camWatched: null, arrived: false };
    clearRouteArrows();
    clearSchoolZoneLines();
    hideLaneBar();
    laneBarKey = '';
    if (S.routeCase) { try { S.routeCase.setMap(null); } catch (e) { /* noop */ } S.routeCase = null; }
    if (S.routeLine) { try { S.routeLine.setMap(null); } catch (e) { /* noop */ } S.routeLine = null; }
    if (S.routePassedCase) { try { S.routePassedCase.setMap(null); } catch (e) { /* noop */ } S.routePassedCase = null; }
    if (S.routePassed) { try { S.routePassed.setMap(null); } catch (e) { /* noop */ } S.routePassed = null; }
    S.routeLL = null;
    if (S.destMarker) { try { S.destMarker.setMap(null); } catch (e) { /* noop */ } S.destMarker = null; }
    if (S.infoWin) { try { S.infoWin.close(); } catch (e) { /* noop */ } }
    $('camWarn').classList.add('hidden');
    $('camWarn').classList.remove('over', 'section', 'opp', 'lv', 'mob');
    updateCamDirBadge(null);
    $('schoolZoneWarn').classList.add('hidden');
    $('schoolZoneWarn').classList.remove('inside');
    resetCamSec();
    $('turnCard').classList.add('hidden');
    $('roadPill').classList.add('hidden');
    setOverspeed(false);
    setSpeedLimitBadge(null);
    drawCorridorMarkers();
    renderMapCameras();
    updateBottomBar();
    updateRecenter();
    rotateMapTo(0); // 안내 종료 → 정북(0°)
    toast('안내를 종료했습니다');
    stopVoice();
  }

  function setSidebarCollapsed(on) {
    if (on) { closeFavPanel(); closeParkPanel(); closeChargePanel(); closeWpPanel(); }
    S.sbCollapsed = !!on;
    document.body.classList.toggle('sb-collapsed', S.sbCollapsed);
    const ex = $('btnExpand');
    if (ex) ex.classList.toggle('hidden', !S.sbCollapsed);
  }

  function syncVoiceUI() {
    const lbl = $('voiceLbl');
    if (lbl) lbl.textContent = S.voiceOn ? '소리 켬' : '소리 끔';
    const vb = $('btnVoice');
    if (vb) vb.classList.toggle('muted', !S.voiceOn);
    const t = $('setVoice');
    if (t) { t.textContent = S.voiceOn ? 'ON' : 'OFF'; t.classList.toggle('on', S.voiceOn); }
  }
  function toggleVoice() {
    S.voiceOn = !S.voiceOn;
    saveVoiceOn(S.voiceOn); // v57: 직접 켜면 그 값 저장 유지 (최초 기본은 음소거)
    syncVoiceUI();
    if (!S.voiceOn) stopVoice();
  }

  // v37: 안내 음량(%) 설정 — 슬라이더 · localStorage(nav_voice_vol_v1) · Audio 엘리먼트/WebAudio GainNode 실시간 반영
  function setVoiceVol(v) {
    let n = Number(v);
    if (!isFinite(n)) n = 100;
    n = Math.round(clamp(n, 0, 100));
    S.voiceVol = n;
    try { localStorage.setItem(VOICE_VOL_KEY, String(n)); } catch (e) { /* noop */ }
    if (S.masterGain) { try { S.masterGain.gain.value = n / 100; } catch (e) { /* noop */ } }
    if (S.audioEl) { try { S.audioEl.volume = n / 100; } catch (e) { /* noop */ } }
    const r = $('setVoiceVol');
    if (r && String(r.value) !== String(n)) r.value = String(n);
    const lab = $('setVoiceVolVal');
    if (lab) lab.textContent = n + '%';
    return n;
  }

  // 🔊 음성 테스트 버튼 — right.mp3를 바로 재생하고 성공/실패 사유를 버튼 아래 한 줄로 표시 (v37: 설정 안내 음량 적용)
  function voiceTest() {
    const msg = $('testVoiceMsg');
    const show = (t, cls) => {
      if (!msg) return;
      msg.textContent = t;
      msg.className = 'voice-test-msg' + (cls ? ' ' + cls : '');
    };
    unlockAudio();
    S.lastAudioErr = '';
    if (!S.voiceOn) show('음성 안내가 꺼져 있어 강제로 테스트합니다', '');
    else show('재생 중… (right.mp3)', '');
    const started = playClip('right', {
      force: true, prio: 2,
      onStart: () => { show('재생 중… (right.mp3)', 'ok'); },
      onEnd: () => { show('재생 완료! (right.mp3)', 'ok'); },
      onError: (err) => {
        const nm = (err && err.name) || 'Error';
        const m = (err && err.message) || '';
        if (nm === 'NotAllowedError') show('자동재생 차단됨: 화면 한 번 터치 필요', 'err');
        else show('재생 실패: ' + nm + (m ? ' — ' + m : ''), 'err');
      }
    });
    if (!started) show('재생 실패: 오디오를 시작하지 못했습니다 (' + (S.lastAudioErr || '알 수 없음') + ')', 'err');
  }

  function setTrafficUI() {
    // v45: 사이드바 교통 버튼 제거 — 설정 드로어의 실시간 교통 표시(ON/OFF)만 사용
    const t = $('setTraffic');
    if (t) { t.textContent = S.trafficOn ? 'ON' : 'OFF'; t.classList.toggle('on', S.trafficOn); }
  }

  function setTraffic(on, opts) {
    S.trafficOn = !!on;
    if (S.trafficLayer && S.map && !S.mapFailed) {
      try { S.trafficLayer.setMap(S.trafficOn ? S.map : null); } catch (e) { /* noop */ }
    }
    setTrafficUI();
    if (!opts || !opts.silent) toast(S.trafficOn ? '실시간 교통 표시 켬' : '실시간 교통 표시 끔', 1500);
  }

  function toggleTraffic() {
    if (!S.trafficLayer) { toast('교통 레이어를 사용할 수 없습니다'); return; }
    setTraffic(!S.trafficOn);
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
    const kmStateLine = '현재 길찾기: ' + ((S.km && S.km.key) ? '카카오모빌리티 (실시간 교통)' : 'OSRM (무료 · 교통 미반영)');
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
      '<div class="card" id="infoKmCard">' +
      '<div class="card-title">🧭 길찾기 엔진</div>' +
      '<p id="infoKmEngine">' + esc(kmStateLine) + '</p>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">📸 탑재된 무인단속 카메라</div>' +
      '<p>총 <b>' + Number(idx.total).toLocaleString('ko-KR') + '곳</b> (30m 이내 중복 병합 후) · 생성일 ' + esc(idx.generatedAt || '') + '</p>' +
      '<p>속도 경고 대상(제한속도 값 보유): <b>' + Number(idx.warningCapable || 0).toLocaleString('ko-KR') + '곳</b><br>제한속도 미입력(0): ' + Number(idx.limitZero || 0).toLocaleString('ko-KR') + '곳</p>' +
      '<div class="legend-row"><span class="legend-swatch t0">50</span><span>속도 단속 (단속구분 1)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t1">50</span><span>신호·과속 단속 (단속구분 2)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t2">80</span><span>구간단속 (단속구분 99 + 구간정보)</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t4">50</span><span>OpenStreetMap 보충</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t3"></span><span>기타(주정차·전용차로 등) — 속도 경고 없음</span></div>' +
      '<div class="legend-row"><span class="legend-swatch t5">박스</span><span>이동식·박스형(부스) — v60 · 6개 지방경찰청 공개 (주황 원 · 숫자 옆 박스/이동 꼬리표)</span></div>' +
      '<table><tr><th>유형</th><th>개수</th></tr>' + typeRows + '</table>' +
      '<p style="font-size:12px;color:#9fb0c8">제한속도 분포: ' + esc(limRows) + '</p>' +
      '</div>' +
      (S.szIndex ? '<div class="card">' +
      '<div class="card-title">🚸 탑재된 어린이보호구역</div>' +
      '<p>전국 <b>' + Number(S.szIndex.total || 0).toLocaleString('ko-KR') + '곳</b> · 원본 ' + Number(S.szIndex.rows || 0).toLocaleString('ko-KR') + '행 · 기준일 ' + esc(S.szIndex.dataDate || '') + '</p>' +
      '<p>초등학교 · 유치원 · 어린이집 · 특수학교 등 시설 중심 좌표 기준 (0.2° 격자 ' + Object.keys(S.szIndex.tiles || {}).length + '개 타일)</p>' +
      '</div>' : '') +
      '<div class="card">' +
      '<div class="card-title">📚 데이터 출처</div>' +
      '<p><b>이동식·박스형</b>: 각 지방경찰청 공개 지점 (부산·경남·강원·충북·경기남부·제주)' + (S.mobileIndex ? ' — 탑재 ' + Number(S.mobileIndex.total || 0).toLocaleString('ko-KR') + '곳 (원본 ' + Number(S.mobileIndex.rawTotal || 0).toLocaleString('ko-KR') + '곳 · 고정식 중복 제외 ' + Number(((S.mobileIndex.excluded || {}).fixedSameLimitWithin25m || 0) + ((S.mobileIndex.excluded || {}).invalidCoords || 0)).toLocaleString('ko-KR') + '곳)' : ' — 불러오는 중…') + '</p>' + srcHtml +
      '<p><b>병합 규칙</b>: ' + esc(idx.dedupe || '') + '</p>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">🗺️ 지도 · 안내 데이터</div>' +
      '<ul>' +
      '<li>지도·실시간 교통: <b>네이버 지도 JS API v3</b> (NCP Maps Web Dynamic Map, 교통 레이어)</li>' +
      '<li>코너 1층 상가명: <b>OpenStreetMap</b> (Overpass API · Photon 역지오코딩) — 무료·키 없음</li>' +
      '<li>경로: <b>카카오모빌리티 자동차 길찾기</b>(실시간 교통 반영 · 설정에 REST API 키를 저장한 기기에서만) → 키가 없거나 실패하면 <b>OSRM</b>(router.project-osrm.org, 대체 routing.openstreetmap.de)으로 자동 폴백</li>' +
      '<li>목적지 검색: Photon · Nominatim (OpenStreetMap)</li>' +
      '</ul>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">⚠ 한계 · 주의</div>' +
      '<ul>' +
      '<li>실시간 교통상황은 네이버 지도 교통 레이어로 표시됩니다. 실시간 신호등(가로형 배지·남은 초)은 인증키를 저장한 기기에서만 켜지며, 현재 실시간 값이 있는 <b>울산광역시 교차로 398곳</b>에서만 전방 400m 접근 시 표시됩니다(서울·제주는 지금 값 없음).</li>' +
      '<li>실시간 신호등은 행정안전부 한국지역정보개발원 「교통안전 신호등 실시간 정보」(공공데이터포털 15157604) 값으로, 참고용이며 실제 점등과 다를 수 있습니다. 방향(북/동/…)은 차량 진행 방위 기준으로 고른 추정값입니다.</li>' +
      '<li>코너 1층 상가명은 OpenStreetMap에 등록된 이름으로, 실제와 다르거나 누락될 수 있습니다(없으면 도로명으로 표시).</li>' +
      '<li>실시간 이동식(암행) 단속 위치는 포함되지 않습니다. 공개된 이동식·박스형 단속 지점(v60)은 주황색 배지로 표시합니다.</li>' +
      '<li>데이터 기준일 이후 새로 설치된 카메라는 반영되지 않을 수 있습니다.</li>' +
      '<li>원천의 「단속구분」 코드 정의는 공개되어 있지 않아, 유형 분류는 데이터 패턴(제한속도·구간정보 유무)을 기준으로 한 자체 해석입니다. 실제 단속 내용은 현장 표지판과 관리기관이 기준입니다.</li>' +
      '<li>위치·제한속도는 공개자료 기준이므로 현장과 다를 수 있습니다. 참고용으로만 사용하세요.</li>' +
      '<li>구간단속은 시점·종점 위치만 제공되어, 배지의 평균속도·남은시간은 다가오는 단속 지점까지의 주행 기록과 남은 거리÷제한속도로 계산한 참고값입니다.</li>' +
      '<li>어린이보호구역은 공공데이터 시설 중심 좌표 + 법령 기본 반경 300m 내 가장 가까운 교차로 블록 기준 추정치로, 실제 법적 경계와 다를 수 있습니다.</li>' +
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

  /* ---------------- 📱 폰 → 차 원격 목적지 수신 (ntfy.sh · 가입/키 없음) ---------------- */
  const NTFY_BASE = 'https://ntfy.sh';
  const REMOTE_CH_DEFAULT = 'zero-nav-7k9m2p-x4v8q2n6';
  const REMOTE_CH_KEY = 'nav_remote_channel_v1';
  const REMOTE_ON_KEY = 'nav_remote_on_v1';
  const REMOTE_CH_RE = /^[A-Za-z0-9_-]{3,64}$/;

  function remoteLoadCh() {
    let ch = '';
    try { ch = String(localStorage.getItem(REMOTE_CH_KEY) || '').trim(); } catch (e) { ch = ''; }
    if (!REMOTE_CH_RE.test(ch) || /^(latest|all)$/i.test(ch)) ch = REMOTE_CH_DEFAULT;
    try { localStorage.setItem(REMOTE_CH_KEY, ch); } catch (e) { /* noop */ }
    return ch;
  }
  function remoteLoadOn() {
    try { const v = localStorage.getItem(REMOTE_ON_KEY); return v == null ? true : v === '1'; }
    catch (e) { return true; }
  }
  function remoteAddr(ch) { return NTFY_BASE + '/' + String(ch || S.remoteCh || REMOTE_CH_DEFAULT); }
  function remoteIsConnected() { const r = S.remote; return !!(S.remoteOn && (r.sseOpen || r.pollOk)); }

  function remoteSetUI() {
    const t = $('setRemote');
    if (t) { t.textContent = S.remoteOn ? 'ON' : 'OFF'; t.classList.toggle('on', S.remoteOn); }
    const addr = $('remoteAddr');
    if (addr) addr.textContent = remoteAddr();
    const st = $('remoteState');
    if (st) {
      st.classList.toggle('on', remoteIsConnected());
      st.classList.toggle('off', !S.remoteOn);
    }
    const txt = $('remoteStateTxt');
    if (txt) txt.textContent = !S.remoteOn ? '수신 꺼짐' : (remoteIsConnected() ? '연결됨' : '연결 중…');
  }

  function remoteStop() {
    const r = S.remote;
    r.seq++;
    if (r.es) { try { r.es.close(); } catch (e) { /* noop */ } r.es = null; }
    clearTimeout(r.pollTimer); r.pollTimer = null;
    clearTimeout(r.openTimer); r.openTimer = null;
    r.sseOpen = false; r.pollOk = false; r.pollBusy = false;
    remoteSetUI();
  }

  function remoteStart() {
    remoteStop();
    if (!S.remoteOn) { remoteSetUI(); return; }
    const r = S.remote;
    r.startedAt = Math.floor(Date.now() / 1000);
    r.lastTime = 0;
    r.seen = {};
    remoteSetUI();
    remoteConnect();
    // SSE와 별개로 백업 폴링: SSE가 막히면 openTimer가 2.5초 뒤 즉시 폴링으로 전환
    remotePollSoon(15000);
  }

  function remoteConnect() {
    const r = S.remote;
    const seq = ++r.seq;
    if (r.es) { try { r.es.close(); } catch (e) { /* noop */ } r.es = null; }
    r.sseOpen = false;
    if (typeof EventSource === 'undefined') { remotePollSoon(300); return; }
    const since = r.lastTime ? Math.max(r.startedAt, r.lastTime) : r.startedAt;
    let es;
    try { es = new EventSource(NTFY_BASE + '/' + encodeURIComponent(S.remoteCh) + '/sse?since=' + since); }
    catch (e) { remotePollSoon(300); return; }
    r.es = es;
    es.onopen = () => {
      if (seq !== r.seq || !S.remoteOn) return;
      r.sseOpen = true;
      remoteSetUI();
    };
    es.onmessage = (ev) => {
      if (seq !== r.seq || !S.remoteOn) return;
      r.sseOpen = true;
      let m = null;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      handleRemoteEnvelope(m);
      remoteSetUI();
    };
    es.onerror = () => {
      if (seq !== r.seq || !S.remoteOn) return;
      r.sseOpen = false;
      remoteSetUI();
      remotePollSoon(250);
    };
    clearTimeout(r.openTimer);
    r.openTimer = setTimeout(() => {
      if (seq !== r.seq || !S.remoteOn) return;
      if (!r.sseOpen) remotePollSoon(0);
    }, 2500);
  }

  function remotePollSoon(ms) {
    const r = S.remote;
    clearTimeout(r.pollTimer);
    r.pollTimer = null;
    if (!S.remoteOn) return;
    r.pollTimer = setTimeout(remotePollOnce, Math.max(0, ms || 0));
  }

  async function remotePollOnce() {
    const r = S.remote;
    if (!S.remoteOn) return;
    if (r.pollBusy) { remotePollSoon(1000); return; }
    r.pollBusy = true;
    const seq = r.seq;
    const since = r.lastTime ? Math.max(r.startedAt, r.lastTime) : r.startedAt;
    try {
      const res = await fetch(NTFY_BASE + '/' + encodeURIComponent(S.remoteCh) + '/json?poll=1&since=' + since, { cache: 'no-store' });
      if (res.ok) {
        r.pollOk = true;
        const txt = await res.text();
        if (seq === r.seq && S.remoteOn) {
          txt.split('\n').forEach((line) => {
            line = line.trim();
            if (!line) return;
            try { handleRemoteEnvelope(JSON.parse(line)); } catch (e) { /* noop */ }
          });
        }
      } else {
        r.pollOk = false;
      }
    } catch (e) { r.pollOk = false; }
    r.pollBusy = false;
    if (S.remoteOn && seq === r.seq) {
      remoteSetUI();
      remotePollSoon(r.sseOpen ? 20000 : 3500);
    }
  }

  function handleRemoteEnvelope(m) {
    if (!m || typeof m !== 'object') return;
    const r = S.remote;
    if (String(m.event || 'message') !== 'message') return;
    const id = String(m.id || '');
    if (id && r.seen[id]) return;
    const body = String(m.message == null ? '' : m.message);
    if (!body.trim()) return;
    const now = Math.floor(Date.now() / 1000);
    const t = Number(m.time) || now;
    if (t < r.startedAt - 5) return; // 수신 시작 전의 옛 메시지는 무시
    if (id) {
      r.seen[id] = t;
      const keys = Object.keys(r.seen);
      if (keys.length > 80) keys.sort((a, b) => r.seen[a] - r.seen[b]).slice(0, keys.length - 60).forEach((k) => { delete r.seen[k]; });
    }
    if (t > (r.lastTime || 0)) r.lastTime = t;
    if (id && parseRemoteKmCmd(body)) { try { localStorage.setItem(KM_CMD_SEEN, id); } catch (e) { /* noop */ } }
    receiveRemoteText(body, m.title || '');
  }

  // v55: 페이지를 열기 전에 보내 둔 set_kmkey 메시지도 1회만 반영 (목적지 메시지는 무시)
  const KM_CMD_SEEN = 'nav_km_cmd_seen_v1';
  async function remoteCatchupKmKey() {
    if (!S.remoteOn) return;
    try {
      const since = Math.floor(Date.now() / 1000) - 6 * 3600;
      const res = await fetch(NTFY_BASE + '/' + encodeURIComponent(S.remoteCh) + '/json?poll=1&since=' + since, { cache: 'no-store' });
      if (!res.ok) return;
      const txt = await res.text();
      let best = null;
      txt.split('\n').forEach((line) => {
        line = line.trim();
        if (!line) return;
        let m = null;
        try { m = JSON.parse(line); } catch (e) { return; }
        if (!m || String(m.event || 'message') !== 'message') return;
        const k = parseRemoteKmCmd(m.message);
        if (!k) return;
        const t = Number(m.time) || 0;
        if (!best || t >= best.t) best = { t: t, id: String(m.id || ''), key: k };
      });
      if (!best) return;
      let seenId = '';
      try { seenId = localStorage.getItem(KM_CMD_SEEN) || ''; } catch (e) { /* noop */ }
      if (best.id && seenId === best.id) return;
      kmSetKey(best.key);
      try { if (best.id) localStorage.setItem(KM_CMD_SEEN, best.id); } catch (e) { /* noop */ }
      toast('카카오 실시간 길찾기 키 저장 완료!', 4000);
    } catch (e) { /* noop */ }
  }

  // v55: {"cmd":"set_kmkey","key":"..."} 또는 SET_KMKEY:<key> → 카카오모빌리티 키 자동 저장
  function parseRemoteKmCmd(raw) {
    const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
    if (!text) return '';
    if (text.charAt(0) === '{') {
      try {
        const o = JSON.parse(text);
        if (o && typeof o === 'object' && String(o.cmd || '').trim().toLowerCase() === 'set_kmkey' && o.key != null) {
          return String(o.key).replace(/\s+/g, '');
        }
      } catch (e) { /* JSON 아님 → 아래 SET_KMKEY 형식 확인 */ }
    }
    const m = text.match(/^SET_KMKEY\s*:\s*(.+)$/i);
    return m ? m[1].replace(/\s+/g, '') : '';
  }

  async function receiveRemoteText(raw, title) {
    const rk = parseRemoteKmCmd(raw);
    if (rk) {
      // 목적지 검색으로 넘기지 않고 키만 저장 (키 값은 로그·토스트에 표시하지 않음)
      kmSetKey(rk);
      toast('카카오 실시간 길찾기 키 저장 완료!', 4000);
      return;
    }
    const parsed = parseRemoteText(raw, title);
    if (!parsed) { toast('📱 폰에서 받은 내용을 해석하지 못했습니다', 4000); return; }
    unlockAudio();
    hideStartCard();
    closeDrawer();
    if (S.sim.on) stopSim(false);
    if (isFinite(parsed.lat) && isFinite(parsed.lng)) {
      const nm = parsed.name || '목적지';
      toast('📱 폰에서 전송됨: ' + nm, 12000);
      const rt = await computeRoute({ name: nm, lat: parsed.lat, lng: parsed.lng }, null, { followNow: true });
      if (rt) toast('📱 폰에서 전송됨: ' + nm, 12000);
      return;
    }
    const q = parsed.query;
    if (!q) { toast('📱 폰에서 받은 내용을 해석하지 못했습니다', 4000); return; }
    setStatus('📱 폰에서 "' + q + '" 검색 중…');
    let list = [];
    try { list = await searchPlaces(q); } catch (e) { list = []; }
    if (!list.length) { toast('📱 폰에서 전송됨: "' + q + '" — 검색 결과가 없습니다', 4500); return; }
    const place = list[0];
    toast('📱 폰에서 전송됨: ' + place.name, 12000);
    const rt = await computeRoute({ name: place.name, lat: place.lat, lng: place.lng, sub: place.sub }, null, { followNow: true });
    if (rt) toast('📱 폰에서 전송됨: ' + place.name, 12000);
  }

  async function remoteSendTest() {
    if (!S.remoteOn) { toast('📱 폰에서 목적지 받기가 OFF입니다', 2500); return; }
    const msg = '부산역';
    let sent = false;
    try {
      const res = await fetch(remoteAddr(), { method: 'POST', body: msg, cache: 'no-store' });
      sent = !!res.ok;
    } catch (e) { sent = false; }
    if (sent) {
      toast('테스트 전송 완료 — 곧 안내가 시작됩니다', 2200);
      return;
    }
    // ntfy.sh는 2026-12-16부터 다른 웹사이트(브라우저)에서의 발행을 403으로 막는다(구독은 허용).
    // 아이폰 단축어 같은 네이티브 앱 발행은 그대로 되므로, 브라우저에서만 막힌 경우
    // 수신 → 검색 → 경로 안내 파이프라인을 로컬로 실행해 원클릭으로 검증한다.
    toast('브라우저 발행 차단 → 수신 동작 테스트', 1800);
    receiveRemoteText(msg, '');
  }

  function remoteSaveChannel() {
    const inp = $('remoteChInput');
    let ch = String((inp && inp.value) || '').trim();
    const mu = ch.match(/^https?:\/\/ntfy\.sh\/([A-Za-z0-9_-]+)\/?$/i);
    if (mu) ch = mu[1];
    if (!REMOTE_CH_RE.test(ch) || /^(latest|all)$/i.test(ch)) { toast('채널 이름은 영문·숫자·-·_ 3~64자로 입력하세요', 3500); return; }
    S.remoteCh = ch;
    try { localStorage.setItem(REMOTE_CH_KEY, ch); } catch (e) { /* noop */ }
    if (inp) inp.value = '';
    $('remoteEditRow').classList.add('hidden');
    remoteSetUI();
    if (S.remoteOn) remoteStart();
    toast('전송 채널을 변경했습니다', 2000);
  }

  function toggleRemote() {
    S.remoteOn = !S.remoteOn;
    try { localStorage.setItem(REMOTE_ON_KEY, S.remoteOn ? '1' : '0'); } catch (e) { /* noop */ }
    if (S.remoteOn) remoteStart(); else remoteStop();
    remoteSetUI();
    toast(S.remoteOn ? '📱 폰에서 목적지 받기 켬' : '📱 폰에서 목적지 받기 끔', 1600);
  }

  function initRemote() {
    S.remoteCh = remoteLoadCh();
    S.remoteOn = remoteLoadOn();
    remoteSetUI();
    if (S.remoteOn) { remoteStart(); remoteCatchupKmKey(); }
    window.__navRemote = { parse: parseRemoteText, parseUrl: parseMapUrl, parseKmCmd: parseRemoteKmCmd, apply: receiveRemoteText, catchupKmKey: remoteCatchupKmKey, state: function () { return { on: S.remoteOn, ch: S.remoteCh, sseOpen: S.remote.sseOpen, pollOk: S.remote.pollOk, lastTime: S.remote.lastTime, startedAt: S.remote.startedAt }; } };
  }

  function decodeSafe(s) {
    try { return decodeURIComponent(String(s == null ? '' : s).replace(/\+/g, ' ')); }
    catch (e) { return String(s == null ? '' : s); }
  }

  function stripShareTags(s) {
    let t = String(s == null ? '' : s);
    t = t.replace(/\[(?:네이버\s*지도|NAVER\s*Map|카카오맵|카카오\s*지도|KakaoMap|Google\s*Maps)\]/gi, ' ');
    try { t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' '); } catch (e) { /* noop */ }
    t = t.replace(/^[\s\-–—·•|]+|[\s\-–—·•|]+$/g, '');
    return t.replace(/[ \t]+/g, ' ').trim();
  }

  function parseMapUrl(rawUrl) {
    let s = String(rawUrl == null ? '' : rawUrl).trim().replace(/[)\]}>.,;!?"']+$/, '');
    if (!s) return null;
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    const full = s;
    let U;
    try { U = new URL(s); } catch (e) { return null; }
    const host = (U.hostname || '').toLowerCase();
    const path = U.pathname || '';
    const qp = U.searchParams;
    const coordOk = (la, ln) => isFinite(la) && isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180;

    // 1) 카카오맵: /link/map/이름,위도,경도 · /link/search/검색어
    let m = path.match(/\/link\/(map|to|from|search)\/(.+)$/i);
    if (m && host.indexOf('kakao') >= 0) {
      const seg = decodeSafe(m[2]).trim();
      const mc = seg.match(/^(.*?),\s*(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (mc && coordOk(parseFloat(mc[2]), parseFloat(mc[3]))) {
        return { lat: parseFloat(mc[2]), lng: parseFloat(mc[3]), name: mc[1].trim() };
      }
      if (seg) return { query: seg };
    }
    // 2) 네이버 지도 검색 경로: /p/search/{q}, /v5/search/{q}, /search/{q}
    m = path.match(/\/(?:p\/)?(?:v\d+\/)?search\/([^/]+)\/?$/i);
    if (m && host.indexOf('naver') >= 0) {
      const q = decodeSafe(m[1]).trim();
      if (q) return { query: q };
    }
    // 3) 검색어 쿼리 파라미터
    const qKeys = ['q', 'query', 'keyword', 'kw', 'search', 'sName', 'placeName', 'name'];
    for (let i = 0; i < qKeys.length; i++) {
      const v = String(qp.get(qKeys[i]) || '').trim();
      if (!v) continue;
      const mc = v.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
      if (mc && coordOk(parseFloat(mc[1]), parseFloat(mc[2]))) return { lat: parseFloat(mc[1]), lng: parseFloat(mc[2]) };
      if (/^https?:\/\//i.test(v)) { const r = parseMapUrl(v); if (r) return r; }
      return { query: v };
    }
    // 4) 위도/경도 파라미터 (lat/lng, lat/lon, y/x)
    const latKeys = ['lat', 'latitude', 'la', 'y', 'mapY'];
    const lngKeys = ['lng', 'lon', 'long', 'longitude', 'lo', 'x', 'mapX'];
    let la = NaN, ln = NaN;
    for (let i = 0; i < latKeys.length && !isFinite(la); i++) { const v = parseFloat(qp.get(latKeys[i])); if (isFinite(v)) la = v; }
    for (let i = 0; i < lngKeys.length && !isFinite(ln); i++) { const v = parseFloat(qp.get(lngKeys[i])); if (isFinite(v)) ln = v; }
    if (coordOk(la, ln)) return { lat: la, lng: ln };
    // 5) 네이버 v5 지도 중심: c=줌,위도,경도,...
    for (const k of ['c', 'center']) {
      const v = qp.get(k);
      if (!v) continue;
      const parts = v.split(',');
      if (parts.length >= 3) {
        const a = parseFloat(parts[1]), b = parseFloat(parts[2]);
        if (coordOk(a, b)) return { lat: a, lng: b };
      }
    }
    // 6) URL 안 @위도,경도 · !3d위도!4d경도
    m = full.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
    if (m && coordOk(parseFloat(m[1]), parseFloat(m[2]))) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
    m = full.match(/!3d(-?\d+(?:\.\d+)?).*?!4d(-?\d+(?:\.\d+)?)/);
    if (m && coordOk(parseFloat(m[1]), parseFloat(m[2]))) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
    return null;
  }

  function parseRemoteText(raw, title) {
    let text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
    if (!text) return null;
    const ttl = stripShareTags(title || '');
    // 1) JSON 형식: {"q":"..."} / {"lat":..,"lng":..,"name":".."} / {"url":"..."}
    if (text.charAt(0) === '{' || text.charAt(0) === '[') {
      try {
        let o = JSON.parse(text);
        if (Array.isArray(o)) o = o[0];
        if (typeof o === 'string') return parseRemoteText(o, ttl);
        if (o && typeof o === 'object') {
          const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : NaN; };
          let la = NaN, ln = NaN;
          if (o.lat != null && (o.lng != null || o.lon != null || o.long != null)) { la = num(o.lat); ln = num(o.lng != null ? o.lng : (o.lon != null ? o.lon : o.long)); }
          else if (o.latitude != null && o.longitude != null) { la = num(o.latitude); ln = num(o.longitude); }
          else if (o.y != null && o.x != null) { la = num(o.y); ln = num(o.x); }
          const nm = String(o.name || o.title || o.label || o.place || o.placeName || o.dest || o.address || o.addr || '').trim();
          if (isFinite(la) && isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180) return { lat: la, lng: ln, name: nm || ttl || '목적지' };
          const t = o.q != null ? o.q : (o.query != null ? o.query : (o.keyword != null ? o.keyword : (o.search != null ? o.search : (o.text != null ? o.text : (o.message != null ? o.message : (o.url != null ? o.url : (o.link != null ? o.link : (o.dest != null ? o.dest : (o.name != null ? o.name : o.address)))))))));
          if (t != null && String(t).trim()) return parseRemoteText(String(t), ttl || nm);
          return null;
        }
      } catch (e) { /* JSON 아님 → 일반 텍스트로 계속 */ }
    }
    // 2) URL 추출 (네이버지도·카카오맵·구글맵 + 일반 http 링크)
    const urls = [];
    const addUrl = (u) => { if (u && urls.indexOf(u) < 0) urls.push(u); };
    const mapUrlRe = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:map\.naver\.com|naver\.me|map\.kakao\.com|kko\.to|maps\.app\.goo\.gl|goo\.gl|google\.[a-z.]+\/maps)[^\s<>"']*/gi;
    let tmp;
    while ((tmp = mapUrlRe.exec(text)) !== null) addUrl(tmp[0]);
    const httpRe = /https?:\/\/[^\s<>"']+/gi;
    while ((tmp = httpRe.exec(text)) !== null) addUrl(tmp[0]);
    let coordHit = null, queryHit = null;
    urls.forEach((u) => {
      const r = parseMapUrl(u);
      if (!r) return;
      if (r.lat != null && r.lng != null) { if (!coordHit) coordHit = r; }
      else if (r.query && !queryHit) queryHit = r;
    });
    // 3) URL 밖의 텍스트(장소명·주소)
    let rest = text;
    urls.forEach((u) => { rest = rest.split(u).join('\n'); });
    const lines = rest.split(/\n+/).map((x) => stripShareTags(x)).filter(Boolean);
    const lineName = lines.length ? lines[0].slice(0, 120) : '';
    const nm = lineName || ttl;
    if (coordHit) return { lat: coordHit.lat, lng: coordHit.lng, name: String(coordHit.name || nm || '목적지').slice(0, 80) };
    if (queryHit) return { query: queryHit.query };
    if (lineName) {
      const mm = lineName.match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
      if (mm) {
        const la2 = parseFloat(mm[1]), ln2 = parseFloat(mm[2]);
        if (Math.abs(la2) <= 90 && Math.abs(ln2) <= 180) return { lat: la2, lng: ln2, name: ttl || '목적지' };
      }
      return { query: lineName };
    }
    if (ttl) return { query: ttl };
    return null;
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
      S.ss.timer = setTimeout(() => ssRun(v), 180);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.ss.timer); ssRun(inp.value); }
    });
    if (btn) btn.addEventListener('click', () => { clearTimeout(S.ss.timer); ssRun(inp.value); try { inp.focus(); } catch (e) { /* noop */ } });
  }

  /* ---------------- 즐겨찾기 ---------------- */
  function startFav(key) {
    const f = FAVS[key];
    if (!f) return;
    unlockAudio();
    hideStartCard();
    closeFavPanel();
    computeRoute({ name: f.name, lat: f.lat, lng: f.lng }, null, { followNow: true });
    closeDrawer();
  }

  /* ---------------- ⭐ 즐겨찾기 패널 (사이드바 토글 · 순서이동 · 추가 · 삭제) ---------------- */
  function renderFavs() {
    const box = $('favList');
    if (!box) return;
    box.innerHTML = '';
    if (!FAV_LIST.length) {
      box.innerHTML = '<div class="fp-empty">저장된 즐겨찾기가 없습니다.<br>아래 <b>＋ 즐겨찾기 추가</b>로 자주 가는 곳을 저장하세요.</div>';
      return;
    }
    FAV_LIST.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'fp-item';
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'fp-go'; go.dataset.act = 'go'; go.dataset.idx = String(i);
      go.title = f.name + '으로 바로 안내';
      go.innerHTML = '<span class="fp-pin">📍</span><span class="fp-txt"><b>' + esc(f.name) + '</b>' +
        (f.sub ? '<small>' + esc(f.sub) + '</small>' : '') + '</span>';
      row.appendChild(go);
      const ctl = document.createElement('div');
      ctl.className = 'fp-ctl';
      const mk = (act, txt, label, cls) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = cls || 'fp-mv'; b.dataset.act = act; b.dataset.idx = String(i);
        b.textContent = txt; b.title = label; b.setAttribute('aria-label', f.name + ' ' + label);
        return b;
      };
      const up = mk('up', '▲', '위로 이동');
      const dn = mk('down', '▼', '아래로 이동');
      const del = mk('del', '✕', '삭제', 'fp-del');
      if (i === 0) up.disabled = true;
      if (i === FAV_LIST.length - 1) dn.disabled = true;
      ctl.appendChild(up); ctl.appendChild(dn); ctl.appendChild(del);
      row.appendChild(ctl);
      box.appendChild(row);
    });
  }

  function onFavListClick(e) {
    const b = (e.target && e.target.closest) ? e.target.closest('button[data-act]') : null;
    if (!b || b.disabled) return;
    const i = parseInt(b.dataset.idx, 10);
    const f = FAV_LIST[i];
    if (!f) return;
    const act = b.dataset.act;
    if (act === 'go') { startFavItem(f); return; }
    if (act === 'up' && i > 0) {
      FAV_LIST.splice(i - 1, 0, FAV_LIST.splice(i, 1)[0]);
      storeFavs(); renderFavs();
    } else if (act === 'down' && i < FAV_LIST.length - 1) {
      FAV_LIST.splice(i + 1, 0, FAV_LIST.splice(i, 1)[0]);
      storeFavs(); renderFavs();
    } else if (act === 'del') {
      FAV_LIST.splice(i, 1);
      if (storeFavs()) toast('"' + f.name + '" 삭제했습니다');
      renderFavs();
    }
    positionFavPanel();
  }

  function startFavItem(f) {
    if (!f) return;
    unlockAudio();
    hideStartCard();
    closeFavPanel();
    computeRoute({ name: f.name, lat: f.lat, lng: f.lng }, null, { followNow: true });
  }

  function favIsOpen() { const p = $('favPanel'); return !!p && !p.classList.contains('hidden'); }

  function positionFavPanel() {
    const p = $('favPanel'), b = $('btnFavorites');
    if (!p || p.classList.contains('hidden') || !b) return;
    const r = b.getBoundingClientRect();
    const vh = window.innerHeight || 600;
    const ph = Math.min(p.scrollHeight || 0, vh - 16);
    const top = Math.max(8, Math.min(r.top - 10, vh - ph - 8));
    p.style.top = Math.round(top) + 'px';
  }

  function resetFavAddForm() {
    S.favPick = null; S.favSeq++;
    clearTimeout(S.favTimer);
    const fm = $('favAddForm'), ab = $('favAdd');
    const t = $('favSearchInput'), r = $('favSearchResults'), pk = $('favPicked'), nr = $('favNameRow'), ni = $('favNameInput');
    if (fm) fm.classList.add('hidden');
    if (ab) ab.classList.remove('hidden');
    if (t) t.value = '';
    if (r) { r.classList.add('hidden'); r.innerHTML = ''; }
    if (pk) { pk.classList.add('hidden'); pk.innerHTML = ''; }
    if (nr) nr.classList.add('hidden');
    if (ni) ni.value = '';
  }

  function openFavAddForm() {
    resetFavAddForm();
    const fm = $('favAddForm'), ab = $('favAdd');
    if (!fm) return;
    if (ab) ab.classList.add('hidden');
    fm.classList.remove('hidden');
    positionFavPanel();
    setTimeout(() => { try { $('favSearchInput').focus(); } catch (e) { /* noop */ } }, 60);
  }

  function favSearchRun(q) {
    const box = $('favSearchResults');
    if (!box) return;
    q = (q || '').trim();
    const seq = ++S.favSeq;
    S.favPick = null;
    $('favPicked').classList.add('hidden');
    $('favNameRow').classList.add('hidden');
    if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<div class="fp-hint">검색 중…</div>';
    positionFavPanel();
    searchPlaces(q).then((list) => {
      if (seq !== S.favSeq) return;
      if (!list.length) {
        box.innerHTML = '<div class="fp-hint">"' + esc(q) + '" 검색 결과가 없습니다. 다른 이름으로 찾아보세요.</div>';
        positionFavPanel();
        return;
      }
      box.innerHTML = '';
      list.slice(0, 6).forEach((r) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fp-result';
        b.innerHTML = '<b>' + esc(r.name) + '</b><span>' + esc(r.sub || '') + '</span>';
        b.addEventListener('click', () => favPickResult(r));
        box.appendChild(b);
      });
      positionFavPanel();
    });
  }

  function favPickResult(r) {
    S.favPick = r;
    S.favSeq++;
    const res = $('favSearchResults'), pk = $('favPicked'), nr = $('favNameRow'), ni = $('favNameInput');
    if (res) { res.classList.add('hidden'); res.innerHTML = ''; }
    if (pk) {
      pk.classList.remove('hidden');
      pk.innerHTML = '선택한 장소: <b>' + esc(r.name) + '</b>' + (r.sub ? ' · ' + esc(r.sub) : '');
    }
    if (ni) ni.value = String(r.name || '').slice(0, 24);
    if (nr) nr.classList.remove('hidden');
    positionFavPanel();
    setTimeout(() => { try { ni.focus(); ni.select(); } catch (e) { /* noop */ } }, 60);
  }

  function favSave() {
    const pick = S.favPick;
    if (!pick) { toast('먼저 장소를 검색해서 선택하세요'); return; }
    const inp = $('favNameInput');
    const name = (String((inp && inp.value) || '').trim() || String(pick.name || '').trim() || '즐겨찾기').slice(0, 24);
    FAV_LIST.push({
      id: 'fav_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name,
      sub: String(pick.sub || '').slice(0, 80),
      lat: pick.lat, lng: pick.lng
    });
    if (!storeFavs()) { FAV_LIST.pop(); return; }
    resetFavAddForm();
    renderFavs();
    positionFavPanel();
    toast('"' + name + '" 즐겨찾기에 추가했습니다');
  }

  function openFavPanel() {
    const p = $('favPanel'), b = $('btnFavorites');
    if (!p) return;
    resetFavAddForm();
    renderFavs();
    p.classList.remove('hidden');
    if (b) { b.classList.add('active'); b.setAttribute('aria-expanded', 'true'); }
    positionFavPanel();
  }
  function closeFavPanel() {
    const p = $('favPanel'), b = $('btnFavorites');
    if (!p) return;
    if (!p.classList.contains('hidden')) resetFavAddForm();
    p.classList.add('hidden');
    if (b) { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); }
  }
  function toggleFavPanel() { if (favIsOpen()) closeFavPanel(); else { closeParkPanel(); closeChargePanel(); closeWpPanel(); openFavPanel(); } }

  /* ---------------- 🛣️ 경유지 (v52 · 최대 5곳 · 추가·제거·▲▼ 순서 이동 · localStorage 저장 안 함) ---------------- */
  function wpIsOpen() { const p = $('wpPanel'); return !!p && !p.classList.contains('hidden'); }

  function wpBadgeUpdate() {
    const b = $('wpBadge');
    if (!b) return;
    const n = WP_LIST.length;
    b.classList.toggle('hidden', n === 0);
    b.textContent = String(n);
  }

  function renderWaypoints() {
    const box = $('wpList');
    if (box) {
      box.innerHTML = '';
      if (!WP_LIST.length) {
        box.innerHTML = '<div class="wp-empty">등록된 경유지가 없습니다.<br>아래 <b>＋ 경유지 추가</b>로 최대 <b>5곳</b>까지 넣을 수 있습니다.</div>';
      } else {
        WP_LIST.forEach((w, i) => {
          const row = document.createElement('div');
          row.className = 'fp-item wp-item';
          const go = document.createElement('button');
          go.type = 'button'; go.className = 'wp-go'; go.dataset.act = 'go'; go.dataset.idx = String(i);
          go.title = w.name + ' 위치 보기';
          go.innerHTML = '<span class="wp-num">' + (i + 1) + '</span><span class="fp-txt"><b>' + esc(w.name) + '</b>' +
            (w.sub ? '<small>' + esc(w.sub) + '</small>' : '') + '</span>';
          row.appendChild(go);
          const ctl = document.createElement('div');
          ctl.className = 'fp-ctl';
          const mk = (act, txt, label, cls) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = cls || 'fp-mv'; b.dataset.act = act; b.dataset.idx = String(i);
            b.textContent = txt; b.title = label; b.setAttribute('aria-label', w.name + ' ' + label);
            return b;
          };
          const up = mk('up', '▲', '위로 이동');
          const dn = mk('down', '▼', '아래로 이동');
          const del = mk('del', '−', '제거', 'fp-del');
          if (i === 0) up.disabled = true;
          if (i === WP_LIST.length - 1) dn.disabled = true;
          ctl.appendChild(up); ctl.appendChild(dn); ctl.appendChild(del);
          row.appendChild(ctl);
          box.appendChild(row);
        });
      }
    }
    const n = WP_LIST.length, full = n >= WP_MAX;
    if ($('wpCount')) $('wpCount').textContent = n + ' / ' + WP_MAX;
    if ($('wpFull')) $('wpFull').classList.toggle('hidden', !full);
    if ($('wpAdd')) { $('wpAdd').disabled = full; $('wpAdd').classList.toggle('hidden', full); }
    if ($('wpClear')) $('wpClear').disabled = n === 0;
    if ($('wpApply')) $('wpApply').disabled = n === 0;
    // v57: 경유지가 있으면 지도 왼쪽 아래 '경유 취소' 알약 버튼 노출
    if ($('wpClearFloat')) $('wpClearFloat').classList.toggle('hidden', n === 0);
    wpBadgeUpdate();
    updateBottomBar();
  }

  function wpFocus(i) {
    const w = WP_LIST[i];
    if (!w || !S.map || S.mapFailed) return;
    S.follow = false;
    updateRecenter();
    const z = Math.max(S.map.getZoom() || 15, 15);
    mapSetViewAt(w.lat, w.lng, z, window.innerWidth / 2, window.innerHeight / 2);
  }

  function onWpListClick(e) {
    const b = (e.target && e.target.closest) ? e.target.closest('button[data-act]') : null;
    if (!b || b.disabled) return;
    const i = parseInt(b.dataset.idx, 10);
    const w = WP_LIST[i];
    if (!w) return;
    const act = b.dataset.act;
    if (act === 'go') { wpFocus(i); return; }
    if (act === 'up' && i > 0) WP_LIST.splice(i - 1, 0, WP_LIST.splice(i, 1)[0]);
    else if (act === 'down' && i < WP_LIST.length - 1) WP_LIST.splice(i + 1, 0, WP_LIST.splice(i, 1)[0]);
    else if (act === 'del') { WP_LIST.splice(i, 1); toast('"' + w.name + '" 경유지를 제거했습니다', 1500); }
    else return;
    renderWaypoints();
    drawWaypointMarkers();
    positionWpPanel();
    scheduleWpRecompute();
  }

  function positionWpPanel() {
    const p = $('wpPanel'), b = $('btnWaypoints');
    if (!p || p.classList.contains('hidden') || !b) return;
    const r = b.getBoundingClientRect();
    const vh = window.innerHeight || 600;
    const ph = Math.min(p.scrollHeight || 0, vh - 16);
    p.style.top = Math.round(Math.max(8, Math.min(r.top - 10, vh - ph - 8))) + 'px';
  }

  function resetWpAddForm() {
    S.wpPick = null; S.wpSeq++;
    clearTimeout(S.wpTimer);
    const fm = $('wpAddForm'), ab = $('wpAdd');
    const t = $('wpSearchInput'), r = $('wpSearchResults');
    if (fm) fm.classList.add('hidden');
    if (ab && WP_LIST.length < WP_MAX) ab.classList.remove('hidden');
    if (t) t.value = '';
    if (r) { r.classList.add('hidden'); r.innerHTML = ''; }
  }

  function openWpAddForm() {
    if (WP_LIST.length >= WP_MAX) { toast('경유지는 최대 ' + WP_MAX + '곳까지 추가할 수 있습니다', 1800); return; }
    resetWpAddForm();
    const fm = $('wpAddForm'), ab = $('wpAdd');
    if (!fm) return;
    if (ab) ab.classList.add('hidden');
    fm.classList.remove('hidden');
    positionWpPanel();
    setTimeout(() => { try { $('wpSearchInput').focus(); } catch (e) { /* noop */ } }, 60);
  }

  function wpSearchRun(q) {
    const box = $('wpSearchResults');
    if (!box) return;
    q = (q || '').trim();
    const seq = ++S.wpSeq;
    if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = '<div class="fp-hint">검색 중…</div>';
    positionWpPanel();
    searchPlaces(q).then((list) => {
      if (seq !== S.wpSeq) return;
      if (!list.length) {
        box.innerHTML = '<div class="fp-hint">"' + esc(q) + '" 검색 결과가 없습니다. 다른 이름으로 찾아보세요.</div>';
        positionWpPanel();
        return;
      }
      box.innerHTML = '';
      list.slice(0, 6).forEach((r) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fp-result';
        b.innerHTML = '<b>' + esc(r.name) + '</b><span>' + esc(r.sub || '') + '</span>';
        b.addEventListener('click', () => wpAddPlace(r));
        box.appendChild(b);
      });
      positionWpPanel();
    });
  }

  function wpAddPlace(r) {
    if (!r) return;
    if (WP_LIST.length >= WP_MAX) { toast('경유지는 최대 ' + WP_MAX + '곳까지 추가할 수 있습니다', 1800); return; }
    const nm = String(r.name || '경유지').slice(0, 30);
    WP_LIST.push({ name: nm, sub: String(r.sub || '').slice(0, 80), lat: +r.lat, lng: +r.lng });
    resetWpAddForm();
    renderWaypoints();
    drawWaypointMarkers();
    positionWpPanel();
    toast('경유지 ' + WP_LIST.length + '곳 · "' + nm.slice(0, 18) + '" 추가', 1500);
    scheduleWpRecompute();
  }

  function wpClearAll() {
    if (!WP_LIST.length) return;
    const had = WP_LIST.length;
    WP_LIST = [];
    resetWpAddForm();
    renderWaypoints();
    drawWaypointMarkers();
    positionWpPanel();
    toast('경유지 ' + had + '곳을 모두 삭제했습니다', 1600);
    scheduleWpRecompute();
  }

  // v58: 경유 취소 — 경유지를 지우고 '원래 목적지'로 안내를 끊지 않고 계속 진행
  //  · 주행 중이면: 현재 위치 → 원래 목적지(S.destination) 로 경유지 없이 바로 재계산(주행 뷰·턴 카드 유지 · S.navActive 는 항상 true)
  //  · 재계산이 실패해도: 경유지 추가 전 저장해 둔 경유지 없는 루트(S.origRoute)로 즉시 복원해 안내 계속
  function wpDestKey(d) {
    return d ? String(d.name || '') + '|' + Number(d.lat).toFixed(5) + ',' + Number(d.lng).toFixed(5) : '';
  }
  function wpClearFloatAction() {
    const had = WP_LIST.length;
    if (!had) return;
    WP_LIST = [];
    clearTimeout(S.wpRecomputeTimer);
    resetWpAddForm();
    renderWaypoints();
    drawWaypointMarkers();
    positionWpPanel();
    const dest = S.destination;
    const navigating = !!(S.navActive && dest && S.route);
    toast(navigating ? '경유지를 빼고 원래 목적지로 계속 안내합니다' : ('경유지 ' + had + '곳을 모두 삭제했습니다'), 2200);
    if (!dest) return;
    if (!navigating) { applyWaypoints(true); return; } // 주행 중이 아니면 기존처럼 경로만 다시 계산
    return continueToDestWithoutWaypoints(dest);
  }

  function continueToDestWithoutWaypoints(dest) {
    if (!dest || S.wpClearing) return Promise.resolve(null);
    S.wpClearing = true;
    return computeRoute(dest, null, { noStartVoice: true, waypoints: [], keepNavView: true, fromCancelWp: true })
      .catch(() => null)
      .then((rt) => {
        S.wpClearing = false;
        if (rt) return rt;
        // 재계산 실패 → 이전(경유지 없던) 루트로 즉시 복원 · 안내(S.navActive) 끊지 않음
        if (S.navActive && S.destination === dest && restoreBaseRoute(dest)) {
          toast('경로를 새로 받지 못해 기존 루트로 계속 안내합니다', 2200);
        }
        return null;
      });
  }

  function restoreBaseRoute(dest) {
    const base = S.origRoute;
    if (!base || !base.line || base.line.length < 2) return false;
    if (S.origDestKey && dest && S.origDestKey !== wpDestKey(dest)) return false;
    S.route = base;
    base.dest = dest || base.dest;
    base.via = []; base.viaCount = 0;
    const p = projectToLine(S.pos.lat, S.pos.lng, base.line, base.cum);
    S.progress = (p && p.lateral <= 120) ? clamp(p.dist, 0, base.totalDist) : 0;
    S.routeSource = base.routeSource || S.routeSource;
    base.originWasFallback = !(S.pos && S.pos.source === 'gps');
    S.progDrawn = -1;
    S.roadGeo = null;
    S.ann = { man: new Set(), cam: new Set(), over: new Set(), camPass: new Set(), camWatched: null, arrived: false };
    S.offRouteSince = 0;
    resetTurnAdvance();
    drawRoute(base);
    renderMapCameras();
    drawCorridorMarkers();
    drawWaypointMarkers();
    if (S.navActive) {
      S.overview = false;
      S.follow = true;
      S.userZoom = null;
      followStopAnim();
      applyFollowView(S.pos.lat, S.pos.lng, drivingZoom(S.sim.on ? S.sim.speed : S.pos.speed));
      updateRecenter();
    }
    updateTurnCard();
    updateBottomBar();
    updateCameraHud(S.sim.on ? S.sim.speed : S.pos.speed);
    loadRouteCameras(base);
    loadRouteSchoolZones(base);
    prefetchShops(base);
    return true;
  }

  // 추가·제거·순서 이동 뒤 목적지가 있으면 잠깐 모아서 자동 재계산
  function scheduleWpRecompute() {
    if (!S.destination) return;
    clearTimeout(S.wpRecomputeTimer);
    S.wpRecomputeTimer = setTimeout(() => { applyWaypoints(true); }, 280);
  }

  function applyWaypoints(silent) {
    if (!S.destination) {
      if (!silent) {
        toast('먼저 목적지를 선택하세요 — 목적지를 정하면 경유지가 자동 적용됩니다', 2400);
        openDrawer('search');
      }
      return;
    }
    const wps = WP_LIST.length ? remainingWaypoints() : [];
    computeRoute(S.destination, null, { noStartVoice: true, waypoints: wps });
  }

  function openWpPanel() {
    const p = $('wpPanel'), b = $('btnWaypoints');
    if (!p) return;
    resetWpAddForm();
    renderWaypoints();
    p.classList.remove('hidden');
    if (b) { b.classList.add('active'); b.setAttribute('aria-expanded', 'true'); }
    positionWpPanel();
  }
  function closeWpPanel() {
    const p = $('wpPanel'), b = $('btnWaypoints');
    if (!p) return;
    if (!p.classList.contains('hidden')) resetWpAddForm();
    p.classList.add('hidden');
    if (b) { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); }
  }
  function toggleWpPanel() { if (wpIsOpen()) closeWpPanel(); else { closeFavPanel(); closeParkPanel(); closeChargePanel(); openWpPanel(); } }

  function drawWaypointMarkers() {
    if (S.wpMarkers && S.wpMarkers.length) {
      for (let i = 0; i < S.wpMarkers.length; i++) { try { S.wpMarkers[i].setMap(null); } catch (e) { /* noop */ } }
    }
    S.wpMarkers = [];
    if (!S.map || S.mapFailed || !window.naver || !naver.maps) return;
    for (let i = 0; i < WP_LIST.length; i++) {
      const w = WP_LIST[i];
      try {
        const mk = new naver.maps.Marker({
          position: toLatLng(w.lat, w.lng), map: S.map, icon: wpIcon(i + 1), zIndex: 790
        });
        const nm = w.name || ('경유지 ' + (i + 1));
        const sub = w.sub || '';
        naver.maps.Event.addListener(mk, 'click', () => {
          if (!S.infoWin) return;
          S.infoWin.setContent('<div class="pop"><b>' + esc(nm) + '</b><div class="pop-sub">경유지 ' + (i + 1) + (sub ? ' · ' + esc(sub) : '') + '</div></div>');
          S.infoWin.open(S.map, mk);
        });
        S.wpMarkers.push(mk);
      } catch (e) { /* noop */ }
    }
  }


  /* ---------------- 🅿️ 주변 공영주차장 (카카오 Places · 거리순) ---------------- */
  function parkingOrigin() {
    if (S.sim.on || S.pos.source === 'gps') return { lat: S.pos.lat, lng: S.pos.lng, label: '현재 위치' };
    if (S.map && !S.mapFailed) {
      try {
        const c = S.map.getCenter();
        if (c && isFinite(c.lat()) && isFinite(c.lng())) return { lat: c.lat(), lng: c.lng(), label: '지도 중심' };
      } catch (e) { /* noop */ }
    }
    return { lat: HOME.lat, lng: HOME.lng, label: '우리집' };
  }

  function kakaoParkOpts(lat, lng, size, radius) {
    const svc = window.kakao.maps.services;
    return {
      location: new window.kakao.maps.LatLng(lat, lng),
      radius: radius || 3000,
      size: size || 12,
      sort: (svc && svc.SortBy && svc.SortBy.DISTANCE) || 'distance'
    };
  }

  const PARK_PUBLIC_NAME_RE = /(공영|임시공영|시영|구영|군영)/;

  async function searchParking(lat, lng) {
    const pub = [], priv = [];
    const seenPub = new Set(), seenPriv = new Set();
    const makeItem = (p) => {
      const nm = String((p && p.place_name) || '').trim();
      const la = parseFloat(p && p.y), ln = parseFloat(p && p.x);
      if (!nm || !isFinite(la) || !isFinite(ln)) return null;
      const id = (p && p.id != null) ? String(p.id) : '';
      const key = la.toFixed(5) + ',' + ln.toFixed(5);
      let dist = parseFloat(p.distance);
      if (!isFinite(dist)) dist = hav(lat, lng, la, ln);
      const addr = String(p.road_address_name || p.address_name || '').trim();
      return { id: id, key: key, name: nm, addr: addr, lat: la, lng: ln, dist: dist };
    };
    if (!S.kakaoPlaces) { try { await waitKakaoReady(1500); } catch (e) { /* noop */ } }
    if (S.kakaoPlaces) {
      // 위 섹션: 공영주차장 — 키워드 검색 · 거리순 최대 6곳
      try {
        const arr = await kakaoPlacesCall('keyword', '공영주차장', kakaoParkOpts(lat, lng, 10, 3000));
        for (let i = 0; i < arr.length; i++) {
          const it = makeItem(arr[i]);
          if (!it || seenPub.has(it.key)) continue;
          seenPub.add(it.key);
          pub.push(it);
        }
      } catch (e) { /* noop */ }
      pub.sort((a, b) => a.dist - b.dist);
      const pubTop = pub.slice(0, 6);
      const pubTopIds = new Set();
      for (let i = 0; i < pubTop.length; i++) if (pubTop[i].id) pubTopIds.add(pubTop[i].id);
      // 아래 섹션: 민영 · 사설 주차장 — 카테고리(PK6) · 공영 항목/중복 id 제외 · 거리순 최대 6곳
      try {
        const arr = await kakaoPlacesCall('category', 'PK6', kakaoParkOpts(lat, lng, 15, 3000));
        for (let i = 0; i < arr.length; i++) {
          const it = makeItem(arr[i]);
          if (!it) continue;
          if (PARK_PUBLIC_NAME_RE.test(it.name)) continue;
          if (it.id && pubTopIds.has(it.id)) continue;
          if (seenPub.has(it.key) || seenPriv.has(it.key)) continue;
          seenPriv.add(it.key);
          priv.push(it);
        }
      } catch (e) { /* noop */ }
      priv.sort((a, b) => a.dist - b.dist);
      return { pub: pubTop, priv: priv.slice(0, 6) };
    }
    return { pub: pub, priv: priv };
  }

  function parkIsOpen() { const p = $('parkPanel'); return !!p && !p.classList.contains('hidden'); }

  function positionParkPanel() {
    const p = $('parkPanel'), b = $('btnParking');
    if (!p || p.classList.contains('hidden') || !b) return;
    const r = b.getBoundingClientRect();
    const vh = window.innerHeight || 600;
    const ph = Math.min(p.scrollHeight || 0, vh - 16);
    p.style.top = Math.round(Math.max(8, Math.min(r.top - 10, vh - ph - 8))) + 'px';
  }

  function closeParkPanel() {
    const p = $('parkPanel'), b = $('btnParking');
    if (!p) return;
    p.classList.add('hidden');
    if (b) { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); }
  }

  function openParkPanel() {
    const p = $('parkPanel'), b = $('btnParking');
    if (!p) return;
    if (favIsOpen()) closeFavPanel();
    closeChargePanel();
    closeWpPanel();
    p.classList.remove('hidden');
    if (b) { b.classList.add('active'); b.setAttribute('aria-expanded', 'true'); }
    positionParkPanel();
    loadParking();
  }

  function toggleParkPanel() { if (parkIsOpen()) closeParkPanel(); else openParkPanel(); }

  async function loadParking() {
    const box = $('parkList');
    if (!box) return;
    const seq = ++S.parkSeq;
    const o = parkingOrigin();
    const sub = $('parkSub');
    if (sub) sub.textContent = o.label + ' 기준 · 반경 3km · 가까운 순';
    box.innerHTML = '<div class="fp-hint">주변 주차장을 찾는 중…</div>';
    positionParkPanel();
    let res = { pub: [], priv: [] };
    try { res = await searchParking(o.lat, o.lng); } catch (e) { res = { pub: [], priv: [] }; }
    if (seq !== S.parkSeq || !parkIsOpen()) return;
    const pub = (res && res.pub) || [], priv = (res && res.priv) || [];
    S.parkItems = pub.concat(priv);
    box.innerHTML = '';
    const appendSection = (kind, title, items, off, emptyMsg) => {
      const sec = document.createElement('div');
      sec.className = 'park-sec park-sec-' + kind;
      const h = document.createElement('div');
      h.className = 'park-sec-head';
      h.innerHTML = '<span class="park-sec-dot"></span><span>' + esc(title) + '</span>';
      sec.appendChild(h);
      if (!items.length) {
        const e = document.createElement('div');
        e.className = 'fp-hint park-empty';
        e.textContent = emptyMsg;
        sec.appendChild(e);
      } else {
        const list = document.createElement('div');
        list.className = 'park-sec-list';
        items.forEach((it, i) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'park-item'; b.dataset.idx = String(off + i);
          b.innerHTML = '<span class="park-badge">P</span>' +
            '<span class="fp-txt"><b>' + esc(it.name) + '</b>' +
            (it.addr ? '<small>' + esc(it.addr) + '</small>' : '') + '</span>' +
            '<span class="park-dist">' + esc(fmtDist(it.dist)) + '</span>';
          list.appendChild(b);
        });
        sec.appendChild(list);
      }
      box.appendChild(sec);
    };
    appendSection('pub', '공영주차장', pub, 0, '주변에 검색된 공영 주차장이 없어요');
    appendSection('priv', '민영 · 사설 주차장', priv, pub.length, '주변에 검색된 민영·사설 주차장이 없어요');
    positionParkPanel();
  }

  function parkGo(idx) {
    const it = S.parkItems[idx];
    if (!it) return;
    unlockAudio();
    hideStartCard();
    closeParkPanel();
    computeRoute({ name: it.name, lat: it.lat, lng: it.lng }, null, { followNow: true });
  }

  /* ---------------- ⚡ 충전소 (가장 가까운 슈퍼차저 / 주변 전기차 충전소 · 카카오 Places 거리순) ---------------- */
  function chargeOpts(lat, lng, size, radius) {
    const svc = window.kakao.maps.services;
    const o = {
      location: new window.kakao.maps.LatLng(lat, lng),
      size: size || 10,
      sort: (svc && svc.SortBy && svc.SortBy.DISTANCE) || 'distance'
    };
    if (radius) o.radius = radius;
    return o;
  }

  async function searchChargers(lat, lng) {
    const sc = [], ev = [];
    const seenSc = new Set(), seenEv = new Set();
    const makeItem = (p) => {
      const nm = String((p && p.place_name) || '').trim();
      const la = parseFloat(p && p.y), ln = parseFloat(p && p.x);
      if (!nm || !isFinite(la) || !isFinite(ln)) return null;
      const id = (p && p.id != null) ? String(p.id) : '';
      const key = la.toFixed(5) + ',' + ln.toFixed(5);
      let dist = parseFloat(p.distance);
      if (!isFinite(dist)) dist = hav(lat, lng, la, ln);
      const addr = String(p.road_address_name || p.address_name || '').trim();
      return { id: id, key: key, name: nm, addr: addr, lat: la, lng: ln, dist: dist };
    };
    if (!S.kakaoPlaces) { try { await waitKakaoReady(1500); } catch (e) { /* noop */ } }
    if (!S.kakaoPlaces) return { sc: sc, ev: ev };
    // 위 섹션: 가장 가까운 슈퍼차저 — 반경 제한 없이 거리순(전국), 상위 1~3곳
    const scWords = ['테슬라 슈퍼차저', '슈퍼차저', 'Tesla Supercharger'];
    for (let w = 0; w < scWords.length && !sc.length; w++) {
      try {
        const arr = await kakaoPlacesCall('keyword', scWords[w], chargeOpts(lat, lng, 5));
        for (let i = 0; i < arr.length; i++) {
          const it = makeItem(arr[i]);
          if (!it || seenSc.has(it.key)) continue;
          seenSc.add(it.key);
          sc.push(it);
        }
      } catch (e) { /* noop */ }
    }
    sc.sort((a, b) => a.dist - b.dist);
    const scTop = sc.slice(0, 3);
    const scIds = new Set();
    for (let i = 0; i < scTop.length; i++) if (scTop[i].id) scIds.add(scTop[i].id);
    // 아래 섹션: 주변 전기차 충전소 — 반경 5km 거리순, 슈퍼차저 중복 제외, 최대 8곳
    try {
      const arr = await kakaoPlacesCall('keyword', '전기차 충전소', chargeOpts(lat, lng, 15, 5000));
      for (let i = 0; i < arr.length; i++) {
        const it = makeItem(arr[i]);
        if (!it) continue;
        if (it.id && scIds.has(it.id)) continue;
        if (seenSc.has(it.key) || seenEv.has(it.key)) continue;
        seenEv.add(it.key);
        ev.push(it);
      }
    } catch (e) { /* noop */ }
    ev.sort((a, b) => a.dist - b.dist);
    return { sc: scTop, ev: ev.slice(0, 8) };
  }

  function chargeIsOpen() { const p = $('chargePanel'); return !!p && !p.classList.contains('hidden'); }

  function positionChargePanel() {
    const p = $('chargePanel'), b = $('btnChargers');
    if (!p || p.classList.contains('hidden') || !b) return;
    const r = b.getBoundingClientRect();
    const vh = window.innerHeight || 600;
    const ph = Math.min(p.scrollHeight || 0, vh - 16);
    p.style.top = Math.round(Math.max(8, Math.min(r.top - 10, vh - ph - 8))) + 'px';
  }

  function closeChargePanel() {
    const p = $('chargePanel'), b = $('btnChargers');
    if (!p) return;
    p.classList.add('hidden');
    if (b) { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); }
  }

  function openChargePanel() {
    const p = $('chargePanel'), b = $('btnChargers');
    if (!p) return;
    if (favIsOpen()) closeFavPanel();
    closeParkPanel();
    closeWpPanel();
    p.classList.remove('hidden');
    if (b) { b.classList.add('active'); b.setAttribute('aria-expanded', 'true'); }
    positionChargePanel();
    loadChargers();
  }

  function toggleChargePanel() { if (chargeIsOpen()) closeChargePanel(); else openChargePanel(); }

  async function loadChargers() {
    const box = $('chargeList');
    if (!box) return;
    const seq = ++S.chargeSeq;
    const o = parkingOrigin();
    const sub = $('chargeSub');
    if (sub) sub.textContent = o.label + ' 기준 · 가까운 순';
    box.innerHTML = '<div class="fp-hint">충전소를 찾는 중…</div>';
    positionChargePanel();
    let res = { sc: [], ev: [] };
    try { res = await searchChargers(o.lat, o.lng); } catch (e) { res = { sc: [], ev: [] }; }
    if (seq !== S.chargeSeq || !chargeIsOpen()) return;
    const sc = (res && res.sc) || [], ev = (res && res.ev) || [];
    S.chargeItems = sc.concat(ev);
    box.innerHTML = '';
    const appendSection = (kind, title, badge, items, off, emptyMsg) => {
      const sec = document.createElement('div');
      sec.className = 'park-sec charge-sec-' + kind;
      const h = document.createElement('div');
      h.className = 'park-sec-head';
      h.innerHTML = '<span class="park-sec-dot"></span><span>' + esc(title) + '</span>';
      sec.appendChild(h);
      if (!items.length) {
        const e = document.createElement('div');
        e.className = 'fp-hint park-empty';
        e.textContent = emptyMsg;
        sec.appendChild(e);
      } else {
        const list = document.createElement('div');
        list.className = 'park-sec-list';
        items.forEach((it, i) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'park-item'; b.dataset.idx = String(off + i);
          b.innerHTML = '<span class="park-badge">' + badge + '</span>' +
            '<span class="fp-txt"><b>' + esc(it.name) + '</b>' +
            (it.addr ? '<small>' + esc(it.addr) + '</small>' : '') + '</span>' +
            '<span class="park-dist">' + esc(fmtDist(it.dist)) + '</span>';
          list.appendChild(b);
        });
        sec.appendChild(list);
      }
      box.appendChild(sec);
    };
    appendSection('sc', '가장 가까운 슈퍼차저', '⚡', sc, 0, '검색된 슈퍼차저가 없어요');
    appendSection('ev', '주변 전기차 충전소', '🔌', ev, sc.length, '주변 5km 안에 검색된 전기차 충전소가 없어요');
    positionChargePanel();
  }

  function chargeGo(idx) {
    const it = S.chargeItems[idx];
    if (!it) return;
    unlockAudio();
    hideStartCard();
    closeChargePanel();
    computeRoute({ name: it.name, lat: it.lat, lng: it.lng }, null, { followNow: true });
  }

  /* ---------------- 🚦 실시간 신호등 (가로형 배지 · 공공데이터포털 15157604) ----------------
     - 인증키: 이 기기 localStorage에만 저장. 코드·정적 파일·저장소에는 키 없음.
     - 교차로 좌표: nav/signals/index.json → 울산광역시 398곳 정적 파일(키 불필요, 하루 1회 갱신).
     - 실시간 조회: tl_drct_info?stdgCd=…&pageNo=<정렬 인덱스>&numOfRows=1 → crsrdId 검증, 다르면 1페이지(1000행) 폴백.
     - 같은 교차로 3초 이상 간격 폴링(쿼터 5,000/일 보호) + 로컬 1초 보간 카운트다운. */
  const TL_KEY_STORE = 'nav_tl_key_v1';
  const TL_API = 'https://apis.data.go.kr/B551982/rti/tl_drct_info';
  const TL_RANGE = 400;        // 교차로 전방 표시 거리(m)
  const TL_PASS = 30;          // 경로 진행 기준 통과 판정(m)
  const TL_POLL_MS = 3000;     // 같은 교차로 최소 재조회 간격
  const TL_TIMER_MS = 250;     // 로컬 보간 타이머
  const TL_OFFLINE_MS = 12000; // 오류 시 짧은 휴식
  const TL_DIRS = [['nt', 0], ['ne', 45], ['et', 90], ['se', 135], ['st', 180], ['sw', 225], ['wt', 270], ['nw', 315]];

  function tlLoadKey() {
    try { return String(localStorage.getItem(TL_KEY_STORE) || '').trim(); } catch (e) { return ''; }
  }
  function tlStoreKey(k) {
    try { if (k) localStorage.setItem(TL_KEY_STORE, k); else localStorage.removeItem(TL_KEY_STORE); return true; }
    catch (e) { return false; }
  }
  function tlMaskKey(k) {
    k = String(k || '');
    if (!k) return '';
    return k.length <= 8 ? '········' : '········' + k.slice(-4);
  }
  function tlRenderKeyUI() {
    const st = $('tlKeyState'), txt = $('tlKeyStateTxt'), inp = $('tlKeyInput');
    const has = !!(S.tl && S.tl.key);
    if (st) { st.classList.toggle('on', has); st.classList.toggle('off', !has); }
    if (txt) txt.textContent = has ? ('키 저장됨 · ' + (S.tl.regionLabel || '실시간 신호등 켜짐')) : '키 없음 · 꺼짐';
    if (inp) inp.placeholder = has ? ('저장됨 (' + tlMaskKey(S.tl.key) + ') · 바꾸려면 새 키 입력') : '인증키 64자리 입력';
  }
  function tlHideBadge() {
    const b = $('tlBadge');
    if (b) { b.classList.add('hidden'); b.classList.remove('st-red', 'st-yellow', 'st-green'); b.dataset.k = ''; }
    S.tl.active = null; S.tl.data = null; S.tl.lastFetchId = '';
  }
  function tlSetKey(raw) {
    const k = String(raw || '').replace(/\s+/g, '');
    S.tl.key = k;
    tlStoreKey(k);
    S.tl.lastFetchAt = 0; S.tl.lastFetchId = ''; S.tl.failCount = 0; S.tl.failUntil = 0; S.tl.pageMap = null;
    tlHideBadge();
    tlRenderKeyUI();
    if (k) tlEnsureLoaded();
  }
  function tlEnsureLoaded() {
    const tl = S.tl;
    if (!tl.key || tl.loaded || tl.loading) return;
    tl.loading = true;
    fetchWithTimeout(NAV_BASE + 'signals/index.json', {}, 6000)
      .then((idx) => {
        const regs = (idx && idx.regions) || [];
        if (!regs.length) throw new Error('no_regions');
        return Promise.all(regs.map((rg) => fetchWithTimeout(NAV_BASE + 'signals/' + rg.file, {}, 8000)
          .then((j) => ({ stdgCd: String(rg.stdgCd || (j && j.stdgCd) || ''), name: (j && j.name) || rg.name || '', points: (j && j.points) || [] }))));
      })
      .then((regions) => {
        tl.regions = regions.filter((r) => r.points && r.points.length);
        tl.loaded = tl.regions.length > 0;
        tl.loading = false;
        if (!tl.loaded) return;
        tl.regionLabel = tl.regions.map((r) => r.name + ' ' + r.points.length + '곳').join(' · ');
        tlRenderKeyUI();
        tlStartTimer();
      })
      .catch(() => { tl.loading = false; /* 조용히 비활성 — 다음 틱에 재시도 가능 */ });
  }
  // 교차로 전방 400m 이내 후보(가장 가까운 1곳). 경로 안내 중에는 경로 진행 거리·옆거리로, 아니면 진행 방위로 판단.
  function tlFindAhead() {
    if (!S.tl.loaded) return null;
    const lat = S.pos.lat, lng = S.pos.lng;
    const hdg = isFinite(S.pos.heading) ? S.pos.heading : 0;
    const onRoute = !!(S.route && S.navActive);
    let best = null;
    for (let ri = 0; ri < S.tl.regions.length; ri++) {
      const rg = S.tl.regions[ri];
      const pts = rg.points;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (Math.abs(p.lat - lat) > 0.0065 || Math.abs(p.lng - lng) > 0.0065) continue; // ≈700m 사전 필터
        const straight = hav(lat, lng, p.lat, p.lng);
        if (straight > 900) continue;
        let d = 0, ok = false;
        if (onRoute) {
          const pr = projectToLine(p.lat, p.lng, S.route.line, S.route.cum);
          if (pr.lateral <= 45) {
            const ahead = pr.dist - S.progress;
            if (ahead >= -TL_PASS && ahead <= TL_RANGE + 40) { d = Math.max(0, ahead); ok = true; }
          }
        }
        if (!ok) {
          const b = bearing(lat, lng, p.lat, p.lng);
          const off = Math.abs(shortestDelta(hdg, b));
          if ((off <= 80 && straight <= TL_RANGE) || straight <= 45) { d = straight; ok = true; }
        }
        if (!ok) continue;
        if (!best || d < best.d) best = { p: p, rg: rg, d: d };
      }
    }
    return best;
  }
  function tlKindOf(st) {
    const s = String(st || '').toLowerCase();
    if (s.indexOf('stop') >= 0) return 'red';
    if (s.indexOf('clearance') >= 0) return 'yellow';
    if (s.indexOf('allowed') >= 0) return 'green';
    return '';
  }
  // 응답 항목에서 차량 진행 방위와 가장 가까운 방향의 신호를 고른다(직진 우선, 비었으면 좌회전).
  // RmndCs는 문서상 센티초지만 실측은 밀리초(예: 86000 = 86초).
  function tlPickSignal(item) {
    if (!item) return null;
    const hdg = isFinite(S.pos.heading) ? S.pos.heading : 0;
    const order = TL_DIRS.map((d) => ({ code: d[0], off: Math.abs(shortestDelta(hdg, d[1])) })).sort((a, b) => a.off - b.off);
    const moves = ['Stsg', 'Ltsg'];
    for (let oi = 0; oi < order.length; oi++) {
      for (let mi = 0; mi < moves.length; mi++) {
        const pre = order[oi].code + moves[mi];
        const st = String(item[pre + 'SttsNm'] || '').trim();
        if (!st) continue;
        const kind = tlKindOf(st);
        if (!kind) continue;
        const ms = Number(String(item[pre + 'RmndCs'] || '').trim());
        if (!isFinite(ms) || ms < 0) continue;
        const at = Date.now();
        return { kind: kind, status: st, dir: order[oi].code, move: moves[mi], ms: ms, at: at, expireAt: at + ms };
      }
    }
    return null;
  }
  function tlApply(active, item) {
    const sig = tlPickSignal(item);
    if (!sig) { S.tl.data = null; return; }
    S.tl.data = sig;
  }
  function tlParseResp(j) {
    const root = (j && j.response) ? j.response : j;
    const head = (root && root.header) || {};
    const body = (root && root.body) || {};
    let items = (body.items && body.items.item) || [];
    if (!Array.isArray(items)) items = items ? [items] : [];
    return { code: String(head.resultCode || ''), total: Number(body.totalCount || 0), items: items };
  }
  function tlFetchAll(rg, p) {
    const url = TL_API + '?serviceKey=' + encodeURIComponent(S.tl.key) +
      '&stdgCd=' + encodeURIComponent(rg.stdgCd) + '&pageNo=1&numOfRows=1000&type=json';
    return fetchWithTimeout(url, {}, 15000)
      .then((j) => {
        const res = tlParseResp(j);
        if (res.code !== 'K0' || !res.items.length) throw new Error('code_' + res.code);
        const map = {};
        let hit = null;
        for (let i = 0; i < res.items.length; i++) {
          const it = res.items[i];
          if (it && it.crsrdId != null) map[String(it.crsrdId)] = i + 1;
          if (it && String(it.crsrdId) === String(p.id)) hit = it;
        }
        S.tl.pageMap = map;
        if (hit && S.tl.active && S.tl.active.p.id === p.id) tlApply(S.tl.active, hit);
      });
  }
  function tlFetchOne(active) {
    const tl = S.tl;
    if (!tl.key || tl.fetchBusy || !active) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now < tl.failUntil) return;
    tl.fetchBusy = true;
    tl.lastFetchAt = now;
    tl.lastFetchId = active.p.id;
    const p = active.p, rg = active.rg;
    const page = (tl.pageMap && tl.pageMap[p.id]) || p.page || 1;
    const url = TL_API + '?serviceKey=' + encodeURIComponent(tl.key) +
      '&stdgCd=' + encodeURIComponent(rg.stdgCd) + '&pageNo=' + page + '&numOfRows=1&type=json';
    fetchWithTimeout(url, {}, 8000)
      .then((j) => {
        const res = tlParseResp(j);
        if (res.code !== 'K0' || !res.items.length) throw new Error('code_' + res.code);
        const it = res.items[0];
        if (String(it.crsrdId) === String(p.id)) {
          tl.failCount = 0; tl.failUntil = 0;
          if (S.tl.active && S.tl.active.p.id === p.id) tlApply(active, it);
          return;
        }
        // 정렬 순서가 바뀐 경우: 전체 1페이지(numOfRows=1000)로 폴백 후 페이지 맵 재구성
        return tlFetchAll(rg, p);
      })
      .catch(() => { tl.failCount = (tl.failCount || 0) + 1; tl.failUntil = Date.now() + Math.min(30000, TL_OFFLINE_MS * tl.failCount); })
      .then(() => { tl.fetchBusy = false; }, () => { tl.fetchBusy = false; });
  }
  function tlRenderBadge(now) {
    const b = $('tlBadge');
    if (!b) return;
    const d = S.tl.data, a = S.tl.active;
    if (!d || !a) { if (!b.classList.contains('hidden')) b.classList.add('hidden'); return; }
    const sec = Math.max(0, Math.ceil((d.expireAt - now) / 1000));
    const key = d.kind + '|' + sec + '|' + a.p.name;
    if (b.dataset.k !== key) {
      b.dataset.k = key;
      b.classList.remove('st-red', 'st-yellow', 'st-green');
      b.classList.add('st-' + d.kind);
      const se = $('tlSec'), nm = $('tlName');
      if (se && se.textContent !== String(sec)) se.textContent = String(sec);
      if (nm && nm.textContent !== a.p.name) nm.textContent = a.p.name;
    }
    if (b.classList.contains('hidden')) b.classList.remove('hidden');
  }
  function tlTick() {
    const tl = S.tl;
    if (!tl.key) { if (tl.active || tl.data) tlHideBadge(); return; }
    if (!tl.loaded) { tlEnsureLoaded(); return; }
    const cand = tlFindAhead();
    if (!cand) { if (tl.active || tl.data) tlHideBadge(); return; }
    const switched = !tl.active || tl.active.p.id !== cand.p.id;
    tl.active = cand;
    if (switched) { tl.data = null; tl.lastFetchId = ''; }
    const now = Date.now();
    if (!tl.fetchBusy && now - tl.lastFetchAt >= TL_POLL_MS) tlFetchOne(tl.active);
    tlRenderBadge(now);
  }
  function tlStartTimer() {
    if (S.tl.timer) return;
    S.tl.timer = setInterval(tlTick, TL_TIMER_MS);
  }
  function tlInit() {
    // URL ?tlkey= 는 1회 저장 후 주소에서 제거(히스토리·스크린샷에 키가 남지 않게)
    let urlKey = '';
    try {
      const p = new URLSearchParams(location.search);
      urlKey = String(p.get('tlkey') || '').trim();
      if (urlKey) {
        p.delete('tlkey');
        const qs = p.toString();
        const clean = location.pathname + (qs ? '?' + qs : '') + location.hash;
        try { history.replaceState(null, '', clean); } catch (e) { /* noop */ }
      }
    } catch (e) { urlKey = ''; }
    let stored = tlLoadKey();
    if (urlKey) { stored = urlKey; tlStoreKey(urlKey); }
    S.tl.key = stored;
    tlRenderKeyUI();
    if (stored) tlEnsureLoaded();
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bindUI() {
    document.addEventListener('pointerdown', unlockAudio);
    bindStartSearch();

    $('btnSearch').addEventListener('click', () => openDrawer('search'));
    $('btnMore').addEventListener('click', () => openDrawer('settings'));
    $('btnFavHome').addEventListener('click', () => startFav('home'));
    $('btnFavorites').addEventListener('click', toggleFavPanel);
    $('favClose').addEventListener('click', closeFavPanel);
    // 🛣️ v52: 경유지 패널 (최대 5곳 · 추가·제거·▲▼ 순서 이동)
    if ($('wpClearFloat')) $('wpClearFloat').addEventListener('click', wpClearFloatAction);
    // 📷 v61: 좌하단 고스트 '단속카메라 추가' 버튼 + 제한속도 수정 바(큰 칩 1회 탭 → 즉시 저장) · 7초 무입력 자동 닫힘
    if ($('btnAddCam')) $('btnAddCam').addEventListener('click', () => userCamAdd());
    if ($('userCamEditBar')) {
      $('userCamEditBar').addEventListener('click', (e) => {
        const btn = (e.target && e.target.closest) ? e.target.closest('button') : null;
        const curId = S.userCamEdit.id;
        if (!btn) { scheduleUserCamEditClose(USER_CAM_AUTO_CLOSE_MS); return; }
        if (btn.id === 'uceClose') { closeUserCamEdit(); return; }
        if (btn.id === 'uceDel') { if (curId) deleteUserCam(curId); return; }
        if (btn.dataset && btn.dataset.lim != null && curId) setUserCamLim(curId, parseInt(btn.dataset.lim, 10));
      });
    }
    $('btnWaypoints').addEventListener('click', toggleWpPanel);
    $('wpClose').addEventListener('click', closeWpPanel);
    $('wpList').addEventListener('click', onWpListClick);
    $('wpAdd').addEventListener('click', openWpAddForm);
    $('wpAddCancel').addEventListener('click', () => { resetWpAddForm(); positionWpPanel(); });
    $('wpClear').addEventListener('click', wpClearAll);
    $('wpApply').addEventListener('click', () => applyWaypoints(false));
    $('wpSearchInput').addEventListener('input', () => {
      clearTimeout(S.wpTimer);
      const v = $('wpSearchInput').value;
      if (!v.trim()) { S.wpSeq++; $('wpSearchResults').classList.add('hidden'); return; }
      S.wpTimer = setTimeout(() => wpSearchRun(v), 180);
    });
    $('wpSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.wpTimer); wpSearchRun($('wpSearchInput').value); }
    });
    $('btnParking').addEventListener('click', toggleParkPanel);
    $('parkClose').addEventListener('click', closeParkPanel);
    $('parkList').addEventListener('click', (e) => {
      const b = (e.target && e.target.closest) ? e.target.closest('button[data-idx]') : null;
      if (b) parkGo(parseInt(b.dataset.idx, 10));
    });
    $('btnChargers').addEventListener('click', toggleChargePanel);
    $('chargeClose').addEventListener('click', closeChargePanel);
    $('chargeList').addEventListener('click', (e) => {
      const b = (e.target && e.target.closest) ? e.target.closest('button[data-idx]') : null;
      if (b) chargeGo(parseInt(b.dataset.idx, 10));
    });
    $('favList').addEventListener('click', onFavListClick);
    $('favAdd').addEventListener('click', openFavAddForm);
    $('favAddCancel').addEventListener('click', () => { resetFavAddForm(); positionFavPanel(); });
    $('favSave').addEventListener('click', favSave);
    $('favSearchInput').addEventListener('input', () => {
      clearTimeout(S.favTimer);
      const v = $('favSearchInput').value;
      if (!v.trim()) { S.favSeq++; $('favSearchResults').classList.add('hidden'); return; }
      S.favTimer = setTimeout(() => favSearchRun(v), 180);
    });
    $('favSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.favTimer); favSearchRun($('favSearchInput').value); }
    });
    $('favNameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); favSave(); } });
    document.addEventListener('pointerdown', (e) => {
      const t = e.target;
      if (favIsOpen() && !(($('favPanel') && $('favPanel').contains(t)) || ($('btnFavorites') && $('btnFavorites').contains(t)))) closeFavPanel();
      if (wpIsOpen() && !(($('wpPanel') && $('wpPanel').contains(t)) || ($('btnWaypoints') && $('btnWaypoints').contains(t)))) closeWpPanel();
      if (parkIsOpen() && !(($('parkPanel') && $('parkPanel').contains(t)) || ($('btnParking') && $('btnParking').contains(t)))) closeParkPanel();
      if (chargeIsOpen() && !(($('chargePanel') && $('chargePanel').contains(t)) || ($('btnChargers') && $('btnChargers').contains(t)))) closeChargePanel();
    });
    window.addEventListener('resize', () => {
      positionFavPanel();
      positionParkPanel();
      positionChargePanel();
      positionWpPanel();
      if (!S.frame) return;
      layoutMapFrame();
      if (!S.map || S.mapFailed) return;
      syncMapSizeToFrame();
      if (S.route && S.navActive && S.follow) applyFollowView(S.pos.lat, S.pos.lng, followZoomFor(S.sim.on ? S.sim.speed : S.pos.speed));
      else if (!S.route) mapSetViewFocus(S.pos.lat, S.pos.lng, Math.max(S.map.getZoom(), 15));
      if (S.route) layoutRouteArrows(true);
    });
    $('btnCollapse').addEventListener('click', () => setSidebarCollapsed(true));
    $('btnExpand').addEventListener('click', () => setSidebarCollapsed(false));
    $('btnReroute').addEventListener('click', () => {
      if (!S.destination) { toast('먼저 목적지를 선택하세요'); openDrawer('search'); return; }
      toast('현재 위치에서 다시 계산합니다');
      computeRoute(S.destination, { lat: S.pos.lat, lng: S.pos.lng });
    });
    $('btnFit').addEventListener('click', () => {
      if (S.route) { fitRoute(S.route); S.overview = true; S.follow = false; updateRecenter(); drawCorridorMarkers(); renderMapCameras(); }
      else toast('표시할 경로가 없습니다');
    });
    $('btnStop').addEventListener('click', stopNav);

    $('drawerClose').addEventListener('click', closeDrawer);
    $('drawerMask').addEventListener('click', closeDrawer);
    $('drawerInfo').addEventListener('click', toggleInfoPanel);
    $('infoBack').addEventListener('click', () => showPanel('settings'));
    document.querySelectorAll('.fav-chip').forEach((b) => b.addEventListener('click', () => startFav(b.dataset.fav)));

    $('searchBtn').addEventListener('click', runSearch);
    $('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

    $('btnVoice').addEventListener('click', toggleVoice);
    $('setVoice').addEventListener('click', toggleVoice);
    $('testVoice').addEventListener('click', voiceTest);
    // v37: 🔊 안내 음량 슬라이더 (0~100%, 5% 간격 · localStorage 저장)
    const volEl = $('setVoiceVol');
    if (volEl) {
      const onVol = () => setVoiceVol(volEl.value);
      volEl.addEventListener('input', onVol);
      volEl.addEventListener('change', onVol);
    }
    $('setTraffic').addEventListener('click', toggleTraffic);
    $('setCam').addEventListener('click', toggleCam);
    // 🧭 v50: 주행 뷰 2D / 3D 세그먼트
    $('setView2d').addEventListener('click', () => setView3d(false));
    $('setView3d').addEventListener('click', () => setView3d(true));
    updateViewButtons();

    // 🚦 실시간 신호등 인증키 입력칸(이 기기 localStorage에만 저장)
    $('tlKeySave').addEventListener('click', () => {
      const v = String($('tlKeyInput').value || '').trim();
      if (!v) { toast('인증키를 입력하세요'); try { $('tlKeyInput').focus(); } catch (e) { /* noop */ } return; }
      if (v.replace(/\s+/g, '').length < 16) { toast('인증키가 너무 짧습니다 — 64자리 인증키를 붙여넣으세요'); return; }
      tlSetKey(v);
      $('tlKeyInput').value = '';
      toast('실시간 신호등 인증키를 저장했습니다', 1800);
    });
    $('tlKeyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('tlKeySave').click(); } });
    $('tlKeyClear').addEventListener('click', () => { tlSetKey(''); toast('실시간 신호등 키를 삭제했습니다', 1800); });

    // 🚗 실시간 카카오 길찾기 REST API 키 입력칸(이 기기 localStorage에만 저장)
    const kmSaveEl = $('kmKeySave'), kmInputEl = $('kmKeyInput'), kmClearEl = $('kmKeyClear');
    if (kmSaveEl && kmInputEl) {
      kmSaveEl.addEventListener('click', () => {
        const v = String(kmInputEl.value || '').trim();
        if (!v) { toast('카카오 REST API 키를 입력하세요'); try { kmInputEl.focus(); } catch (e) { /* noop */ } return; }
        if (v.replace(/\s+/g, '').length < 16) { toast('키가 너무 짧습니다 — 카카오 REST API 키를 붙여넣세요'); return; }
        kmSetKey(v);
        kmInputEl.value = '';
        toast('카카오 길찾기 키를 저장했습니다 · 실시간 경로로 안내합니다', 2200);
      });
      kmInputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); kmSaveEl.click(); } });
      if (kmClearEl) kmClearEl.addEventListener('click', () => { kmSetKey(''); toast('카카오 길찾기 키를 삭제했습니다 · OSRM 무료 길찾기로 안내합니다', 2000); });
    }

    $('btnMyLoc').addEventListener('click', recenterNow);
    $('btnZoomIn').addEventListener('click', () => { if (S.map && !S.mapFailed) S.map.setZoom(clamp(S.map.getZoom() + 1, 6, 20), false); });
    $('btnZoomOut').addEventListener('click', () => { if (S.map && !S.mapFailed) S.map.setZoom(clamp(S.map.getZoom() - 1, 6, 20), false); });

    $('simStart').addEventListener('click', () => startSim(false));
    $('simHomeWork').addEventListener('click', () => startSim(true));
    $('setSimDown').addEventListener('click', () => changeSimSpeed(-10));
    $('setSimUp').addEventListener('click', () => changeSimSpeed(10));
    $('setSimOverspeed').addEventListener('click', simOverspeed);
    $('simBarDown').addEventListener('click', () => changeSimSpeed(-10));
    $('simBarUp').addEventListener('click', () => changeSimSpeed(10));
    $('simBarOver').addEventListener('click', simOverspeed);
    $('simBarStop').addEventListener('click', () => stopSim(false));

    // 📱 폰 → 차 원격 목적지 받기 UI
    $('setRemote').addEventListener('click', toggleRemote);
    $('copyRemote').addEventListener('click', (e) => copyText(remoteAddr(), e.currentTarget));
    $('testRemote').addEventListener('click', remoteSendTest);
    $('editRemote').addEventListener('click', () => {
      const row = $('remoteEditRow');
      row.classList.toggle('hidden');
      if (!row.classList.contains('hidden')) {
        $('remoteChInput').value = S.remoteCh;
        try { $('remoteChInput').focus(); $('remoteChInput').select(); } catch (e) { /* noop */ }
      }
    });
    $('remoteChSave').addEventListener('click', remoteSaveChannel);
    $('remoteChInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); remoteSaveChannel(); } });
    document.addEventListener('visibilitychange', () => {
      if (!S.remoteOn || document.visibilityState !== 'visible') return;
      // 테슬라 브라우저 슬립 후 복귀: 끊긴 SSE 재연결 + 놓친 메시지 따라잡기
      const r = S.remote;
      if (!r.es || r.es.readyState !== 1) remoteConnect();
      remotePollSoon(0);
    });
    window.addEventListener('online', () => { if (S.remoteOn) { remoteConnect(); remotePollSoon(0); } });

    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); closeParkPanel(); closeChargePanel(); closeWpPanel(); closeUserCamEdit(); } });
  }

  /* ---------------- 시작 ---------------- */
  function init() {
    preloadClips();
    window.__navOnAuthFail = onMapAuthFail;
    initMap();
    initKakao();
    bindUI();
    initRemote();
    tlInit();
    kmInit();
    updateHudSpeed(null);
    updateBottomBar();
    updateStatusLine();
    updateRecenter();
    loadIndex();
    loadMobileBox(); // v60: 이동식·박스형 단속 지점 (cameras/mobile_box.json 1회 fetch · 실패해도 고정식 내비 정상)
    loadHipass();
    loadSzIndex();
    startGeo();
    if (hasUrlDest()) {
      $('startSearch').classList.add('hidden');
      handleUrlParams();
    } else {
      $('startSearch').classList.remove('hidden');
      setTimeout(() => { try { $('ssInput').focus(); } catch (e) { /* noop */ } }, 180);
    }
    setInterval(updateBottomBar, 15000);
    setVoiceVol(S.voiceVol); // v37: 저장된 안내 음량을 슬라이더 UI·GainNode 에 반영
    syncVoiceUI(); // v57: 저장된 음소거 상태(첫 방문 기본 음소거)를 사이드바·설정 UI 에 반영
    window.__nav = S;
    window.__navCam = { play: playCamVoice, limits: CAM_SPD_LIMITS, chime: playCamPassChime, dedup: dedupCameras, dir: extractCamDir, sideTag: camSideTag, icon: camIcon, dirBadge: updateCamDirBadge, proj: projectToLine, mobileTag: camMobileTag, mobileKind: camMobileKind, isWarn: isWarnCam, levelTag: camLevelTag, levelConflict: camLevelConflict, onOverpassAt: onOverpassAt, isOverpassManeuver: isOverpassManeuver, rampZone: inRampZone }; // v37 진단용 · v40 통과 차임 · v48 60m 중복 병합 · v56 방향 라벨/반대 차선 · v57 박스형/고가 층 구분/램프 보호
    window.__navWp = { get list() { return WP_LIST; }, max: WP_MAX, markers: () => S.wpMarkers.length, drawMarkers: drawWaypointMarkers, render: renderWaypoints, kmUrl: kmDirectionsUrl, parseKakao: parseKakaoRoute, parseOsrm: parseRoute, remaining: remainingWaypoints, apply: applyWaypoints, addPlace: wpAddPlace, clearFloat: wpClearFloatAction, paintArrows: paintRouteArrows, layoutArrows: layoutRouteArrows }; // v52 경유지·화살표 진단·검증용
    window.__nav57 = { updateTurnCard, setPosition, buildTurnList, turnEffective: turnEffectiveProgress, resetTurnAdv: resetTurnAdvance, updateTurnAdvance, setView3d, toggleVoice, setSidebarCollapsed, wpClearFloat: wpClearFloatAction, drivingZoom, carPivot: CAR_PIVOT, inRampZone }; // v57 진단·검증용
    window.__nav58 = { overpassKind: overpassArrowKind, arrowSvg: TURN_ARROW_SVG, describe: describeManeuver, buildTurnSvg: buildTurnSvg, buildOverpassSvg: buildOverpassSvg, shortBlockText: shortBlockText, updateTurnCard: updateTurnCard, continueNoWp: continueToDestWithoutWaypoints, restoreBase: restoreBaseRoute, wpDestKey: wpDestKey, clearFloat: wpClearFloatAction, get origRoute() { return S.origRoute; } }; // v58 진단·검증용
    window.__nav59 = { version: 59, overpassKind: overpassArrowKind, arrowSvg: TURN_ARROW_SVG, describe: describeManeuver, buildTurnSvg: buildTurnSvg, buildOverpassSvg: buildOverpassSvg, overpassIconBody: overpassIconBody, overpassIconSvg: overpassIconSvg, shortBlockText: shortBlockText, updateTurnCard: updateTurnCard, setTurnArrow: setTurnArrow, setTurnDiagram: setTurnDiagram, continueNoWp: continueToDestWithoutWaypoints, restoreBase: restoreBaseRoute, wpDestKey: wpDestKey, clearFloat: wpClearFloatAction }; // v59 진단·검증용
    window.__nav60 = { version: 60, loadMobile: loadMobileBox, mobile: () => S.mobileCams, mobileIndex: () => S.mobileIndex, mobileKind: camMobileKind, camTuple: camTuple, camIcon: camIcon, isWarn: isWarnCam, dedup: dedupCameras, updateCameraHud: updateCameraHud, loadRouteCameras: loadRouteCameras, renderInfo: renderInfo, renderMapCameras: renderMapCameras }; // v60 이동식·박스형 진단·검증용
    window.__nav61 = { version: 61, key: USER_CAM_KEY, lims: USER_CAM_LIMS, add: userCamAdd, openEdit: openUserCamEdit, closeEdit: closeUserCamEdit, setLim: setUserCamLim, del: deleteUserCam, refresh: refreshUserCams, load: loadUserCams, save: saveUserCams, autoCloseMs: USER_CAM_AUTO_CLOSE_MS, saveCloseMs: USER_CAM_SAVE_CLOSE_MS, get list() { return S.userCams; }, get editId() { return S.userCamEdit.id; } }; // v61 사용자 등록 카메라 진단·검증용
    window.__nav62 = { version: 62, key: USER_CAM_KEY, speeds: USER_CAM_SPEEDS, lims: USER_CAM_LIMS, add: userCamAdd, openEdit: openUserCamEdit, closeEdit: closeUserCamEdit, setLim: setUserCamLim, del: deleteUserCam, refresh: refreshUserCams, load: loadUserCams, save: saveUserCams, autoCloseMs: USER_CAM_AUTO_CLOSE_MS, saveCloseMs: USER_CAM_SAVE_CLOSE_MS, get list() { return S.userCams; }, get editId() { return S.userCamEdit.id; } }; // v62 세로 스택(30·50·60·100) 진단·검증용
    window.__nav63 = { version: 63, key: USER_CAM_KEY, speeds: USER_CAM_SPEEDS, lims: USER_CAM_LIMS, add: userCamAdd, openEdit: openUserCamEdit, closeEdit: closeUserCamEdit, setLim: setUserCamLim, del: deleteUserCam, refresh: refreshUserCams, load: loadUserCams, save: saveUserCams, autoCloseMs: USER_CAM_AUTO_CLOSE_MS, saveCloseMs: USER_CAM_SAVE_CLOSE_MS, get list() { return S.userCams; }, get editId() { return S.userCamEdit.id; } }; // v63 스택 열림 시 > 버튼 숨김 진단·검증용
    window.__nav64 = { version: 64, key: USER_CAM_KEY, speeds: USER_CAM_SPEEDS, lims: USER_CAM_LIMS, add: userCamAdd, openEdit: openUserCamEdit, closeEdit: closeUserCamEdit, setLim: setUserCamLim, del: deleteUserCam, refresh: refreshUserCams, load: loadUserCams, save: saveUserCams, autoCloseMs: USER_CAM_AUTO_CLOSE_MS, saveCloseMs: USER_CAM_SAVE_CLOSE_MS, get list() { return S.userCams; }, get editId() { return S.userCamEdit.id; } }; // v64 세로 스택 확대(96px 폭 · 과속 배지 아래까지 · 56~92px) 진단·검증용
    window.__navSz = { buildSchoolZones: buildSchoolZones, findSchoolZone: findSchoolZone, updateSchoolZoneHud: updateSchoolZoneHud, drawSchoolZoneLines: drawSchoolZoneLines, clearSchoolZoneLines: clearSchoolZoneLines }; // v47 진단·검증용
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
