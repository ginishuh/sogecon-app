"use client";

// 전역 알림 토스트 (자동 소거 + 호버/포커스 일시정지 + 수동 닫기)

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

type ToastType = 'success' | 'error' | 'info';
type Toast = { id: number; message: string; type: ToastType; durationMs: number };

type ToastContextValue = {
  show: (message: string, opts?: { type?: ToastType; durationMs?: number }) => void;
};

const DEFAULT_DURATION_MS = 3500;
const ERROR_DURATION_MS = 5500;

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('ToastProvider가 필요합니다.');
  return ctx;
}

function ToastCard({
  toast,
  onDismiss,
  onPause,
  onResume,
}: {
  toast: Toast;
  onDismiss: (id: number) => void;
  onPause: (id: number) => void;
  onResume: (toast: Toast) => void;
}) {
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const toneClass =
    toast.type === 'error'
      ? 'bg-state-error text-text-inverse'
      : toast.type === 'success'
        ? 'bg-state-success text-text-inverse'
        : 'bg-text-primary text-text-inverse';

  const resumeIfIdle = () => {
    if (!hoveredRef.current && !focusedRef.current) {
      onResume(toast);
    }
  };

  return (
    <div
      onMouseEnter={() => {
        hoveredRef.current = true;
        onPause(toast.id);
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        resumeIfIdle();
      }}
      onFocus={() => {
        focusedRef.current = true;
        onPause(toast.id);
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        focusedRef.current = false;
        resumeIfIdle();
      }}
      className={`pointer-events-auto flex items-center justify-between gap-2 rounded-lg py-2 pl-4 pr-1 text-sm font-medium shadow-md ${toneClass}`}
    >
      <span className="min-w-0 flex-1 break-words py-1">{toast.message}</span>
      <button
        type="button"
        aria-label="알림 닫기"
        onClick={() => onDismiss(toast.id)}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-base leading-none text-text-inverse/90 hover:bg-white/15 hover:text-text-inverse focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white"
      >
        ×
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());

  const clearTimer = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback((id: number) => {
    clearTimer(id);
    setToasts((queue) => queue.filter((t) => t.id !== id));
  }, [clearTimer]);

  const scheduleDismiss = useCallback((toast: Toast) => {
    clearTimer(toast.id);
    const timer = window.setTimeout(() => {
      dismiss(toast.id);
    }, toast.durationMs);
    timersRef.current.set(toast.id, timer);
  }, [clearTimer, dismiss]);

  const show = useCallback((message: string, opts?: { type?: ToastType; durationMs?: number }) => {
    const type: ToastType = opts?.type ?? 'info';
    const durationMs = opts?.durationMs ?? (type === 'error' ? ERROR_DURATION_MS : DEFAULT_DURATION_MS);
    const toast: Toast = { id: Date.now() + Math.random(), message, type, durationMs };
    setToasts((queue) => [...queue, toast]);
    scheduleDismiss(toast);
  }, [scheduleDismiss]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-label="알림" className="pointer-events-none fixed inset-x-4 top-4 z-50 space-y-2 sm:left-auto sm:right-4 sm:w-full sm:max-w-sm">
        <div role="status" aria-live="polite" aria-atomic="true" className="space-y-2">
          {toasts.filter((toast) => toast.type !== 'error').map((toast) => (
            <ToastCard
              key={toast.id}
              toast={toast}
              onDismiss={dismiss}
              onPause={clearTimer}
              onResume={scheduleDismiss}
            />
          ))}
        </div>
        <div role="alert" aria-live="assertive" aria-atomic="true" className="space-y-2">
          {toasts.filter((toast) => toast.type === 'error').map((toast) => (
            <ToastCard
              key={toast.id}
              toast={toast}
              onDismiss={dismiss}
              onPause={clearTimer}
              onResume={scheduleDismiss}
            />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
