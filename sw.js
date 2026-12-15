// eTOR: 반한시 특성·LED 사양(thermal.html, led.html) 서비스 워커
// - 앱 셸을 미리 캐시해 오프라인에서도 열리게 한다.
// - HTML(네비게이션)은 network-first(3초 제한), 그 외 앱 정적 파일(app.css, app.js 등)은 cache-first.
// - 주의: app.css·app.js(그리고 아이콘·manifest)를 바꿔 배포하면 반드시 CACHE_VERSION을 올린다.
//   (cache-first라 올리지 않으면 설치 앱에서 옛 파일이 계속 쓰인다.)
//   thermal.html·led.html만 바꿨다면 올리지 않아도 된다: 네비게이션은 network-first이고, 받을 때마다 캐시도 새 HTML로 덮어쓴다.
// - 공통 파일 버전 쿼리: thermal.html·led.html은 app.css·app.js를 버전을 붙인 주소(./app.js?v=7)로 부른다.
//   HTML은 network-first라 새 배포의 첫 방문에도 새 HTML이 오는데, 같은 주소의 공통 파일은 cache-first라
//   옛 파일이 섞여 실행되기 때문이다. 쿼리 값은 아래 ASSET_QUERY가 CACHE_VERSION에서 만든다(v7 → ?v=7).
//   **CACHE_VERSION을 올리면 thermal.html·led.html의 <link>/<script> 주소 4곳의 ?v= 값도 같은 숫자로 함께 올린다.**
//   (어긋나면 그 주소가 앱 셸에 없어 오프라인에서 공통 파일을 받지 못한다.)
//   (아이콘·manifest는 cache-first라 이 파일들을 바꿀 때도 CACHE_VERSION을 올려야 새 파일이 반영된다.
//    sw.js 자체는 브라우저가 바이트 비교로 갱신을 감지한다.)

// v5는 한 번 배포됐다 되돌렸으므로 건너뛴다
const CACHE_VERSION = 'v7';
// 같은 출처(예: user.github.io)에 여러 배포본이 있어도 섞이지 않게 캐시 이름에 등록 범위(scope)를 넣는다.
// 이전 버전 정리도 자기 scope 접두어가 붙은 캐시만 대상으로 한다.
const CACHE_PREFIX = `ledsim-thermal|${self.registration.scope}|`;
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
const NAV_TIMEOUT_MS = 3000;
// 공통 파일 주소에 붙는 버전 쿼리. HTML의 ?v= 값과 같아야 한다(위 머리 주석)
const ASSET_QUERY = `?v=${CACHE_VERSION.replace(/^v/, '')}`;

// 모든 경로는 sw.js 위치 기준 상대 경로 (하위 경로 배포 대응)
const APP_SHELL = [
  './thermal.html',
  './led.html',
  `./app.css${ASSET_QUERY}`,
  `./app.js${ASSET_QUERY}`,
  './manifest.webmanifest',
  './icons/etor-192.png',
  './icons/etor-512.png',
  './icons/etor-maskable-512.png',
  './icons/etor-apple-180.png',
];

const SHELL_URLS = new Set(APP_SHELL.map((path) => new URL(path, self.location).href));

function withoutHash(url) {
  const u = new URL(url);
  u.hash = '';
  return u.href;
}

// 네비게이션만 쿼리 문자열을 떼고 캐시 키로 쓴다 (예: thermal.html?from=homescreen → thermal.html)
function withoutSearch(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // HTTP 캐시를 거치지 않고 새로 받아 저장한다
      .then((cache) => cache.addAll(APP_SHELL.map((path) => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// 네비게이션: 네트워크 우선.
// - 3초 안에 정상 응답(ok)이 오면 그 응답을 쓰고 캐시를 갱신한다.
// - 시간 초과·네트워크 오류·!ok(404/5xx)이면 캐시가 있을 때 캐시로 응답한다.
// - 캐시도 없으면 받은 응답(!ok 포함)을 그대로 주고, 시간 초과였다면 네트워크 결과를 계속 기다린다(오류면 오류 그대로).
// - HTTP 캐시는 재검증(no-cache)한다. GitHub Pages가 max-age=600을 보내므로 그냥 받으면
//   배포 직후 최대 10분간 브라우저 HTTP 캐시의 옛 HTML이 나온다(docs/design/thermal.md 12절).
function handleNavigation(event, cacheKey) {
  let cacheUpdate = Promise.resolve();
  const network = fetch(event.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((response) => {
    // URL로 새로 만든 요청은 리다이렉트를 따라가므로, 그런 응답은 네비게이션에 그대로 쓸 수 없다.
    // 최종 주소로 다시 이동시키고 캐시는 갱신하지 않는다.
    if (response.redirected) return Response.redirect(response.url, 302);
    if (response.ok) {
      // 페이지가 본문을 읽기 전에 복제해 둔다
      const copy = response.clone();
      cacheUpdate = caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
    }
    return response;
  });
  // 시간 초과로 캐시를 먼저 보여 줘도 늦게 온 응답으로 캐시는 갱신되도록 수명을 늘린다
  event.waitUntil(network.then(() => cacheUpdate, () => undefined));

  return (async () => {
    let response = null;
    try {
      response = await Promise.race([
        network,
        new Promise((resolve) => setTimeout(() => resolve(null), NAV_TIMEOUT_MS)),
      ]);
    } catch (err) {
      response = null;
    }
    if (response && response.ok) return response;
    const cached = await caches.match(cacheKey, { cacheName: CACHE_NAME });
    if (cached) return cached;
    if (response) return response;
    return network;
  })();
}

// 정적 파일: 캐시 우선, 없으면 네트워크에서 받아 캐시에 넣는다
async function handleStatic(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(event.request);
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    const key = withoutSearch(request.url);
    // 이 앱의 페이지만 처리한다. 같은 폴더의 다른 페이지(prototype 등)는 브라우저 기본 동작에 맡긴다.
    if (SHELL_URLS.has(key)) event.respondWith(handleNavigation(event, key));
    return;
  }

  if (SHELL_URLS.has(withoutHash(request.url))) {
    event.respondWith(handleStatic(event));
  }
});
