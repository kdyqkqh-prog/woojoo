# 제로 웹내비 (테슬라 웹브라우저용 내비게이션)

라이브 URL: https://kdyqkqh-prog.github.io/woojoo/nav/

- 테슬라 가로 큰 화면에 맞춘 다크 UI (모바일 세로에서도 동작).
- 지도: **네이버 지도 JS API v3** (NCP Maps Web Dynamic Map, `ncpKeyId`)
  - 스크립트: `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=...`
  - 실시간 교통 레이어(`naver.maps.TrafficLayer`)를 설정 드로어의 `🚦 실시간 교통 표시` ON/OFF 로 제어(기본 OFF · v45: 사이드바 `교통` 버튼 제거)
  - 인증 실패 시 `window.navermap_authFailure` 콜백이 상태바·화면 오류 카드로 안내 (흰 화면 방지)
  - 클로즈업 주행 줌: 네이버 지도 줌 18(≤60km/h) ~ 17(고속), 내 차는 화면 하단 67.5% 위치
- 음성 안내 규칙(v37): 출발은 **"목적지까지 N분 소요됩니다."** 를 100% 내장 MP3 조각으로 조합 재생(`nav/audio/eta/prefix.mp3` → `m_N.mp3`(60분 이상은 `h_H` + `m_M`) → `suffix.mp3`, ko-kr-assistant-3 · 전부 1.15배속). **단속 멘트(v37)**: **"전방에 N킬로미터 과속/구간 단속입니다."** — `nav/audio/cam/prefix.mp3`(`전방에`) → `spd_XX.mp3`(`30킬로미터`~`120킬로미터`, 10단위 10개) → `suffix_speed.mp3`/`suffix_section.mp3` 를 P1 최우선으로 WebAudio 연속 예약 재생(무간격). 제한속도가 30~120 중 10단위에 **정확히** 해당할 때만 이 조합을 쓰고, 그 외(20·25 등)·디코딩 실패 시에는 기존 `cam_speed.mp3`/`cam_section.mp3` 로 폴백한다(가장 가까운 10단위로 매칭하지 않음). **갈림길 안내(v37 · v40)**: OSRM `maneuver.type` 이 `fork`·`on ramp`·`off ramp` 이고 modifier 가 left 계열이면 `fork_left.mp3`("갈림길에서 왼쪽 방향입니다."), right 계열이면 `fork_right.mp3`("갈림길에서 오른쪽 방향입니다."). **v40**: 갈림길 안내는 **교차로 80m 이내(`near`)에서 딱 1회(P2)만** 재생하고, `500m`·`150m` 사전 안내에서는 무발화한다(v38 의 `30m` 재안내 단계도 제거 — 임계값은 모든 회전 `500 / 150 / 80m`, `next.idx:th` 키로 1회만). **회전 안내 타이밍(v37)**: `500m / 150m` 은 사전 안내(거리 문구, ko TTS 가 있을 때만), **"잠시 후 …" 멘트는 교차로 80m 이내**에서만 — 그래서 사전 단계에서는 `left/right` 등 "잠시 후" 클립이 재생되지 않고(테슬라 등 ko TTS 없는 기기에서는 조용), 80m 에 임박 클립이 P2 로 나온다. `start.mp3`·speechSynthesis 는 출발 멘트에 사용하지 않음(테슬라 리눅스 크로미움에 한글 TTS 없음). **v36 무간격 재생**: 조각 3~4개를 `fetch` → `AudioContext.decodeAudioData` 로 전부 미리 디코딩한 뒤 WebAudio 시간축에 `src.start(t)` 로 연속 예약한다(`t0 = currentTime + 0.02`, 다음 조각 `t += duration − 0.03`). v35 의 `HTMLAudioElement` `src` 교체·`onended` 체인은 디코딩 실패/미언락 시 폴백으로만 쓴다. ETA 67조각은 앞 15ms / 뒤 35ms 무음 여유만 남기도록 `-40dB` 기준으로 다시 트림(2026-12-28 v36). 멘트는 끝까지 재생(재생 중 겹치는 첫 회전 안내는 생략). 전체 안내 MP3 13클립+ETA 67조각 모두 `atempo=1.15`(음정 유지, 24kHz 모노 48kbps) · 과속/단속(P1) · 큰 방향 전환(좌·우회전, 유턴, 회전교차로, 진입로·출구, 갈림길, 합류) · 도착만 P2/P3로 안내. `계속 직진`·도로명 변경은 음성 생략(화면 유지). `slight left/right` 완만한 커브는 P4 — 아무 음성도 없고 직전 안내 후 3초 이상 조용할 때만. 상가명 등 동적 문장은 `speechSynthesis`(ko 음성 있을 때만) → 실패/ko 음성 0개/700ms 응답 없음 시 해당 회전의 MP3(`left`·`right`·`uturn`·`roundabout`·`slight_left`·`slight_right`·`straight`)로 자동 폴백.
- 오디오 재생·잠금 해제(v37): 일반 회전·단속·도착 클립은 **단일 공용 `Audio` 엘리먼트(`S.audioEl`) 하나만** 쓰고 `src`를 바꿔 재생한다(재생 전 `pause()` + `currentTime=0` + 이전 리스너 제거 → 두 MP3가 동시에 재생될 수 없음). ETA 출발 멘트만 WebAudio 예약 노드(`S.activeNodes`)로 재생하며, 새 안내가 끼어들면 `playClip()`·`speak()`·`stopVoice()` 가 `stopActiveNodes()` 로 즉시 `.stop()` 해 겹침 0 을 유지한다. 첫 사용자 터치는 `AudioContext` 무음 1샘플 버퍼(`createBuffer(1,1,22050)`) 1회 재생만으로 언락하며 **MP3 파일 `.play()` 는 절대 호출하지 않는다**(v32 의 13개 클립 동시 무음 play() 가 테슬라에서 전 멘트 겹침 재생을 일으킨 버그 수정). `playClip()` 실패(NotAllowedError 등)는 `S.lastAudioErr`(`window.__nav.lastAudioErr`)에 기록하고, 자동재생 차단 시 토스트 `🔊 소리를 켜려면 화면을 한 번 터치하세요` 1회 표시. 설정 드로어에 `🔊 음성 테스트` 버튼(right.mp3 재생 + `재생 완료!` / 실패 사유 한 줄). ETA 예약 계획은 `window.__nav.etaPlan`, 단속 예약 계획은 `window.__nav.camPlan`(`[{name,start,dur}]`)으로 확인. **안내 음량(v37)**: 설정 드로어 → `🔊 음성 안내` 카드의 `🔈 안내 음량` 슬라이더(0~100%, 5% 간격, 기본 100%) — `localStorage`(`nav_voice_vol_v1`)에 저장. `playClip` 은 `audioEl.volume = voiceVol/100`, WebAudio 연속 예약(ETA·단속)은 마스터 `GainNode`(`S.masterGain`, `gain.value = voiceVol/100`)를 거쳐 `ctx.destination` 으로 연결되며 슬라이더 변경이 실시간 반영된다. `🔊 음성 테스트` 버튼도 현재 설정 음량으로 재생한다.
- 교차로 카운트 안내: OSRM `steps=true` 의 `intersections` 로 "앞에 N개 지나 M번째 길에서 우회전" 을 계산. (v39: 카카오 길찾기 경로에서는 guides 에 교차로 카운트 데이터가 없어 항상 "앞 …" 표시) **v45**: "N번째 블록" 카운트는 **목표 회전/도착 지점 100m 이내 + 같은 방향(좌회전이면 왼쪽, 우회전이면 오른쪽) 갈림길만** 센다(`OSRM intersections[].bearings/entry/out` 으로 좌/우 판정). 예: 목표 우회전이 200m 앞이고 50m 앞 같은 방향 우회전 갈림길이 있으면(목표와 150m 차) 세지 않고 일반 "앞 우회전" · 빨간 ✕ 없음. 100m 이내 같은 방향 갈림길이 있을 때만 "N번째 블록" + 교차로 SVG 빨간 ✕. 카운트 없음 표시는 v45 부터 "바로 앞"이 아니라 **"앞 좌회전"**.
- **합류 지점 안내(v45)**: OSRM `maneuver.type === 'merge'` 또는 카카오 `guides.type === 86`(분기 후 합류 → `type: 'merge'`)이면 `nav/audio/merge/m_100.mp3`("100미터 앞, 합류 지점입니다.") 를 **100m(P2)** 에 딱 1회만 `S.audioEl`(단일 Audio · 안내 음량 슬라이더 연동)로 재생한다(최종 지시 — 300m 안내·m_300.mp3 제거, 200m·50m 무음). 턴 카드 메인은 **"100m 후 합류"**(남은 거리 기준), 목록 행은 `<b>100m</b> 후 합류`. mp3 는 ko-kr-assistant-3 · 1.15배속 · loudnorm(-18.5,TP-1.5) · 24kHz 모노 48kbps · -40dB 트림(앞 15ms/뒤 35ms) — `process_merge_v45.py`.
- **v45**: 좌상단 턴 카드 방향 화살표(`#turnArrow`)를 남은 거리 숫자(`.turn-dist` 45px)와 같은 44×44px 로 확대(`.tc-head align-items: center`, `svg` 100%). "바로 앞" 문구는 "앞"으로 통일(카드·목록·음성). 왼쪽 사이드바는 `소리 → 내 위치 → 전체 → 설정` 순서(교통 버튼 제거 · 설정 드로어 ONLY), 우측 플로팅 바는 `진행↑ / + / −` 3개(내 위치 버튼은 사이드바 `#btnMyLoc` 로 이동 — 추종 ON 시 파란 `.on`).
- 코너 1층 상가명: 각 회전 지점 반경 45m의 1층 상가를 **카카오 Places `categorySearch`**
  (CS2 편의점·CE7 카페·FD6 음식점·PM9 약국·BK9 은행·HP8 병원·MT1 대형마트, 거리순)로 먼저 조회하고,
  실패/0건일 때만 OpenStreetMap Overpass API(대체 maps.mail.ru) → Photon 역지오코딩 순으로 폴백해
  턴 카드 부제·음성에 "스타벅스 앞 우회전" / "컴포즈커피 코너 좌회전" 처럼 표시. 없거나 실패하면 도로명으로 표시.
  (조회 실패는 조용히 무시, 세션 메모리 캐시)
- 목적지 검색 자동완성: **카카오 Places `keywordSearch`**(내 위치 기준 정확도순, 180ms 디바운스) 최우선,
  0건/실패/미로드 시에만 기존 Photon/Nominatim 폴백. 결과에 장소명 + 도로명/지번주소 + 거리 표시.
  카카오 SDK: `https://dapi.kakao.com/v2/maps/sdk.js?appkey=…&libraries=services&autoload=false` (JavaScript 키, 도메인 `https://kdyqkqh-prog.github.io`)
- UI 폰트: IBM Plex Sans KR(Google Fonts CDN, 400/500/600/700) · 굵기는 500/600 중심(턴 거리 숫자·단속 배너 거리·도착시각 등 핵심 숫자는 700 — IBM Plex Sans KR 최대 굵기가 700이라 800은 쓰지 않음).
- 경로선: 흰 외곽선 18px + 네비 블루 본선 14px(지나간 구간은 차콜 14px). 앞으로 갈 파란선 위에 진행 방향 흰색 화살촉(화면 66px 간격: 줌 18·위도 35.3에서 약 32m, 최대 40개)을 경로 방향에 맞춰 회전 배치.
- 차선 안내: OSRM `steps[].intersections[].lanes`가 회전 지점 교차로에 실제로 있을 때만 턴 카드 아래 다크 알약으로 표시(`valid:true` 흰색 / `valid:false` 반투명 회색). 데이터가 없으면 완전 숨김.
- 좌상단 HUD(v33): 턴 카드 **195px**(320→195, 면적 약 1/4), 남은 거리 숫자 45px(small 22px), 상가명/안내(`.turn-main`) 11px·line-height 1.25 2줄(초과 시 10px)·글자색 `#a9b5c6`(v34: 교차로 박스의 `.tl-txt span` '3번째 블록 좌회전'과 동일). (v34: 위아래 여유 — 카드 padding-top 12px, `.turn-dist` margin-bottom 4px, `.tc-head` padding-bottom 6px) 아래 가로 중앙에 티맵식 세로형 단속 표지판 배지(원 70px · 제한속도 34px/3자리 28px · 거리 알약 16px) — 흰 원(빨간 테두리 7px, 안쪽 위 카메라 아이콘 + 가운데 제한속도 숫자) 아래 빨간 거리 알약이 살짝 겹쳐 붙고, 구간단속(`type 2`)만 표지판 오른쪽 다크 카드(평균속도 / 남은시간)가 붙는다. 턴 카드 화살표는 유니코드(`↰↱↖↗↶◎↻`) 대신 인라인 SVG(`straight·left·right·slight_left·slight_right·uturn·roundabout·arrive`)로 렌더한다(테슬라 리눅스 크로미움에서 `□` tofu 방지). 과속 단속 문구는 표시하지 않으며, 속도 초과 시 전체 화면 빨간 테두리로 알린다(v41: 중앙 상단 속도초과 카드는 제거, 빨간 테두리·경고 음성은 유지).
- 슬림 레이아웃(v36): 왼쪽 사이드바 52px(모바일 42px) · 우측 컨트롤 바 38px(모바일 34px, 내부 버튼 32/30px) · 하단 상태바 42px(모바일 36px) · 도로명 알약 높이 30px. 사이드바를 접으면(`body.sb-collapsed`) 펼치기 버튼(`#btnExpand`/`.sb-expand`, 42×46)이 **왼쪽 세로 중앙**(`left: 6px; top: 50%; transform: translateY(-50%)`)에 떠서 위쪽 턴 카드·아래 상태바와 겹치지 않는다. 토스트는 하단 중앙(`bottom: 96px`, 도로명 알약 위)으로 내려 턴 카드를 가리지 않는다. 우측 하단 상태 알약(`카메라 N대 · 기준일 · 지도 표시 · GPS 추적 중`)은 화면에서 숨김 — 데이터 정보는 설정 → `i 데이터` 탭에 그대로.
- ⭐ 즐겨찾기: 왼쪽 사이드바 `우리집`은 고정, 그 아래 `즐겨찾기` 버튼으로 플로팅 패널 펼치기/접기(기본 접힘). `localStorage` 키 `nav_favorites_v1`에 `[{id,name,sub,lat,lng}]` 저장(초기 기본값: 원타워 1개). 항목 클릭 시 바로 길안내, `▲/▼` 순서 이동, `✕` 삭제, `＋ 즐겨찾기 추가`는 카카오 Places 자동완성 검색 → 장소 선택 → 짧은 이름(기본값 장소명) → 저장. 첫 화면(`🚗 어디로 갈까요?`)은 검색창만 두고 우리집 칩은 없다(우리집은 왼쪽 사이드바 버튼).
- ⚡ 충전소: 왼쪽 사이드바 `충전소` 버튼 → `#chargePanel` 2단. 위 `가장 가까운 슈퍼차저`(빨간 ⚡ 배지, 카카오 키워드 `테슬라 슈퍼차저`/`슈퍼차저` 거리순 전국 검색 상위 1~3곳), 아래 `주변 전기차 충전소`(틸 🔌 배지, 카카오 키워드 `전기차 충전소` 반경 5km 거리순 최대 8곳, 슈퍼차저 중복 제외). 항목 탭 시 바로 안내, 즐겨찾기·주차장 패널과 상호 배타.
- 전국 무인단속 카메라: 공공데이터포털 「전국무인교통단속카메라표준데이터」 + OpenStreetMap 보충.
- **단속카메라 통과 차임(v40)**: HUD 가 추적하던 과속/신호·과속/구간 단속카메라를 진행거리가 지나가면(`S.progress > cam.rdist`) 깔끔한 2음 상승 사인 차임 **"띵동!"**(E5 659.25Hz → G5 783.99Hz, 각 ~0.16/0.2초, 총 ~0.35초, WebAudio `OscillatorNode` + 지수 감쇠, `S.masterGain` 경유 → 설정 음량 슬라이더 연동)을 1회 재생한다. 카메라 키(`Math.round(rdist)_lim_type`)는 1회성 `S.ann.camPass` Set 에 기록해 중복 재생하지 않는다. `window.__navCam.chime`(수동 재생) · `window.__navCam.lastPass` · `S.chimeCount` · `S.camPassLog` 로 확인할 수 있다.
- 아이폰 단축어: `?q=목적지명` / `?lat=위도&lng=경도&name=표시명` / 앱 내 "단축어" 패널에 템플릿·3단계 안내.
- 시뮬레이션·과속 테스트 모드: 설정 패널에서 시작. **v41: `제한속도 50km/h 이하는 +7%`, 그 초과는 `+5km/h`**를 넘으면 전체 화면 빨간 테두리·과속 경고 음성이 켜지고, 그 이하로 내려오면 즉시 해제된다(30→32.1 · 40→42.8 · 50→53.5 · 60→65 · 70→75 · 80→85 · 100→105 · 110→115; 예: 50 제한은 53km/h 이하 꺼짐·54km/h 이상 켜짐, 60 제한은 65km/h 이하 꺼짐·66km/h 이상 켜짐, 100 제한은 105km/h 이하 꺼짐·106km/h 이상 켜짐). 중앙 상단 속도초과 카드는 표시하지 않는다. **v45: 단속 멘트(전방에 N킬로미터 과속/구간 단속입니다)는 카메라 250m·100m 두 번만** 발화한다(기존 500/150/40 교체 · 통과 차임과 과속 빨간 테두리 기준은 유지).

## 카메라 데이터

| 항목 | 내용 |
| --- | --- |
| 원천 1 | 전국무인교통단속카메라표준데이터 (공공데이터포털 15028200, 경찰청·지방자치단체, https://www.data.go.kr/data/15028200/standard.do) |
| 원천 1 기준일 | 포털 수정일 2026-12-09 · 레코드별 데이터기준일자 2021-09-24 ~ 2026-11-24 |
| 원천 1 원본 행 | 44,933행 (좌표 이상 1행 제외 → 44,932행 사용) |
| 원천 2 | OpenStreetMap `highway=speed_camera` (Overpass API, 2026-12-28 조회, 739개 중 공식 데이터와 30m 밖인 353개만 보충) |
| 병합 | 30m 이내 중복 병합(제한속도는 가장 낮은 유효값 보존, 중복 대수 기록) → **36,736곳** |
| 유형 분류 | 0 속도 단속(단속구분 1) · 1 신호·과속 단속(단속구분 2) · 2 구간단속(단속구분 99+구간정보) · 3 기타(주정차·전용차로 등) · 4 OSM 보충 |
| 속도 경고 대상 | 제한속도 값이 있는 유형 0·1·2·4 = 26,817곳 (제한속도 0/미입력 8,918곳은 지도 표시만) |

> 원천의 「단속구분」 코드 정의는 공개되어 있지 않아 유형 분류는 데이터 패턴(제한속도·구간정보 유무)에 기반한 자체 해석입니다. 실제 단속 내용은 현장 표지판과 관리기관이 기준입니다.

### 타일 구조

- 0.2° 격자 타일: `cameras/{latIndex}_{lngIndex}.json` — 예: 위도 35.3 / 경도 129.0 → `176_645.json`
- 각 항목: `[lat, lng, 제한속도(0=없음), 유형(0~4), 중복대수, 장소명(유형 3은 생략)]`
- `cameras/index.json`: 전체 개수·유형 분포·출처·타일 목록 (초기 로딩)
- 지도는 현재 보이는 타일만, 경로 안내는 경로 경계 상자의 타일만 불러옵니다.

### 데이터 갱신 방법

공공데이터포털 화면의 "다운로드 → JSON" 이 쓰는 경로를 그대로 사용합니다(키 불필요).

1. `https://www.data.go.kr/download/columList.json?pk=15028200&ext=JSON` 로 `totalCount`·`tableVO.colNmList`·`tableVO.svcTableNm` 확인
2. `https://www.data.go.kr/download/standard.json?publicDataPk=15028200&totalCount=...&svcTableNm=...&perPage=10000&page=N&colNmList=...` 를 N=1..ceil(total/10000) 로 호출
3. 30m 클러스터링 → 0.2° 타일 + `index.json` 생성

## 🚦 실시간 신호등 (가로형 배지 · 남은 초)

- 원천: 공공데이터포털 15157604 「행정안전부 한국지역정보개발원_(전국 통합데이터) 교통안전 신호등 실시간 정보」 (`https://apis.data.go.kr/B551982/rti/tl_drct_info`).
- **인증키는 코드·저장소에 넣지 않는다.** 내비 `설정` 드로어의 `🚦 실시간 신호등` 카드 입력칸에 넣으면 그 기기의 `localStorage`(`nav_tl_key_v1`)에만 저장된다. URL 뒤에 `?tlkey=인증키`를 한 번 붙여 열면 자동 저장 후 주소에서 제거된다. 키가 없으면 API 호출 없이 배지가 꺼져 있다.
- 교차로 정적 목록: `signals/index.json` → `signals/ulsan.json` (울산광역시 실시간 398곳, `id·name·lat·lng·page`). 실시간 값이 다른 지역에도 열리면 여기에 파일을 추가한다(현재 서울·제주는 실시간 값 0건).
- 동작: 현재 위치/경로에서 **전방 400m 이내** 교차로에 접근하면 우측 상단 가로형 신호등 배지(빨강 `stop-And-Remain` · 노랑 `clearance` · 초록 `Movement-Allowed` + 남은 초 + 교차로명)를 표시하고, 통과하면 자동으로 숨긴다.
- 조회: `tl_drct_info?stdgCd=<지역코드>&pageNo=<정렬 인덱스>&numOfRows=1&type=json`(약 2.3KB) → 응답 `crsrdId`가 대상과 다르면 1페이지(1000행) 전체 조회로 폴백해 페이지 맵을 재구성. 같은 교차로는 3초 이상 간격으로만 조회(일 5,000회 쿼터 보호)하고, 표시 초는 응답값(실측상 `RmndCs`는 **밀리초**)을 로컬 타이머로 1초씩 보간한다.
- 방향 접두어(북 `nt`·동 `et`·남 `st`·서 `wt`·대각선)는 차량 진행 방위와 가장 가까운 방향의 직진(`Stsg`)을 우선 쓰고 없으면 좌회전(`Ltsg`)을 쓴다. 실제 신호등과의 방향 대응은 현장 확인이 필요하다(참고용).

## 🚗 실시간 카카오 길찾기 (v39)

- 원천: 카카오모빌리티 **자동차 길찾기 API** (`GET https://apis-navi.kakaomobility.com/v1/directions?origin=경도,위도&destination=경도,위도&priority=RECOMMEND&road_details=true`, 헤더 `Authorization: KakaoAK <REST API 키>`). 실시간 교통을 반영한 경로 거리·소요시간(`summary.distance`·`summary.duration` 초)·통행료(`summary.fare.toll`)를 받는다.
- **키는 코드·저장소에 넣지 않는다.** 내비 `설정` 드로어의 `🚗 실시간 카카오 길찾기` 카드 입력칸에 넣으면 그 기기의 `localStorage`(`nav_km_key_v1`)에만 저장된다. URL 뒤에 `?kmkey=키`를 한 번 붙여 열면 자동 저장 후 주소에서 제거(`history.replaceState`). 키가 없으면 `키 없음 · OSRM 무료 길찾기 사용` 상태로 OSRM 만 쓴다.
- 키가 없거나 카카오 API 오류(HTTP 오류·`result_code≠0`·타임아웃 12초)면 기존 OSRM 길찾기로 자동 폴백한다. 현재 경로 출처는 `route.routeSource` / `window.__nav.routeSource` (`'kakao' | 'osrm'`).
- 변환(`parseKakaoRoute`): `sections[].roads[].vertexes`(`[lng,lat,…]`)의 인접 중복을 제거해 연결 → `line`/`cum`; `sections[].guides[]` → `maneuvers`(`kakaoType`·`kakaoGuidance`·`kakaoName` 보존, `road` 는 `roads[guide.road_index].name` → 없으면 `guide.name`).
- guides.type 매핑: `1` 좌회전 · `2` 우회전 · `3` 유턴 · `5` 왼쪽 갈림길 · `6` 오른쪽 갈림길 · `7~9`/`42~44` 출구(off ramp) · `10~12`/`45~47`/`48·49` 입구(on ramp) · `14~17` 고가·지하차도 진입/옆길(문구나 경로 굴절이 분명할 때만 갈림길, 아니면 직진) · `18·19` 왼쪽/오른쪽 1~2시 방향(완만한 갈림길) · `20~22` 우회전 · `23` 유턴 · `24~26` 좌회전 · `27·28` 왼쪽 10~11시 방향(완만한 갈림길) · `29` 직진 · `30~41`/`70~81` 회전교차로 · `82·83` 왼쪽/오른쪽 직진(완만한 갈림길) · `84·85` 톨게이트/원톨링 · `86` 합류 구간(`type: 'merge'` · v45) · `100` 출발지(제외) · `101` 도착(arrive) · `1000`/`102` 경유지 · `300`/`301` 톨게이트/휴게소.
- **Y자 갈림길 표시(v39)**: `fork`·`on ramp`·`off ramp` 안내면 좌상단 `#turnArrow` 가 `fork_left`/`fork_right` Y자 분기 화살표로 바뀌고, 턴 카드 교차로 미니 SVG(`.tc-svg`)가 Y자 갈림길을 그린다 — **진행할 가지는 밝은 흰색 본선 + 노란 글로우·화살촉**, **반대 가지는 어두운 반투명 회색**. (`#turnSvg svg[data-kind="fork-right|fork-left"]`)
- 카카오 `guides.guidance`(예: "남양산IC 구포 방면 우회전", "부산 대구 방면 오른쪽 방향")는 턴 카드 `.turn-main` 에 표시한다("방면으로" → "방면" 축약 · 22자 초과 시 10px 2줄 clamp 그대로). 코너 상가명이 잡히면 상가명이 `.turn-main`, guidance 가 `.turn-sub` 에 함께 표시된다. "우회전"·"12시 방향" 처럼 중복되는 짧은 문구는 표시하지 않는다.

## 한계
- 실시간 교통상황은 네이버 지도 교통 레이어로 표시. 실시간 신호등은 인증키가 저장된 기기에서만, 실시간 값이 있는 울산광역시 교차로에서만 표시(서울·제주는 지금 값 없음, 부산·양산 등은 미제공).
- 카카오 길찾기 경로는 guides 에 차선(lanes)·교차로 카운트가 없어 차선 안내 바가 표시되지 않고, 교차로 카운트는 "앞 …"으로 표기된다. (v45: `guides.type 86` 은 `merge` 로 매핑되어 합류 100m 음성·"N m 후 합류" 카드가 나온다.) 경로선은 기존 파란 경로선 그대로(교통 상태별 색상 없음).
- 카카오 길찾기 키가 없거나 API 가 실패(쿼터 초과·키 오류·통신 오류)하면 OSRM 경로로 자동 폴백하며, 이 경우 소요시간은 실시간 교통이 반영되지 않은 OSRM 값이다.
- 실시간 신호등 잔여시간은 신호제어기 값으로 참고용이며 실제 점등과 다를 수 있음.
- 코너 1층 상가명은 OpenStreetMap 등록 이름 기준이라 실제와 다르거나 누락될 수 있음.
- 실시간 이동식(암행) 단속 위치 없음.
- 데이터 기준일 이후 신규 설치 카메라 미반영 가능.
- 구간단속은 시점·종점 위치만 표시하며 평균속도 계산은 하지 않음.
- 위치·제한속도는 공개자료 기준으로 현장과 다를 수 있음 — 참고용.
