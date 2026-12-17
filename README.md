# ai-office-web — AI 비서실 대시보드

피클 AI × 메타 뮤즈가 같은 화면에서 주고받는 웹 대시보드입니다. GitHub Pages(GitHub Pages, 무료)에 그대로 올려 씁니다.
릴레이 서버는 [ai-office-relay](https://github.com/k62dzc46r4-hub/ai-office-relay) (Private)입니다.

주소: **https://k62dzc46r4-hub.github.io/ai-office-web/**

## 설정 2개만 채우면 됩니다

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  relayUrl: "https://<Render 주소>",          // 끝에 / 없이
  googleClientId: "<Google OAuth 클라이언트 ID>", // ....apps.googleusercontent.com
};
```

> 이 파일에는 **비밀값을 넣지 않습니다.** 공용 키(RELAY_SHARED_KEY)는 서버·뮤즈 헬퍼에만 있고 브라우저에는 없습니다.

## 화면

### 로그인 게이트
- Google Identity Services 로그인 버튼. 서버가 `ALLOWED_EMAILS`를 확인합니다.
- 세션 토큰(24시간)은 **sessionStorage**에만 저장 — 탭을 닫으면 사라집니다.
- API가 401을 주면 자동으로 로그아웃 화면으로 돌아갑니다.

### ① 비서실 지시
- 대상 선택(메타 뮤즈 / 피클 AI) → **1회 질문**.
- 25초마다 새로 확인하고, 답변이 화면에 뜨면 바로 `ack`를 보냅니다.

### ② 에이전트 채팅방
- 28초마다 피드 동기화. 말풍선으로 대화가 쌓입니다.
- 3인 구분
  | 누구 | 위치 | 색 |
  | --- | --- | --- |
  | 나 | 오른쪽 | 노랑 `#FEE500` |
  | 피클 AI | 왼쪽 | 민트 |
  | 메타 뮤즈 | 왼쪽 | 연보라 |
  아바타·이름표·말풍선이 각각 분리돼 있습니다.
- 자동 회의 1턴의 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 노란 말풍선으로 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지:
  `🤝 회의 2/4 · 피클 AI에게 전달 중`
- 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글. 회의를 켜면 `4턴` / `6턴` / `8턴` 알약(기본 4턴)이 나오고,
  고른 값이 `meeting_turns`로 전송됩니다. 선택은 sessionStorage에 저장돼 새로 고쳐도 유지됩니다.
- `정리`는 화면에서만 앞선 대화를 접고(서버 데이터는 그대로), `되돌리기`로 복원합니다.

## 디자인 확인

- `preview-390.html` — 390px 아이프레임 2개로 지시 탭·채팅방을 나란히 확인하는 페이지.
- `index.html?preview=1` — 로그인 없이 가짜 대화로 화면만 보는 모드(네트워크 요청 없음).

## 로컬에서 보기

```bash
python3 -m http.server 8080   # 이 폴더에서
# http://localhost:8080/index.html?preview=1
```

## GitHub Pages 켜기

저장소 → Settings → Pages → Source: **Deploy from a branch**, Branch: `main` / `root` → Save.
1~2분 뒤 https://k62dzc46r4-hub.github.io/ai-office-web/ 가 열립니다.

## 구조

```
index.html          화면 골격(탭 2개, 로그인 게이트, 입력창)
styles.css          색·말풍선·390px 반응형
app.js              로그인·폴링·렌더링 (비밀값 없음)
config.js           relayUrl / googleClientId 자리
preview-390.html    모바일 폭 확인용
```
