import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SwUpdateProvider } from '../app/contexts/sw-update-context';
import { ServiceWorkerRegister } from '../app/sw-register';

vi.mock('../lib/sw', () => ({
  isServiceWorkerEnabled: () => true,
}));

function createMockRegistration() {
  const target = new EventTarget();
  const registration = {
    waiting: null as ServiceWorker | null,
    installing: null as ServiceWorker | null,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  return registration;
}

describe('ServiceWorkerRegister controllerchange 리로드 가드', () => {
  const originalLocation = window.location;
  const originalServiceWorker = navigator.serviceWorker;
  let reloadMock: ReturnType<typeof vi.fn>;
  let swEvents: EventTarget;
  let controllerValue: ServiceWorker | null;
  let registerMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    reloadMock = vi.fn();
    swEvents = new EventTarget();
    controllerValue = null;
    registerMock = vi.fn().mockResolvedValue(createMockRegistration());

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadMock },
    });

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        get controller() {
          return controllerValue;
        },
        register: registerMock,
        addEventListener: swEvents.addEventListener.bind(swEvents),
        removeEventListener: swEvents.removeEventListener.bind(swEvents),
      },
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: originalServiceWorker,
    });
    vi.restoreAllMocks();
  });

  it('최초 설치(controller 없음) 직후 controllerchange에서는 리로드하지 않고 이후 업데이트에서만 리로드한다', async () => {
    render(
      <SwUpdateProvider>
        <ServiceWorkerRegister />
      </SwUpdateProvider>,
    );

    // 1) 최초 설치로 clients.claim() 발생 -> 리로드 금지
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).not.toHaveBeenCalled();

    // 2) 이후 새 SW 교체로 두 번째 controllerchange 발생 -> 1회 리로드
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).toHaveBeenCalledTimes(1);

    // 3) 중복 이벤트에서는 추가 리로드 금지
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it('기존 controller가 있던 재방문 탭에서는 controllerchange 시 1회 리로드한다', () => {
    controllerValue = {} as ServiceWorker;

    render(
      <SwUpdateProvider>
        <ServiceWorkerRegister />
      </SwUpdateProvider>,
    );

    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it('register() 대기 중 첫 claim이 먼저 와도 놓치지 않아 다음 실제 업데이트에서 1회 리로드한다', async () => {
    let resolveRegister!: (reg: ReturnType<typeof createMockRegistration>) => void;
    registerMock.mockReturnValueOnce(
      new Promise<ReturnType<typeof createMockRegistration>>((resolve) => {
        resolveRegister = resolve;
      }),
    );

    render(
      <SwUpdateProvider>
        <ServiceWorkerRegister />
      </SwUpdateProvider>,
    );

    // register() 대기 중 최초 claim 발생 -> 리로드하지 않고 hadController만 승격
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).not.toHaveBeenCalled();

    resolveRegister(createMockRegistration());
    await Promise.resolve();

    // 이후 실제 SW 업데이트 발생 -> 정상적으로 1회 리로드
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it('register() 대기 중 unmount되면 늦게 완료된 등록과 후속 이벤트가 리로드나 리스너 등록을 일으키지 않는다', async () => {
    let resolveRegister!: (reg: ReturnType<typeof createMockRegistration>) => void;
    registerMock.mockReturnValueOnce(
      new Promise<ReturnType<typeof createMockRegistration>>((resolve) => {
        resolveRegister = resolve;
      }),
    );

    const reg = createMockRegistration();
    const addSpy = vi.spyOn(reg, 'addEventListener');

    const { unmount } = render(
      <SwUpdateProvider>
        <ServiceWorkerRegister />
      </SwUpdateProvider>,
    );
    unmount();

    resolveRegister(reg);
    await Promise.resolve();

    expect(addSpy).not.toHaveBeenCalled();
    swEvents.dispatchEvent(new Event('controllerchange'));
    swEvents.dispatchEvent(new Event('controllerchange'));
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it('navigator.serviceWorker 속성이 undefined여도 예외 없이 안전하게 종료한다', () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: undefined,
    });

    expect(() =>
      render(
        <SwUpdateProvider>
          <ServiceWorkerRegister />
        </SwUpdateProvider>,
      ),
    ).not.toThrow();
    expect(reloadMock).not.toHaveBeenCalled();
  });
});
