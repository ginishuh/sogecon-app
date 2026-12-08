/**
 * Service Worker — 캐싱 전략
 * - 오프라인 셸: 네비게이션 실패 시 /offline 페이지
 * - 정적 자산 (JS/CSS/폰트): Cache First
 * - 이미지: Cache First
 * - API 응답: 캐싱 안함 (인증/세션 데이터 보안)
 */

const CACHE_VERSION = 'v3';
const OFFLINE_CACHE = `offline-shell-${CACHE_VERSION}`;
const STATIC_CACHE = `static-${CACHE_VERSION}`;
const IMAGE_CACHE = `images-${CACHE_VERSION}`;

const OFFLINE_URL = '/offline';

// 유효한 캐시 이름 목록
const VALID_CACHES = [OFFLINE_CACHE, STATIC_CACHE, IMAGE_CACHE];

self.addEventListener('install', (event) => {
  // 오프라인 페이지 프리캐싱
  const cacheOfflineShell = caches
    .open(OFFLINE_CACHE)
    .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
    .catch(() => undefined);
  event.waitUntil(Promise.resolve(cacheOfflineShell).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // 구버전 캐시 정리 (현재 버전 캐시만 유지)
  const cleanup = caches.keys().then((keys) =>
    Promise.all(
      keys
        .filter((key) => !VALID_CACHES.includes(key))
        .map((key) => caches.delete(key))
    )
  );
  event.waitUntil(Promise.resolve(cleanup).then(() => self.clients.claim()));
});

/**
 * 푸시 알림 클릭 대상 URL을 same-origin 내부 경로(/...)로 제한한다.
 * 외부 URL, 프로토콜 상대 URL(//...), 백슬래시, 제어문자는 차단한다.
 */
function parseSafeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin !== self.location.origin || parsed.pathname.startsWith('//')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// 푸시 수신 핸들러: 서버에서 전달한 JSON {title, body, url?}
self.addEventListener('push', (event) => {
  let payload = { title: '알림', body: '', url: undefined };
  try {
    if (event.data) {
      const data = event.data.json();
      payload = { ...payload, ...data };
    }
  } catch {
    // ignore malformed payload
  }
  const title = payload.title || '알림';
  const parsedUrl = parseSafeNotificationUrl(payload.url);
  const safePath = parsedUrl ? `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}` : undefined;
  const options = {
    body: payload.body || '',
    data: { url: safePath }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

// 클릭 시 포커스/열기 (same-origin 검증된 절대 href로만 이동)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification.data && event.notification.data.url;
  const parsedUrl = parseSafeNotificationUrl(rawUrl);
  if (!parsedUrl) return;
  const url = parsedUrl.href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(url);
      }
    })
  );
});

// 클라이언트에서 SKIP_WAITING 메시지 수신 시 즉시 활성화
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/**
 * 요청 URL 패턴 매칭 헬퍼
 */
function isStaticAsset(url) {
  return /\/_next\/static\//.test(url.pathname) || /\.(js|css|woff2?)$/.test(url.pathname);
}

function isImage(url) {
  return /\.(png|jpg|jpeg|gif|webp|avif|svg|ico)$/.test(url.pathname) || url.pathname.startsWith('/images/');
}

function isAppIconAsset(url) {
  return url.pathname.startsWith('/icons/') || url.pathname === '/favicon.ico' || url.pathname === '/favicon.svg';
}

/**
 * Cache First 전략 — 정적 자산용
 * 캐시 히트 시 즉시 반환, 미스 시 네트워크 요청 후 캐싱
 */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    // 네트워크 실패 + 캐시 미스 시 에러 응답
    return new Response('Network error', { status: 503, statusText: 'Service Unavailable' });
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // 같은 origin의 요청만 처리
  if (url.origin !== self.location.origin) {
    return;
  }

  // GET 요청만 캐싱
  if (event.request.method !== 'GET') {
    return;
  }

  // 네비게이션 요청 — 오프라인 폴백
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cache = await caches.open(OFFLINE_CACHE);
        const cachedResponse = await cache.match(OFFLINE_URL);
        if (cachedResponse) {
          return cachedResponse;
        }
        return Response.redirect(OFFLINE_URL, 302);
      })
    );
    return;
  }

  // 정적 자산 — Cache First
  if (isStaticAsset(url)) {
    event.respondWith(cacheFirst(event.request, STATIC_CACHE));
    return;
  }

  // 이미지 — Cache First
  if (isImage(url)) {
    // PWA 아이콘/파비콘은 최신 반영이 중요해 SW 이미지 캐시 대상에서 제외
    if (isAppIconAsset(url)) {
      return;
    }
    event.respondWith(cacheFirst(event.request, IMAGE_CACHE));
    return;
  }

  // API 및 기타 요청 — 캐싱 안함 (네트워크 직접 요청)
});
