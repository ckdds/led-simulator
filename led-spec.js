/* LED 점등 사양 바텀 시트 (공통 파일) — docs/design/led-spec.md
 *
 * 화면에서 할 일
 *   1) 상단 바 버튼 자리: <span data-led-spec-mount></span>  (이 자리가 [LED] 버튼으로 바뀐다. 없으면 버튼을 만들지 않음)
 *   2) <script src="./led-spec.js" defer></script>
 *   (그 밖의 진입점: [data-led-spec-open] 속성이 있는 요소를 누르면 시트가 열린다)
 *
 * 이 파일이 스스로 하는 일: 스타일 주입, <dialog> DOM 생성, 버튼 생성, canvas 그리기, 시계(0.4초 × 8칸),
 * 정지/재생, 뒤로가기(history) 처리, 휴대폰 가로 감시. 페이지 스크립트(변수·함수)에 의존하지 않는다.
 *
 * 공개: window.LedSpec = { open(), close(), isOpen(), _setNow(fn), _patterns }
 *       window.ledsimSheetHistory = { opened(dialog, name) }  (시트 뒤로가기 공통 도우미. 페이지의 다른 시트도 쓴다)
 *   - _setNow(fn): 시계 함수(ms를 돌려주는 함수)를 바꾼다. null이면 performance.now로 되돌림. 시트를 열기 전에 바꿔야 한다
 *     (열 때 t0 = 지금 시각). 열려 있으면 바로 한 번 다시 계산해 그린다.
 *   - _patterns: 사양 행의 읽기 전용 사본. 순서는 시트 안 LED canvas(.led-spec-row__led) 순서와 같다.
 *     각 LED canvas의 data-led에는 지금 그려진 상태(G/R/Y/-)가 들어 있다.
 */
(function () {
  'use strict';

  // ===== 시트 뒤로가기 공통 도우미: window.ledsimSheetHistory (시안 6.2, 13절 확정 3) =====
  // 여러 화면·여러 스크립트가 함께 쓰도록 전역에 한 번만 만든다(이 파일이 두 번 실행돼도 그대로).
  // 페이지 스크립트(thermal.html의 정격·설치 안내 시트)는 시트를 열 때 이 전역을 찾아 opened()를 부른다.
  //
  // 사용법: dialog.showModal() 직후 window.ledsimSheetHistory.opened(dialog, '이름')
  //   - 열 때 history 기록을 하나 넣는다(주소는 그대로). 안드로이드 뒤로가기 한 번 = 맨 위 시트만 닫힘.
  //   - popstate로 기록이 빠지면 그 위에 있던 시트를 닫는다(이때는 history를 다시 건드리지 않음).
  //   - ✕·완료·배경·Esc·CloseWatcher(최신 Chromium이 뒤로가기로 dialog를 직접 닫는 동작) 등 다른 경로로 닫히면
  //     맨 위에서부터 닫힌 시트의 기록을 history.go(−n)으로 한 번에 지운다.
  //   - 시트 아래쪽 기록이 먼저 닫히면(위 시트가 아직 열림) 그 기록을 '닫힘'으로 표시해 두고,
  //     위 시트가 닫히거나 뒤로가기로 그 기록에 오면 함께 지운다.
  //   - 우리가 부른 go(−n)이 끝나기(popstate) 전에 열린 시트는 기다렸다가 기록을 넣는다.
  //     닫힘(dialog.open = false)은 close 이벤트보다 먼저 확인하므로, ✕ 직후 다른 시트를 열어도 기록이 남지 않는다.
  // 기록 모양: history.state = { ledsimSheet: '<이름>:<고유 토큰>' }
  if (!window.ledsimSheetHistory) window.ledsimSheetHistory = createSheetHistory();

  function createSheetHistory() {
    const KEY = 'ledsimSheet';
    const stack = [];        // 우리가 넣은 기록(아래 → 위). 맨 위가 지금 history.state. { token, dialog, dead }
    const queue = [];        // go(−n) 대기 중에 열린 시트. 대기가 끝나면 기록을 넣는다
    const bound = new WeakSet();
    let backPending = false; // 우리가 부른 history.go(−n)의 popstate를 기다리는 중
    let backTimer = 0;

    const gone = (e) => e.dead || !e.dialog.open;

    function currentIndex() {
      const st = history.state;
      const token = st && typeof st === 'object' ? st[KEY] : undefined;
      if (token === undefined) return -1;
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].token === token) return i;
      return -1;
    }

    function push(entry) {
      try {
        history.pushState({ [KEY]: entry.token }, '');
        stack.push(entry);
      } catch (e) {
        // pushState 실패(호출 횟수 제한 등): 뒤로가기 처리 없이 시트만 쓴다
      }
    }

    // 맨 위에서부터 닫힌 시트의 기록을 한 번에 지운다
    function reconcile() {
      if (backPending) return;
      let n = 0;
      while (n < stack.length && gone(stack[stack.length - 1 - n])) n++;
      if (!n) return;
      stack.splice(stack.length - n, n);
      backPending = true;
      // popstate가 오지 않는 예외 상황에서도 다음 동작이 막히지 않게
      backTimer = setTimeout(settle, 1000);
      history.go(-n);
    }

    // 우리가 부른 go(−n)이 끝남: 기다리던 시트의 기록을 넣고, 그 사이 닫힌 것이 있으면 다시 정리
    function settle() {
      backPending = false;
      clearTimeout(backTimer);
      for (const entry of queue.splice(0)) {
        if (entry.dialog.open) push(entry);
      }
      reconcile();
    }

    function closed(dialog) {
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].dialog === dialog) queue.splice(i, 1);
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].dialog === dialog && !stack[i].dead) {
          stack[i].dead = true;
          break;
        }
      }
      reconcile();
    }

    window.addEventListener('popstate', () => {
      if (backPending) {
        settle();
        return;
      }
      // 사용자 뒤로가기(또는 앞으로 가기): 지금 기록보다 위에 있던 시트를 위에서부터 닫는다.
      // stack에서 먼저 빼므로 그 시트의 close 처리는 history를 건드리지 않는다.
      const removed = stack.splice(currentIndex() + 1);
      for (let i = removed.length - 1; i >= 0; i--) {
        if (removed[i].dialog.open) removed[i].dialog.close();
      }
      // 새 맨 위가 이미 닫힌 시트의 기록이면 건너뛴다
      reconcile();
    });

    return {
      // dialog.showModal() 직후 부른다
      opened(dialog, name) {
        if (!bound.has(dialog)) {
          bound.add(dialog);
          // close 이벤트는 비동기로 온다. 그 사이 다시 열렸으면 기록을 그대로 둔다
          dialog.addEventListener('close', () => {
            if (!dialog.open) closed(dialog);
          });
        }
        // 닫힘 처리 전에 다시 열린 경우: 남아 있는 기록을 그대로 쓴다
        if (stack.some((e) => e.dialog === dialog && !e.dead) || queue.some((e) => e.dialog === dialog)) return;
        const entry = {
          token: String(name || 'sheet') + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
          dialog,
          dead: false,
        };
        // 다른 시트가 막 닫혔으면(close 이벤트 전이어도) 그 기록부터 지운 뒤 넣는다
        reconcile();
        if (backPending) queue.push(entry);
        else push(entry);
      },
      // 테스트·디버그용: 지금 쌓인 기록
      _stack() {
        return stack.map((e) => (e.dead ? '(닫힘)' : '') + e.token);
      },
    };
  }

  // 여러 번 실행돼도 한 번만 초기화
  if (window.LedSpec) return;

  // ===== 사양 데이터 (이 표가 사양의 단일 출처. 사양이 바뀌면 여기만 고친다) =====
  const LED_SLOT_MS = 400;   // 한 칸
  const LED_SLOTS = 8;       // 3.2초 = 8칸
  const LED_CYCLE_MS = LED_SLOT_MS * LED_SLOTS;
  // 패턴 문자: G 녹색, R 적색, Y 노란색, - 꺼짐
  const LED_SPEC = [
    { id: 'run', title: '운전 시', items: [
      { name: '정상 운전', desc: '<b>녹색</b> 계속 켜짐', pattern: 'GGGGGGGG' },
      { name: '과전류 · 결상 · 불평형 알람', desc: '<b>적색</b> 0.4초 켜짐 · 0.4초 꺼짐 반복', pattern: 'R-R-R-R-',
        note: '세 알람은 LED 표시가 같아 LED만으로는 구분할 수 없어요' },
      { name: '부족전류', desc: '<b>녹색</b> 0.4초 켜짐 · 0.4초 꺼짐 반복', pattern: 'G-G-G-G-' },
    ]},
    { id: 'trip', title: '트립 시', items: [
      { name: '과전류', desc: '<b>적색</b> 계속 켜짐', pattern: 'RRRRRRRR' },
      { name: '구속', desc: '<b>노란색</b> 계속 켜짐', pattern: 'YYYYYYYY' },
      { group: '결상 · 불평형',
        notes: ['<b>녹색 횟수</b>로 상을 구분해요 (1회 R · 2회 S · 3회 T)', '결상과 불평형은 LED로 구분되지 않아요'],
        items: [
          { name: 'R상', desc: '3.2초마다 <b>녹색 1회</b> · 나머지 적색', pattern: 'GRRRRRRR' },
          { name: 'S상', desc: '3.2초마다 <b>녹색 2회</b> · 나머지 적색', pattern: 'GRGRRRRR' },
          { name: 'T상', desc: '3.2초마다 <b>녹색 3회</b> · 나머지 적색', pattern: 'GRGRGRRR' },
        ]},
      { name: '역상', desc: '<b>적색</b> 0.4초 · <b>녹색</b> 0.4초 번갈아 (꺼짐 없음)', pattern: 'RGRGRGRG' },
    ]},
  ];

  // ===== canvas 전용 색·기하 (시안 5.2·5.4·11절) =====
  // 삼성 인터넷 다크 모드는 canvas 밖의 색(CSS·SVG·이미지)을 바꾸므로 LED·막대는 canvas로만 그린다.
  const LED_COLORS = {
    R: { hi: '#ffb3b3', core: '#ff3b3b', edge: '#c41a1a', glow: 'rgba(255,59,59,0.45)', glowClear: 'rgba(255,59,59,0)' },
    G: { hi: '#b6ffc9', core: '#2fdc5f', edge: '#179a3c', glow: 'rgba(47,220,95,0.45)', glowClear: 'rgba(47,220,95,0)' },
    Y: { hi: '#fff2b0', core: '#ffd21f', edge: '#c99a00', glow: 'rgba(255,210,31,0.45)', glowClear: 'rgba(255,210,31,0)' },
    off: { lens: '#2b3038', rim: '#454c56', shine: 'rgba(255,255,255,0.08)' },
  };
  const BAR_COLORS = { R: '#ff3b3b', G: '#2fdc5f', Y: '#ffd21f', '-': '#2b3038' };
  const BAR = { cellH: 10, gap: 2, markGap: 3, markH: 3, markColor: '#e8ecf1', radius: 2 };
  const LED_GEOM = { size: 44, lensR: 13, glowInnerR: 11, glowR: 22 };
  const LED_GEOM_COMPACT = { size: 40, lensR: 12, glowInnerR: 10, glowR: 20 }; // 폭 < 360
  // 렌즈 하이라이트 중심: 44px 기준 (18, 17) = 중심에서 (−4, −5)
  const HI_DX = -4;
  const HI_DY = -5;

  // ===== 스타일 =====
  const STYLE = `
.led-spec-btn,
.led-spec-btn *,
.led-spec-sheet,
.led-spec-sheet *,
.led-spec-sheet *::before,
.led-spec-sheet *::after {
  box-sizing: border-box;
}

/* ===== 상단 바 [LED] 버튼: 바깥 button은 투명한 44px 터치 영역, 안쪽 face가 보이는 모양 ===== */
.led-spec-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  min-width: 44px;
  height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: none;
  color: var(--text, #e8ecf1);
  font: inherit;
  font-family: var(--font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR",
               "Apple SD Gothic Neo", "Malgun Gothic", sans-serif);
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  cursor: pointer;
}

.led-spec-btn__face {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 12px;
  background: var(--surface-2, #2b3038);
  border: 1px solid var(--border-strong, #454c56);
  border-radius: 999px;
  transition: background-color var(--dur-press, 80ms);
}

.led-spec-btn:active .led-spec-btn__face {
  background: var(--surface-pressed, #353b45);
}

.led-spec-btn__icon {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  color: var(--text-sub, #9aa4b2);
}

.led-spec-btn__label {
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  color: var(--text, #e8ecf1);
  white-space: nowrap;
}

.led-spec-btn:focus-visible {
  outline: 2px solid var(--accent, #4da3ff);
  outline-offset: 2px;
}

/* ===== 시트 ===== */
.led-spec-sheet {
  /* 기존 토큰 사용(대체값 포함) */
  --ls-surface: var(--surface, #20242b);
  --ls-card: var(--bg, #1b1f24);
  --ls-btn: var(--surface-2, #2b3038);
  --ls-btn-pressed: var(--surface-pressed, #353b45);
  --ls-border: var(--border, #333941);
  --ls-border-strong: var(--border-strong, #454c56);
  --ls-text: var(--text, #e8ecf1);
  --ls-text-sub: var(--text-sub, #9aa4b2);
  --ls-accent: var(--accent, #4da3ff);
  --ls-font: var(--font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR",
             "Apple SD Gothic Neo", "Malgun Gothic", sans-serif);

  /* 이 시트 전용 (최대 높이 85dvh는 변수로 두지 않는다: dvh 미지원 브라우저에서 var()가 무효가 되면 85vh 대체값까지 사라짐) */
  --ls-sheet-max-w: 480px;
  --ls-pad-x: 16px;
  --ls-card-radius: 12px;
  --ls-card-gap: 8px;
  --ls-row-pad-y: 10px;
  --ls-row-pad-x: 12px;
  --ls-led-col: 44px;
  --ls-col-gap: 10px;
  --ls-bar-h: 16px;
  --ls-bar-gap-top: 8px;
  --ls-name-fs: 16px;
  --ls-name-lh: 22px;
  --ls-desc-fs: 14px;
  --ls-desc-lh: 20px;
  --ls-group-fs: 14px;
  --ls-group-lh: 20px;
  --ls-sub-fs: 15px;
  --ls-btn-fs: 15px;
  --ls-dur-sheet: var(--dur-sheet, 200ms);
  --ls-dur-press: var(--dur-press, 80ms);

  width: 100%;
  max-width: var(--ls-sheet-max-w);
  max-height: 85vh;
  max-height: 85dvh;
  margin: auto auto 0;
  padding: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--ls-surface);
  color: var(--ls-text);
  border: 0;
  border-top: 1px solid var(--ls-border-strong);
  border-radius: 16px 16px 0 0;
  font-family: var(--ls-font);
  font-size: 16px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}

.led-spec-sheet[open] {
  animation: led-spec-sheet-in var(--ls-dur-sheet) ease-out;
}

.led-spec-sheet::backdrop {
  background: rgba(0, 0, 0, 0.55);
}

@keyframes led-spec-sheet-in {
  from { transform: translateY(100%); }
  to { transform: none; }
}

/* 시트 안 버튼 공통. :where()로 우선순위를 낮춰 아래 개별 클래스 규칙이 이기게 한다 */
:where(.led-spec-sheet) button {
  margin: 0;
  font: inherit;
  color: inherit;
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  cursor: pointer;
}

.led-spec-sheet button:focus-visible {
  outline: 2px solid var(--ls-accent);
  outline-offset: 2px;
}

/* A. 위 고정부 (핸들 + 머리). 스크롤되면 아래 1px 선 */
.led-spec-sheet__top {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 0 var(--ls-pad-x);
  background: var(--ls-surface);
}

.led-spec-sheet__top::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1px;
  background: var(--ls-border);
  opacity: 0;
}

.led-spec-sheet__top--scrolled::after {
  opacity: 1;
}

.led-spec-sheet__handle {
  display: flex;
  justify-content: center;
  height: 20px;
  padding-top: 8px;
}

.led-spec-sheet__handle::before {
  content: "";
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--ls-border-strong);
}

.led-spec-sheet__head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 52px;
}

.led-spec-sheet__title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 24px;
  color: var(--ls-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.led-spec-sheet__play {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--ls-border-strong);
  border-radius: 12px;
  background: var(--ls-btn);
  font-size: var(--ls-btn-fs);
  font-weight: 600;
  line-height: 1;
  color: var(--ls-text);
  white-space: nowrap;
  transition: transform var(--ls-dur-press), background-color var(--ls-dur-press);
}

.led-spec-sheet__play:active {
  background: var(--ls-btn-pressed);
  transform: scale(0.96);
}

.led-spec-sheet__play svg {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
}

.led-spec-sheet__close {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  margin-right: -10px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: none;
  color: var(--ls-text-sub);
}

.led-spec-sheet__close:active {
  background: var(--ls-btn-pressed);
}

.led-spec-sheet__close svg {
  width: 20px;
  height: 20px;
}

/* 본문: flex 세로 배치(위아래 여백이 겹치지 않고 시안 수치대로 더해지게) */
.led-spec-sheet__body {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0 var(--ls-pad-x) max(16px, env(safe-area-inset-bottom, 0px));
}

.led-spec-sheet__intro {
  margin: 0 0 4px;
  font-size: 14px;
  line-height: 20px;
  color: var(--ls-text-sub);
  word-break: keep-all;
  overflow-wrap: break-word;
}

.led-spec-group__title {
  margin: 8px 0;
  font-size: var(--ls-group-fs);
  font-weight: 700;
  line-height: var(--ls-group-lh);
  color: var(--ls-text-sub);
}

.led-spec-group__title--trip {
  margin-top: 16px;
}

.led-spec-list {
  display: flex;
  flex-direction: column;
  gap: var(--ls-card-gap);
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.led-spec-card {
  min-width: 0;
  margin: 0;
  background: var(--ls-card);
  border: 1px solid var(--ls-border);
  border-radius: var(--ls-card-radius);
}

/* 행: [LED 44 | 이름·설명·막대] */
.led-spec-row {
  display: grid;
  grid-template-columns: var(--ls-led-col) minmax(0, 1fr);
  column-gap: var(--ls-col-gap);
  align-items: start;
  padding: var(--ls-row-pad-y) var(--ls-row-pad-x);
}

/* LED canvas를 이름+설명 두 줄(42px)의 가운데에 맞춘다 (44px이면 −1px, 40px이면 +1px) */
.led-spec-row__led {
  display: block;
  width: var(--ls-led-col);
  height: var(--ls-led-col);
  margin-top: calc((42px - var(--ls-led-col)) / 2);
}

.led-spec-row__text {
  min-width: 0;
}

.led-spec-row__name {
  margin: 0;
  font-size: var(--ls-name-fs);
  font-weight: 600;
  line-height: var(--ls-name-lh);
  color: var(--ls-text);
  word-break: keep-all;
  overflow-wrap: break-word;
}

.led-spec-row__desc,
.led-spec-row__note,
.led-spec-sub__note {
  margin: 0;
  font-size: var(--ls-desc-fs);
  font-weight: 400;
  line-height: var(--ls-desc-lh);
  color: var(--ls-text-sub);
  word-break: keep-all;
  overflow-wrap: break-word;
}

.led-spec-row__desc b,
.led-spec-sub__note b {
  font-weight: 600;
  color: var(--ls-text);
}

.led-spec-row__bar {
  display: block;
  width: 100%;
  height: var(--ls-bar-h);
  margin-top: var(--ls-bar-gap-top);
}

.led-spec-row__note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 6px;
}

.led-spec-row__note svg {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin-top: 2px;
}

.led-spec-row__note span {
  min-width: 0;
}

/* 소그룹 카드 (결상 · 불평형 R·S·T상) */
.led-spec-sub__head {
  padding: 10px var(--ls-row-pad-x);
}

.led-spec-sub__title {
  margin: 0;
  font-size: var(--ls-sub-fs);
  font-weight: 700;
  line-height: 20px;
  color: var(--ls-text);
}

.led-spec-sub__note--first {
  margin-top: 4px;
}

.led-spec-sub__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.led-spec-sub__item {
  margin: 0 var(--ls-row-pad-x);
  border-top: 1px solid var(--ls-border);
}

.led-spec-sub__item .led-spec-row {
  padding-left: 0;
  padding-right: 0;
}

/* ===== 반응형 ===== */
@media (max-width: 374px) {
  .led-spec-btn__icon {
    display: none;
  }
}

@media (max-width: 359px) {
  .led-spec-sheet {
    --ls-pad-x: 12px;
    --ls-led-col: 40px;
    --ls-col-gap: 8px;
  }
}

@media (max-height: 639px) {
  .led-spec-sheet {
    --ls-row-pad-y: 8px;
  }
}

/* 휴대폰 가로: 페이지가 "세로로 돌려 주세요" 안내로 바뀌므로 시트도 숨긴다(루프 정지는 스크립트) */
@media (orientation: landscape) and (max-height: 500px) {
  .led-spec-sheet[open],
  .led-spec-sheet::backdrop {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .led-spec-sheet[open] {
    animation: none;
  }

  .led-spec-btn__face,
  .led-spec-sheet__play {
    transition: none;
  }

  .led-spec-sheet__play:active {
    transform: none;
  }
}
`;

  // ===== 아이콘 (단색 선 그림, currentColor) =====
  const ICON_LED = '<svg class="led-spec-btn__icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M5 9V6.5a3 3 0 0 1 6 0V9M3.5 9h9M6.5 9v5M9.5 9v3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">'
    + '<path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<rect x="3.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/>'
    + '<rect x="9.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/></svg>';
  const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<path d="M4.5 2.9v10.2a.7.7 0 0 0 1.06.6l8.2-5.1a.7.7 0 0 0 0-1.2L5.56 2.3a.7.7 0 0 0-1.06.6z" fill="currentColor"/></svg>';
  const ICON_INFO = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    + '<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/>'
    + '<path d="M8 7.3v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'
    + '<circle cx="8" cy="4.9" r="0.95" fill="currentColor"/></svg>';

  const INTRO_PLAYING = '실제 속도로 깜박여요.';
  const INTRO_PAUSED = '깜박임이 멈춰 있어요. [재생]을 누르면 실제 속도로 보여요.';
  const INTRO_TAIL = ' 막대 한 칸 0.4초 · 한 줄 3.2초';

  // ===== 상태 =====
  const defaultNow = () => performance.now();
  let nowFn = defaultNow;

  let sheet = null;
  let sheetTop = null;
  let sheetBody = null;
  let playBtn = null;
  let introLead = null;
  const rows = [];          // { led, bar, pattern, drawn }
  let built = false;

  let playing = true;
  let t0 = 0;               // 0칸 시작 시각
  let frozenAt = null;      // 멈춘 동안 그때까지 흐른 시간(ms). null이면 시계가 흐르는 중
  let lastSlot = -1;
  let rafId = 0;
  let lastOpener = null;
  let resizeObserver = null;
  let sheetPressOutside = false;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const landscapeQuery = window.matchMedia('(orientation: landscape) and (max-height: 500px)');

  // ===== 사양 검증 + 행 목록 =====
  const PATTERN_RE = new RegExp('^[GRY-]{' + LED_SLOTS + '}$');
  const FLAT = [];
  for (const group of LED_SPEC) {
    for (const item of group.items) {
      if (item.items) {
        for (const sub of item.items) FLAT.push({ group: group.id, sub: item.group, name: sub.name, pattern: sub.pattern });
      } else {
        FLAT.push({ group: group.id, sub: null, name: item.name, pattern: item.pattern });
      }
    }
  }
  for (const r of FLAT) {
    if (!PATTERN_RE.test(r.pattern)) {
      console.error('[led-spec] 패턴은 G/R/Y/- 글자 ' + LED_SLOTS + '개여야 합니다: ' + r.name + ' "' + r.pattern + '"');
    }
  }
  const PATTERNS = Object.freeze(FLAT.map((r) => Object.freeze(Object.assign({}, r))));

  // ===== DOM =====
  function el(tag, className, html) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (html !== undefined) node.innerHTML = html;
    return node;
  }

  function injectStyle() {
    if (document.getElementById('led-spec-style')) return;
    const style = el('style');
    style.id = 'led-spec-style';
    style.textContent = STYLE;
    (document.head || document.documentElement).appendChild(style);
  }

  function buildRow(item) {
    const row = el('div', 'led-spec-row');
    const led = el('canvas', 'led-spec-row__led');
    led.setAttribute('aria-hidden', 'true');
    const text = el('div', 'led-spec-row__text');
    const name = el('div', 'led-spec-row__name');
    name.textContent = item.name;
    // desc·note는 이 파일의 고정 문자열(<b> 강조 포함)이므로 innerHTML로 넣는다
    const desc = el('div', 'led-spec-row__desc', item.desc);
    const bar = el('canvas', 'led-spec-row__bar');
    bar.setAttribute('aria-hidden', 'true');
    text.append(name, desc, bar);
    if (item.note) text.appendChild(el('p', 'led-spec-row__note', ICON_INFO + '<span>' + item.note + '</span>'));
    row.append(led, text);
    rows.push({ led, bar, pattern: item.pattern, drawn: null });
    return row;
  }

  function buildSheet() {
    sheet = el('dialog', 'led-spec-sheet');
    sheet.id = 'ledSpecSheet';
    sheet.setAttribute('aria-labelledby', 'ledSpecTitle');

    // A. 위 고정부
    sheetTop = el('div', 'led-spec-sheet__top');
    sheetTop.appendChild(el('div', 'led-spec-sheet__handle')).setAttribute('aria-hidden', 'true');
    const head = el('div', 'led-spec-sheet__head');
    const title = el('h2', 'led-spec-sheet__title');
    title.id = 'ledSpecTitle';
    title.textContent = 'LED 점등 사양';
    playBtn = el('button', 'led-spec-sheet__play');
    playBtn.type = 'button';
    const closeBtn = el('button', 'led-spec-sheet__close', ICON_CLOSE);
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '닫기');
    closeBtn.autofocus = true;
    head.append(title, playBtn, closeBtn);
    sheetTop.appendChild(head);

    // B~G. 본문
    sheetBody = el('div', 'led-spec-sheet__body');
    const intro = el('p', 'led-spec-sheet__intro');
    introLead = el('span');
    intro.append(introLead, document.createTextNode(INTRO_TAIL));
    sheetBody.appendChild(intro);

    for (const group of LED_SPEC) {
      const headingId = group.id === 'run' ? 'ledSpecRun' : 'ledSpecTrip';
      const h3 = el('h3', 'led-spec-group__title' + (group.id === 'trip' ? ' led-spec-group__title--trip' : ''));
      h3.id = headingId;
      h3.textContent = group.title;
      const ul = el('ul', 'led-spec-list');
      // list-style: none인 목록을 iOS VoiceOver가 목록으로 읽도록
      ul.setAttribute('role', 'list');
      ul.setAttribute('aria-labelledby', headingId);
      for (const item of group.items) {
        const card = el('li', 'led-spec-card');
        if (item.items) {
          // 소그룹 카드: 머리(h4 + 안내 2문장) + 안쪽 목록
          const subHead = el('div', 'led-spec-sub__head');
          const h4 = el('h4', 'led-spec-sub__title');
          h4.id = 'ledSpecPhase';
          h4.textContent = item.group;
          subHead.appendChild(h4);
          item.notes.forEach((note, i) => {
            subHead.appendChild(el('p', 'led-spec-sub__note' + (i === 0 ? ' led-spec-sub__note--first' : ''), note));
          });
          const subList = el('ul', 'led-spec-sub__list');
          subList.setAttribute('role', 'list');
          subList.setAttribute('aria-labelledby', 'ledSpecPhase');
          for (const sub of item.items) {
            const li = el('li', 'led-spec-sub__item');
            li.appendChild(buildRow(sub));
            subList.appendChild(li);
          }
          card.append(subHead, subList);
        } else {
          card.appendChild(buildRow(item));
        }
        ul.appendChild(card);
      }
      sheetBody.append(h3, ul);
    }

    sheet.append(sheetTop, sheetBody);
    document.body.appendChild(sheet);

    // 닫기: ✕ / 배경 탭(시트 안에서 눌러 밖에서 뗀 경우 제외) / Esc(dialog 기본 cancel)
    // 배경 판정은 좌표로 한다: dialog 자체가 스크롤 영역이라 PC에서 스크롤바를 눌러도 target이 dialog가 되기 때문
    closeBtn.addEventListener('click', close);
    sheet.addEventListener('pointerdown', (e) => {
      sheetPressOutside = isOutsideSheet(e);
    });
    sheet.addEventListener('click', (e) => {
      if (sheetPressOutside && isOutsideSheet(e)) close();
      sheetPressOutside = false;
    });
    sheet.addEventListener('close', onClosed);
    sheet.addEventListener('scroll', updateScrolled, { passive: true });

    playBtn.addEventListener('click', () => {
      playing = !playing;
      updatePlayUi();
      syncClock();
      render(false);
    });
  }

  function makeButton() {
    const btn = el('button', 'led-spec-btn',
      '<span class="led-spec-btn__face">' + ICON_LED + '<span class="led-spec-btn__label">LED</span></span>');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'LED 점등 사양 보기');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-controls', 'ledSpecSheet');
    btn.addEventListener('click', () => open(btn));
    return btn;
  }

  function mountButtons() {
    document.querySelectorAll('[data-led-spec-mount]').forEach((mount) => {
      mount.replaceWith(makeButton());
    });
  }

  // 누른 곳이 시트 상자 밖(= 배경)인지. 키보드로 만든 click(좌표 0,0)은 target이 버튼이므로 제외된다
  function isOutsideSheet(e) {
    if (e.target !== sheet) return false;
    const r = sheet.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }

  function updatePlayUi() {
    playBtn.innerHTML = (playing ? ICON_PAUSE : ICON_PLAY) + '<span>' + (playing ? '정지' : '재생') + '</span>';
    playBtn.setAttribute('aria-label', playing ? '깜박임 정지' : '깜박임 재생');
    introLead.textContent = playing ? INTRO_PLAYING : INTRO_PAUSED;
  }

  function updateScrolled() {
    sheetTop.classList.toggle('led-spec-sheet__top--scrolled', sheet.scrollTop >= 1);
  }

  // ===== canvas 그리기 =====

  // canvas의 CSS 크기에 맞춰 화소 크기(devicePixelRatio 반영)를 정하고 CSS px 단위로 그릴 수 있게 한다.
  // 보이지 않으면(가로 안내로 숨김 등) null
  function fitCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (!w || !h) return null;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    ctx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    return { ctx, w, h };
  }

  // 둥근 사각형 경로 (오래된 Safari에 ctx.roundRect가 없어 직접 만든다)
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function circle(ctx, x, y, r) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }

  // LED 하나: 켜짐 = 발광 → 렌즈 → 가장자리, 꺼짐 = 색 없는 렌즈 + 테두리 + 작은 반사광. 그렸으면 true
  function drawLed(canvas, st) {
    const fit = fitCanvas(canvas);
    if (!fit) return false;
    const { ctx, w } = fit;
    const geom = w < LED_GEOM.size - 1 ? LED_GEOM_COMPACT : LED_GEOM;
    const s = w / geom.size;
    ctx.scale(s, s);
    const c = geom.size / 2;
    const k = geom.size / LED_GEOM.size;
    const hx = c + HI_DX * k;
    const hy = c + HI_DY * k;

    if (st === 'R' || st === 'G' || st === 'Y') {
      const col = LED_COLORS[st];
      const glow = ctx.createRadialGradient(c, c, geom.glowInnerR, c, c, geom.glowR);
      glow.addColorStop(0, col.glow);
      glow.addColorStop(1, col.glowClear);
      circle(ctx, c, c, geom.glowR);
      ctx.fillStyle = glow;
      ctx.fill();

      const lens = ctx.createRadialGradient(hx, hy, 1, c, c, geom.lensR);
      lens.addColorStop(0, col.hi);
      lens.addColorStop(0.55, col.core);
      lens.addColorStop(1, col.edge);
      circle(ctx, c, c, geom.lensR);
      ctx.fillStyle = lens;
      ctx.fill();

      circle(ctx, c, c, geom.lensR - 0.5);
      ctx.lineWidth = 1;
      ctx.strokeStyle = col.edge;
      ctx.stroke();
    } else {
      const off = LED_COLORS.off;
      circle(ctx, c, c, geom.lensR);
      ctx.fillStyle = off.lens;
      ctx.fill();
      circle(ctx, c, c, geom.lensR - 0.5);
      ctx.lineWidth = 1;
      ctx.strokeStyle = off.rim;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(hx, hy, 2.5, 1.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = off.shine;
      ctx.fill();
    }
    canvas.dataset.led = st;
    return true;
  }

  // 타이밍 막대: 8칸(칸 사이 2px, 높이 10) + 지금 칸 아래 표시(3px 띄우고 높이 3)
  function drawBar(canvas, pattern, slot) {
    const fit = fitCanvas(canvas);
    if (!fit) return;
    const { ctx, w } = fit;
    const cellW = (w - BAR.gap * (LED_SLOTS - 1)) / LED_SLOTS;
    for (let i = 0; i < LED_SLOTS; i++) {
      roundRectPath(ctx, i * (cellW + BAR.gap), 0, cellW, BAR.cellH, BAR.radius);
      ctx.fillStyle = BAR_COLORS[pattern[i]] || BAR_COLORS['-'];
      ctx.fill();
    }
    roundRectPath(ctx, slot * (cellW + BAR.gap), BAR.cellH + BAR.markGap, cellW, BAR.markH, BAR.markH / 2);
    ctx.fillStyle = BAR.markColor;
    ctx.fill();
  }

  // ===== 시계: 0.4초 칸 시계 하나로 모든 LED·막대를 맞춘다 =====
  // slot = floor(((now − t0) mod 3200) / 400). 멈춘 동안(정지·휴대폰 가로·닫힘)은 frozenAt에 흐른 시간을 붙잡아 둔다.

  function elapsedMs() {
    return frozenAt !== null ? frozenAt : nowFn() - t0;
  }

  function currentSlot() {
    const e = elapsedMs();
    const m = ((e % LED_CYCLE_MS) + LED_CYCLE_MS) % LED_CYCLE_MS;
    return Math.min(LED_SLOTS - 1, Math.max(0, Math.floor(m / LED_SLOT_MS)));
  }

  // force: 크기 변화·열기 때 전부 다시 그림. 아니면 칸이 바뀌었을 때만, 상태가 바뀐 LED만 다시 그린다
  function render(force) {
    if (!sheet || !sheet.open) return;
    const slot = currentSlot();
    if (!force && slot === lastSlot) return;
    lastSlot = slot;
    for (const row of rows) {
      const st = row.pattern[slot];
      if (force || row.drawn !== st) row.drawn = drawLed(row.led, st) ? st : null;
      drawBar(row.bar, row.pattern, slot);
    }
  }

  function frame() {
    rafId = 0;
    if (!isRunning()) return;
    render(false);
    rafId = requestAnimationFrame(frame);
  }

  function isRunning() {
    return !!sheet && sheet.open && playing && !landscapeQuery.matches;
  }

  // 시트 열림·재생·가로 여부에 맞춰 시계를 멈추거나 이어서 돌리고, rAF 루프를 켜거나 끈다
  function syncClock() {
    const run = isRunning();
    if (!run && frozenAt === null) {
      frozenAt = nowFn() - t0;
    } else if (run && frozenAt !== null) {
      // 멈춘 칸에서 이어서: 멈춰 있던 시간만큼 t0를 뒤로 옮긴다
      t0 = nowFn() - frozenAt;
      frozenAt = null;
    }
    if (run && !rafId) rafId = requestAnimationFrame(frame);
    if (!run && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  // ===== 뒤로가기 (시안 6.2, 13절 확정 3) =====
  // 페이지의 다른 시트(thermal.html의 정격·설치 안내)와 같은 도우미(window.ledsimSheetHistory)를 쓴다.
  // 열 때 opened()만 부르면 닫힘(close 이벤트)과 뒤로가기(popstate)는 도우미가 처리한다.
  const SHEET_HISTORY_NAME = 'ledSpec';

  // ===== 열기·닫기 =====

  function open(opener) {
    if (!ensureBuilt() || sheet.open) return;
    lastOpener = opener && opener.focus ? opener : document.activeElement;
    // 정지/재생 선택은 닫으면 잊는다: 보통은 재생, 움직임 줄이기면 정지(0칸 모습)
    playing = !reducedMotionQuery.matches;
    t0 = nowFn();
    frozenAt = playing ? null : 0;
    lastSlot = -1;
    for (const row of rows) row.drawn = null;
    updatePlayUi();
    sheet.showModal();
    sheet.scrollTop = 0;
    updateScrolled();
    window.ledsimSheetHistory.opened(sheet, SHEET_HISTORY_NAME);
    if (resizeObserver) resizeObserver.observe(sheetBody);
    syncClock();
    render(true);
  }

  function close() {
    if (sheet && sheet.open) sheet.close();
  }

  // close 이벤트는 비동기로 온다. 그 사이 다시 열렸으면 건드리지 않는다
  function onClosed() {
    if (sheet.open) return;
    if (resizeObserver) resizeObserver.disconnect();
    syncClock();
    // 포커스를 [LED] 버튼으로 돌려준다 (브라우저가 이미 돌려줬으면 그대로)
    const active = document.activeElement;
    if (lastOpener && lastOpener.isConnected && (!active || active === document.body || sheet.contains(active))) {
      try {
        lastOpener.focus({ preventScroll: true });
      } catch (e) {
        // 포커스할 수 없는 요소면 무시
      }
    }
  }

  // ===== 초기화 =====

  function ensureBuilt() {
    if (built) return true;
    if (!document.body) return false;
    built = true;
    injectStyle();
    buildSheet();
    mountButtons();

    // 다른 진입점: [data-led-spec-open]
    document.addEventListener('click', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-led-spec-open]') : null;
      if (!target) return;
      e.preventDefault();
      open(target);
    });

    // 시트 폭 변화(회전·창 크기·가로 안내에서 복귀)에 맞춰 다시 그린다 (열려 있을 때만 관찰)
    if ('ResizeObserver' in window) {
      resizeObserver = new ResizeObserver(() => render(true));
    } else {
      window.addEventListener('resize', () => render(true));
    }

    // 휴대폰 가로: 시트가 CSS로 숨겨지므로 루프를 멈추고, 세로로 돌아오면 멈춘 칸에서 이어서
    const onLandscape = () => {
      syncClock();
      render(true);
    };
    if (landscapeQuery.addEventListener) landscapeQuery.addEventListener('change', onLandscape);
    else if (landscapeQuery.addListener) landscapeQuery.addListener(onLandscape);

    watchPixelRatio();
    return true;
  }

  // 화면 배율(devicePixelRatio)이 바뀌면 선명하게 다시 그린다
  function watchPixelRatio() {
    const query = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    const onChange = () => {
      if (query.removeEventListener) query.removeEventListener('change', onChange);
      render(true);
      watchPixelRatio();
    };
    if (query.addEventListener) query.addEventListener('change', onChange);
  }

  window.LedSpec = {
    open() {
      open(null);
    },
    close,
    isOpen() {
      return !!sheet && sheet.open;
    },
    // 테스트용: 시계 함수 바꾸기 (null이면 원래대로)
    _setNow(fn) {
      nowFn = typeof fn === 'function' ? fn : defaultNow;
      render(false);
    },
    _patterns: PATTERNS,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureBuilt);
  } else {
    ensureBuilt();
  }
})();
