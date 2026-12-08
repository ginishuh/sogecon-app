import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

type Listener = (event: Record<string, unknown>) => void;

function createServiceWorkerHarness(clientWindows?: Array<{ navigate: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> }>) {
  const listeners = new Map<string, Listener>();
  const navigate = vi.fn();
  const focus = vi.fn();
  const openWindow = vi.fn();
  const showNotification = vi.fn();
  const windows = clientWindows ?? [{ navigate, focus }];

  const swSelf = {
    location: { origin: 'https://sogangeconomics.com' },
    addEventListener: (type: string, fn: Listener) => {
      listeners.set(type, fn);
    },
    skipWaiting: vi.fn(),
    registration: { showNotification },
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn().mockResolvedValue(windows),
      openWindow,
    },
  };

  const source = readFileSync(resolve(__dirname, '../public/sw.js'), 'utf8');
  vm.runInNewContext(source, { self: swSelf, URL, caches: {}, Response, Request, fetch: vi.fn() });

  return { listeners, navigate, focus, openWindow, showNotification };
}

describe('Service Worker 푸시 URL 보안 검증 (SEC-11)', () => {
  it('허용된 same-origin 내부 경로는 검증된 절대 href로 기존 창 탐색 또는 새 창 열기를 수행한다', async () => {
    const { listeners, navigate, focus } = createServiceWorkerHarness();
    const clickHandler = listeners.get('notificationclick');
    expect(clickHandler).toBeDefined();

    const waits: Promise<unknown>[] = [];
    clickHandler!({
      notification: { close: vi.fn(), data: { url: '/events/42?tab=info#rsvp' } },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.all(waits);

    expect(navigate).toHaveBeenCalledWith('https://sogangeconomics.com/events/42?tab=info#rsvp');
    expect(focus).toHaveBeenCalledTimes(1);

    // push → notificationclick 왕복에서 열린 창이 없을 때 openWindow도 검증된 same-origin 절대 URL로 연다
    const emptyHarness = createServiceWorkerHarness([]);
    const pushWaits: Promise<unknown>[] = [];
    emptyHarness.listeners.get('push')!({
      data: { json: () => ({ title: '행사', body: '안내', url: '/events/42?tab=info#rsvp' }) },
      waitUntil: (p: Promise<unknown>) => pushWaits.push(p),
    });
    await Promise.all(pushWaits);
    const savedOptions = emptyHarness.showNotification.mock.calls[0]?.[1] as { data: { url?: string } };
    expect(savedOptions.data.url).toBe('/events/42?tab=info#rsvp');

    const emptyWaits: Promise<unknown>[] = [];
    emptyHarness.listeners.get('notificationclick')!({
      notification: { close: vi.fn(), data: savedOptions.data },
      waitUntil: (p: Promise<unknown>) => emptyWaits.push(p),
    });
    await Promise.all(emptyWaits);
    expect(emptyHarness.openWindow).toHaveBeenCalledWith(
      'https://sogangeconomics.com/events/42?tab=info#rsvp',
    );
  });

  it.each([
    'https://evil.example.com/phish',
    '//evil.example.com/phish',
    '/.//evil.example.com/phish',
    '/a/..//evil.example.com/phish',
    '/\\evil.example.com',
    'javascript:alert(1)',
    'events/42',
    '/events/42\r\nSet-Cookie: a=b',
  ])('비허용·정규화 우회 URL(%s)은 push 저장과 빈 창 notificationclick(openWindow) 모두에서 차단한다', async (badUrl) => {
    const { listeners, navigate, openWindow, showNotification } = createServiceWorkerHarness([]);

    const pushWaits: Promise<unknown>[] = [];
    listeners.get('push')!({
      data: { json: () => ({ title: '공지', body: '내용', url: badUrl }) },
      waitUntil: (p: Promise<unknown>) => pushWaits.push(p),
    });
    await Promise.all(pushWaits);
    expect(showNotification).toHaveBeenCalledWith(
      '공지',
      expect.objectContaining({ data: { url: undefined } }),
    );

    // 업데이트 전 표시된 레거시 알림 데이터로 열린 창이 없는 상태에서 클릭해도 openWindow가 호출되지 않는다
    const clickWaits: Promise<unknown>[] = [];
    listeners.get('notificationclick')!({
      notification: { close: vi.fn(), data: { url: badUrl } },
      waitUntil: (p: Promise<unknown>) => clickWaits.push(p),
    });
    await Promise.all(clickWaits);
    expect(navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });
});
