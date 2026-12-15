/* LED Simulator 공통 스크립트 (thermal.html · led.html)
 *
 * 페이지에서 할 일
 *   1) <head>에서 동기로 불러온다: <script src="./app.js?v=7"></script> (?v= 값은 sw.js의 CACHE_VERSION과 함께 올림)
 *      (beforeinstallprompt는 페이지 초기에 올 수 있으므로 본문보다 먼저 받아 둔다)
 *   2) 본문에 탭 바(.tabs__link), 설치 배너(#installBar, #installText, #installBtn, #installClose),
 *      휴대폰 가로 안내(.rotate-notice)를 둔다. 설치 방법 안내 시트(#installSheet)는 이 파일이 만든다.
 *   3) 페이지 스크립트가 그리기 전에 window.ledsimApp.init()을 부르면 배너가 첫 배치에 반영된다
 *      (부르지 않아도 DOMContentLoaded에서 한 번 실행된다. 여러 번 불러도 한 번만 초기화).
 *
 * 이 파일이 하는 일
 *   - 설치 신호(beforeinstallprompt / appinstalled) 수신: window.ledsimInstall
 *   - 설치 안내 배너 표시·숨김, [설치] 동작, 설치 방법 안내 시트 (thermal.md 11·12절, 15.4.2)
 *   - 앱 안 브라우저(카카오톡 등) 판별과 외부 브라우저로 열기
 *   - 탭 이동: location.replace로 history를 쌓지 않는다 (thermal.md 15.5)
 *   - 서비스 워커 등록
 *
 * 이 파일을 바꿔 배포하면 sw.js의 CACHE_VERSION과 두 HTML의 ?v= 값을 함께 올린다(cache-first로 제공됨).
 */

// ===== 설치 신호 수신 (head에서 실행) =====
// available: 이 브라우저가 설치 가능하다고 알려 왔는지(한 번 받으면 유지). prompt: 아직 쓰지 않은 이벤트(한 번만 사용 가능)
window.ledsimInstall = { available: false, prompt: null, installed: false, onChange: null };
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // 브라우저 기본 설치 안내 대신 배너의 [설치]에서 prompt()를 호출한다
  window.ledsimInstall.available = true;
  window.ledsimInstall.prompt = e;
  if (window.ledsimInstall.onChange) window.ledsimInstall.onChange();
});
window.addEventListener('appinstalled', () => {
  window.ledsimInstall.prompt = null;
  window.ledsimInstall.installed = true;
  if (window.ledsimInstall.onChange) window.ledsimInstall.onChange();
});

(function () {
  'use strict';

  // ===== 앱 안 브라우저 판별 (thermal.md 12절) =====
  // UA 문자열만 받아 판별하는 순수 함수로 모아 둔다(테스트에서 UA를 바꿔 직접 호출할 수 있게 window에도 둔다).
  // 위에서부터 먼저 맞는 것을 쓴다. 이름을 모르는 Android WebView(; wv))는 name이 null.
  const IN_APP_RULES = [
    { app: 'kakaotalk', name: '카카오톡', test: /KAKAOTALK/i },
    { app: 'naver', name: '네이버', test: /NAVER\(inapp/ },
    { app: 'line', name: '라인', test: /\bLine\// },
    { app: 'instagram', name: '인스타그램', test: /Instagram/ },
    { app: 'facebook', name: '페이스북', test: /FBAN|FBAV/ },
    { app: 'band', name: '밴드', test: /\bBAND\// },
    { app: 'daum', name: '다음', test: /DaumApps/ },
    { app: 'webview', name: null, test: /; wv\)/ },
  ];

  function detectInApp(ua) {
    const rule = IN_APP_RULES.find((r) => r.test.test(ua));
    return rule ? { app: rule.app, name: rule.name } : null;
  }

  function detectIOS(ua, maxTouchPoints) {
    return /iPhone|iPad|iPod/.test(ua) || (maxTouchPoints > 1 && /Macintosh/.test(ua)); // iPadOS 데스크톱 UA
  }

  // [브라우저로 열기]가 이동할 주소. 바로 넘길 방법이 없으면(iOS의 다른 앱 안 브라우저) null → 안내 시트
  function buildOpenExternalUrl(inApp, loc, isAndroid) {
    if (inApp.app === 'kakaotalk') {
      return 'kakaotalk://web/openExternal?url=' + encodeURIComponent(loc.href);
    }
    if (isAndroid) {
      const rest = loc.host + loc.pathname + loc.search;
      return 'intent://' + rest
        + '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url='
        + encodeURIComponent('https://' + rest) + ';end';
    }
    return null;
  }

  function inAppBannerText(inApp) {
    return (inApp.name ? inApp.name + '에서는' : '이 앱 안에서는') + ' 설치할 수 없어요. 브라우저로 열어 설치하세요';
  }

  // 외부 이동은 이 함수 하나로만 한다. 테스트는 window.ledsimNavigateHook을 넣어 실제 이동을 막고 주소를 기록한다.
  function navigateTo(url) {
    if (typeof window.ledsimNavigateHook === 'function') window.ledsimNavigateHook(url);
    else location.href = url;
  }

  window.detectInApp = detectInApp;
  window.detectIOS = detectIOS;
  window.buildOpenExternalUrl = buildOpenExternalUrl;
  window.inAppBannerText = inAppBannerText;

  // ===== 설치 방법 안내 시트 =====
  // iOS(공유 → 홈 화면에 추가 → 추가) / 그 밖(브라우저 메뉴) / iOS 앱 안 브라우저(⋯ 메뉴 → 다른 브라우저)
  const ICON_CLOSE = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">'
    + '<path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>';
  const ICON_ADD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<rect x="4" y="4" width="16" height="16" rx="3" /><path d="M12 8.5v7M8.5 12h7" /></svg>';

  const INSTALL_SHEET_HTML = `
    <div class="sheet__inner">
      <div class="sheet__handle" aria-hidden="true"></div>
      <div class="sheet__head">
        <h2 class="sheet__title" id="installSheetTitle">홈 화면에 추가하기</h2>
        <button type="button" class="sheet__close tap" id="installSheetClose" aria-label="닫기" autofocus>${ICON_CLOSE}</button>
      </div>
      <ol class="guide" id="guideIos">
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">1</span>
          <span class="guide__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 9H6.5A1.5 1.5 0 0 0 5 10.5v9A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 17.5 9H16" />
              <path d="M12 3v11M8.5 6.5 12 3l3.5 3.5" />
            </svg>
          </span>
          <span class="guide__text"><b>공유</b> 버튼을 누르세요<span class="guide__hint">주소창 옆 또는 화면 아래에 있어요</span></span>
        </li>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">2</span>
          <span class="guide__icon" aria-hidden="true">${ICON_ADD}</span>
          <span class="guide__text"><b>홈 화면에 추가</b>를 누르세요<span class="guide__hint">목록을 아래로 내리면 있어요</span></span>
        </li>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">3</span>
          <span class="guide__icon guide__icon--text" aria-hidden="true">추가</span>
          <span class="guide__text">오른쪽 위의 <b>추가</b>를 누르세요</span>
        </li>
      </ol>
      <ol class="guide" id="guideMenu" hidden>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">1</span>
          <span class="guide__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor">
              <circle cx="12" cy="5.5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="18.5" r="1.8" />
            </svg>
          </span>
          <span class="guide__text">브라우저 <b>메뉴</b>(⋮)를 누르세요</span>
        </li>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">2</span>
          <span class="guide__icon" aria-hidden="true">${ICON_ADD}</span>
          <span class="guide__text"><b>앱 설치</b> 또는 <b>홈 화면에 추가</b>를 누르세요</span>
        </li>
      </ol>
      <ol class="guide" id="guideInapp" hidden>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">1</span>
          <span class="guide__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5.5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="18.5" cy="12" r="1.8" />
            </svg>
          </span>
          <span class="guide__text"><b>⋯</b> 메뉴를 누르세요<span class="guide__hint">화면 오른쪽 위 또는 오른쪽 아래에 있어요</span></span>
        </li>
        <li class="guide__step">
          <span class="guide__num" aria-hidden="true">2</span>
          <span class="guide__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="8.5" />
              <path d="M15.5 8.5l-2 5-5 2 2-5z" />
            </svg>
          </span>
          <span class="guide__text"><b>다른 브라우저(Safari)로 열기</b>를 누르세요<span class="guide__hint">Safari에서 다시 [설치]를 누르면 돼요</span></span>
        </li>
      </ol>
      <button type="button" class="sheet__done tap" id="installSheetDone">확인</button>
    </div>`;

  const INSTALL_GUIDE_TITLES = { ios: '홈 화면에 추가하기', menu: '홈 화면에 추가하기', inapp: '다른 브라우저로 열기' };

  // ✕로 닫은 상태는 이번 방문(브라우저 탭) 동안 두 화면 모두에서 유지한다 (팀장 결정 4)
  const DISMISS_KEY = 'ledsim.installDismissed';

  function readDismissed() {
    try {
      return sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function writeDismissed() {
    try {
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch (e) {
      // 저장할 수 없는 환경이면 이 화면에서만 숨긴다
    }
  }

  // ===== 설치 안내 배너 (thermal.md 11·12절) =====
  // - 설치된 앱(standalone)으로 열리면 표시 안 함
  // - 앱 안 브라우저(카카오톡 등): 설치가 불가능하므로 항상 표시하고 [브라우저로 열기]로 외부 브라우저에 넘긴다(iOS 판별보다 우선)
  // - Chromium: beforeinstallprompt를 받았을 때만 표시 (위에서 받아 둔 이벤트 사용)
  // - iOS/iPadOS: 설치 여부를 알 수 없으므로 standalone이 아니면 항상 표시
  // - ✕는 이번 방문 동안 숨김(sessionStorage). 자동으로 외부 브라우저로 넘기지는 않는다.
  const install = window.ledsimInstall;
  const inApp = detectInApp(navigator.userAgent);
  const isIOS = detectIOS(navigator.userAgent, navigator.maxTouchPoints);
  const isAndroid = /Android/i.test(navigator.userAgent);
  const standaloneQuery = window.matchMedia('(display-mode: standalone)');
  let installBar = null;
  let installSheet = null;
  let installDismissed = readDismissed();
  let initialized = false;

  function isStandalone() {
    return standaloneQuery.matches || navigator.standalone === true;
  }

  function updateInstallBar() {
    if (!installBar) return;
    let show = !installDismissed && !isStandalone();
    if (show && !inApp) {
      // 설치 창에서 "취소"해 이벤트를 다 쓴 뒤에도 배너는 유지한다(available). 이때 [설치]는 브라우저 메뉴 안내로 연결
      show = !install.installed && (isIOS || install.available);
    }
    installBar.hidden = !show;
  }

  function openInstallGuide(kind) {
    document.getElementById('installSheetTitle').textContent = INSTALL_GUIDE_TITLES[kind];
    document.getElementById('guideIos').hidden = kind !== 'ios';
    document.getElementById('guideMenu').hidden = kind !== 'menu';
    document.getElementById('guideInapp').hidden = kind !== 'inapp';
    installSheet.showModal();
  }

  function buildInstallSheet() {
    installSheet = document.createElement('dialog');
    installSheet.className = 'sheet';
    installSheet.id = 'installSheet';
    installSheet.setAttribute('aria-labelledby', 'installSheetTitle');
    installSheet.innerHTML = INSTALL_SHEET_HTML;
    document.body.appendChild(installSheet);

    const close = () => installSheet.close();
    document.getElementById('installSheetClose').addEventListener('click', close);
    document.getElementById('installSheetDone').addEventListener('click', close);
    // 배경(backdrop) 탭으로 닫기. 시트 안에서 눌러 밖에서 뗀 경우는 제외
    let pressTarget = null;
    installSheet.addEventListener('pointerdown', (e) => {
      pressTarget = e.target;
    });
    installSheet.addEventListener('click', (e) => {
      if (e.target === installSheet && pressTarget === installSheet) close();
      pressTarget = null;
    });
  }

  function initInstallBar() {
    installBar = document.getElementById('installBar');
    if (!installBar) return;
    buildInstallSheet();
    const installBtn = document.getElementById('installBtn');

    if (inApp) {
      document.getElementById('installText').textContent = inAppBannerText(inApp);
      installBtn.textContent = '브라우저로 열기';
      installBar.setAttribute('aria-label', '브라우저로 열기 안내');
      installBar.classList.add('install-bar--inapp');
    }

    installBtn.addEventListener('click', async () => {
      if (inApp) {
        const url = buildOpenExternalUrl(inApp, location, isAndroid);
        if (url) navigateTo(url);
        else openInstallGuide('inapp');
        return;
      }
      const e = install.prompt;
      if (e) {
        // prompt()는 이벤트 하나당 한 번만 쓸 수 있다
        install.prompt = null;
        try {
          await e.prompt();
          const choice = await e.userChoice;
          if (choice && choice.outcome === 'accepted') install.installed = true;
        } catch (err) {
          // prompt 실패는 무시하고 배너를 유지한다
        }
        updateInstallBar();
        return;
      }
      // iOS는 공유 메뉴 안내, 그 밖(설치 창을 이미 한 번 닫아 이벤트가 없는 경우)은 브라우저 메뉴 안내
      openInstallGuide(isIOS ? 'ios' : 'menu');
    });

    document.getElementById('installClose').addEventListener('click', () => {
      installDismissed = true;
      writeDismissed();
      updateInstallBar();
    });

    install.onChange = updateInstallBar;
    if (standaloneQuery.addEventListener) standaloneQuery.addEventListener('change', updateInstallBar);
    updateInstallBar();
  }

  // ===== 탭 이동 (thermal.md 15.5) =====
  // 다른 화면 탭: 기본 이동을 막고 location.replace로 이동해 history를 쌓지 않는다.
  // 현재 화면 탭: 아무 일도 하지 않는다(새로고침 없음). 수정 키·가운데 클릭은 기본 동작(새 탭 열기 등) 그대로.
  // 링크 href는 그대로 두므로 스크립트가 없어도 이동은 된다.
  function onTabClick(e) {
    const link = e.target && e.target.closest ? e.target.closest('a.tabs__link') : null;
    if (!link || e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (link.getAttribute('aria-current') === 'page') return;
    location.replace(link.href);
  }

  // ===== 초기화 =====
  function init() {
    if (initialized || !document.body) return;
    initialized = true;
    initInstallBar();
    document.addEventListener('click', onTabClick);
  }

  window.ledsimApp = { init, updateInstallBar, navigateTo };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // ===== 서비스 워커 (오프라인 사용) =====
  // http/https에서만 등록한다. file://로 열거나 등록에 실패해도 화면 동작에는 영향이 없다.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // 등록 실패(비보안 출처 등)는 조용히 무시
      });
    });
  }
})();
