# 제로 웹내비 (테슬라 웹브라우저용 내비게이션)

라이브 URL: https://kdyqkqh-prog.github.io/woojoo/nav/

- 테슬라 가로 큰 화면에 맞춘 다크 UI (모바일 세로에서도 동작).
- 지도: **네이버 지도 JS API v3** (NCP Maps Web Dynamic Map, `ncpKeyId`)
  - 스크립트: `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=...`
  - 실시간 교통 레이어(`naver.maps.TrafficLayer`)를 사이드바 `교통` 버튼으로 ON/OFF (기본 ON)
  - 인증 실패 시 `window.navermap_authFailure` 콜백이 상태바·화면 오류 카드로 안내 (흰 화면 방지)
  - 클로즈업 주행 줌: 네이버 지도 줌 18(≤60km/h) ~ 17(고속), 내 차는 화면 하단 67.5% 위치
- 교차로 카운트 안내: OSRM `steps=true` 의 `intersections` 로 "앞에 N개 지나 M번째 길에서 우회전" 을 계산.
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
- 좌상단 HUD: 턴 카드 + 단속카메라 배너가 같은 폭(400px)으로 세로 스택, 속도 초과 라벨(노란 글씨 #ffe600)은 화면 중앙 상단.
- ⭐ 즐겨찾기: 왼쪽 사이드바 `우리집`은 고정, 그 아래 `즐겨찾기` 버튼으로 플로팅 패널 펼치기/접기(기본 접힘). `localStorage` 키 `nav_favorites_v1`에 `[{id,name,sub,lat,lng}]` 저장(초기 기본값: 원타워 1개). 항목 클릭 시 바로 길안내, `▲/▼` 순서 이동, `✕` 삭제, `＋ 즐겨찾기 추가`는 카카오 Places 자동완성 검색 → 장소 선택 → 짧은 이름(기본값 장소명) → 저장. 첫 화면 검색창 아래에는 `🏠 우리집`만 표시.
- 전국 무인단속 카메라: 공공데이터포털 「전국무인교통단속카메라표준데이터」 + OpenStreetMap 보충.
- 아이폰 단축어: `?q=목적지명` / `?lat=위도&lng=경도&name=표시명` / 앱 내 "단축어" 패널에 템플릿·3단계 안내.
- 시뮬레이션·과속 테스트 모드: 설정 패널에서 시작. 제한속도 초과 시 전체 화면 빨간 테두리.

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

## 한계

- 실시간 교통상황은 네이버 지도 교통 레이어로 표시(신호등 잔여시간 없음).
- 코너 1층 상가명은 OpenStreetMap 등록 이름 기준이라 실제와 다르거나 누락될 수 있음.
- 실시간 이동식(암행) 단속 위치 없음.
- 데이터 기준일 이후 신규 설치 카메라 미반영 가능.
- 구간단속은 시점·종점 위치만 표시하며 평균속도 계산은 하지 않음.
- 위치·제한속도는 공개자료 기준으로 현장과 다를 수 있음 — 참고용.
