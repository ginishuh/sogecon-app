'use client';

import { useEffect } from 'react';
import { useSwUpdate, setWaitingWorker } from './contexts/sw-update-context';
import { isServiceWorkerEnabled } from '../lib/sw';

export function ServiceWorkerRegister() {
  const { setUpdateAvailable } = useSwUpdate();

  useEffect(() => {
    const serviceWorker: ServiceWorkerContainer | undefined =
      typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (serviceWorker == null || typeof serviceWorker.register !== 'function') {
      return;
    }

    // 개발환경(RSC 스트리밍 중)에서는 기존에 등록된 SW가 스트림을 끊는 케이스가 있어 기본 비활성화합니다.
    // NEXT_PUBLIC_ENABLE_SW=1 로 강제 등록 가능. 비활성화 시 기존 SW가 있다면 해제(unregister).
    const enable = isServiceWorkerEnabled();
    if (!enable) {
      // best-effort unregister without forcing a reload
      void serviceWorker.getRegistrations().then((regs) => {
        regs.forEach((r) => r.unregister());
      });
      return;
    }

    let cancelled = false;
    let registration: ServiceWorkerRegistration | null = null;
    let installingWorker: ServiceWorker | null = null;
    let handleUpdateFound: (() => void) | null = null;
    let handleStateChange: (() => void) | null = null;
    let refreshing = false;
    // 최초 설치 시 clients.claim()으로 발생하는 controllerchange에서는 리로드하지 않는다.
    // (/activate?token=..., /reset-password#token=... 등 replaceState 직후 토큰 유실 방지)
    let hadController = Boolean(serviceWorker.controller);

    const handleControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };

    // controller 스냅샷과 같은 동기 구간에서 구독해야 register() 대기 중 발생한 첫 claim을 놓치지 않는다.
    serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const detachWorkerListeners = () => {
      if (installingWorker && handleStateChange) {
        installingWorker.removeEventListener('statechange', handleStateChange);
      }
      installingWorker = null;
      handleStateChange = null;
    };

    const register = async () => {
      try {
        const reg = await serviceWorker.register('/sw.js');
        if (cancelled) return;
        registration = reg;

        // 이미 대기 중인 SW가 있으면 업데이트 가능 상태로 설정
        if (reg.waiting) {
          setWaitingWorker(reg.waiting);
          setUpdateAvailable(true);
        }

        // 새 SW 설치 감지
        handleUpdateFound = () => {
          if (cancelled) return;
          detachWorkerListeners();
          const newWorker = reg.installing;
          if (!newWorker) return;

          installingWorker = newWorker;
          handleStateChange = () => {
            if (cancelled) return;
            // 새 SW가 installed 상태이고, 이미 활성화된 controller가 있으면 업데이트
            if (newWorker.state === 'installed' && serviceWorker.controller) {
              setWaitingWorker(newWorker);
              setUpdateAvailable(true);
            }
          };

          newWorker.addEventListener('statechange', handleStateChange, { once: true });
        };

        reg.addEventListener('updatefound', handleUpdateFound, { once: true });
      } catch {
        return;
      }
    };

    void register();

    return () => {
      cancelled = true;
      serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      if (registration && handleUpdateFound) {
        registration.removeEventListener('updatefound', handleUpdateFound);
      }
      detachWorkerListeners();
    };
  }, [setUpdateAvailable]);

  return null;
}
