import React, { useCallback, useId, useMemo, useRef, useState } from 'react';

export interface TabItem {
  id: string;
  label: string;
  content: React.ReactNode;
  disabled?: boolean;
}

export interface TabsProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items: TabItem[];
  index?: number;
  defaultIndex?: number;
  onChange?: (index: number) => void;
  variant?: 'default' | 'editorial';
}

/** 접근성 탭 — 키보드 좌/우/홈/엔드, aria-selected/controls 연결 */
export function Tabs({ items, index: controlledIndex, defaultIndex = 0, onChange, className, variant = 'default', ...rest }: TabsProps) {
  const [uncontrolledIndex, setUncontrolledIndex] = useState(() => {
    const firstEnabled = items.findIndex((t) => !t.disabled);
    const isValidDefault =
      defaultIndex >= 0 &&
      defaultIndex < items.length &&
      !items[defaultIndex]?.disabled;
    if (isValidDefault) return defaultIndex;
    return firstEnabled >= 0 ? firstEnabled : 0;
  });
  const index = controlledIndex ?? uncontrolledIndex;
  const uid = useId();
  const tabsRef = useRef<Array<HTMLButtonElement | null>>([]);

  const selectIndex = useCallback(
    (target: number) => {
      const idx = Math.max(0, Math.min(items.length - 1, target));
      if (controlledIndex === undefined) {
        setUncontrolledIndex(idx);
      }
      onChange?.(idx);
      tabsRef.current[idx]?.focus();
    },
    [controlledIndex, items.length, onChange],
  );

  const move = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      let next = index;
      for (let i = 0; i < items.length; i += 1) {
        next = (next + delta + items.length) % items.length;
        if (!items[next]?.disabled) break;
      }
      selectIndex(next);
    },
    [index, items, selectIndex],
  );

  const firstEnabled = useCallback(() => items.findIndex((t) => !t.disabled), [items]);
  const lastEnabled = useCallback(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (!items[i]?.disabled) return i;
    }
    return Math.max(0, items.length - 1);
  }, [items]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    const handlers: Record<string, () => void> = {
      ArrowRight: () => move(1),
      ArrowLeft: () => move(-1),
      Home: () => selectIndex(Math.max(0, firstEnabled() ?? 0)),
      End: () => selectIndex(lastEnabled()),
    };
    const fn = handlers[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  }, [firstEnabled, lastEnabled, move, selectIndex]);

  const ids = useMemo(
    () =>
      items.map((t) => ({
        tabId: `tab-${uid}-${t.id}`,
        panelId: `tabpanel-${uid}-${t.id}`,
      })),
    [items, uid],
  );

  return (
    <div className={['min-w-0', className].filter(Boolean).join(' ')} {...rest}>
      <div
        role="tablist"
        aria-label={rest['aria-label']}
        className={variant === 'editorial'
          ? 'flex max-w-full gap-5 overflow-x-auto border-b border-neutral-border px-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-8'
          : 'flex max-w-full gap-2 overflow-x-auto border-b border-neutral-border'}
        onKeyDown={onKeyDown}
      >
        {items.map((t, i) => {
          const selected = i === index;
          const { tabId, panelId } = ids[i]!;
          return (
            <button
              key={t.id}
              id={tabId}
              role="tab"
              ref={(el) => {
                tabsRef.current[i] = el;
              }}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              disabled={t.disabled}
              className={variant === 'editorial'
                ? [
                    'min-h-12 min-w-11 shrink-0 border-b-2 px-2 py-3 text-sm font-medium transition-colors',
                    selected
                      ? 'border-brand-700 text-brand-700'
                      : 'border-transparent text-text-muted hover:text-text-primary',
                  ].join(' ')
                : [
                    'min-h-11 min-w-11 shrink-0 rounded-t-md px-3 py-2 text-sm font-medium',
                    selected
                      ? 'bg-surface text-text-primary border-x border-t border-neutral-border -mb-px'
                      : 'text-text-muted hover:text-text-primary',
                  ].join(' ')}
              onClick={() => {
                if (t.disabled) return;
                if (controlledIndex === undefined) {
                  setUncontrolledIndex(i);
                }
                onChange?.(i);
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {items.map((t, i) => {
        const selected = i === index;
        const { tabId, panelId } = ids[i]!;
        return (
          <div
            key={t.id}
            id={panelId}
            role="tabpanel"
            aria-labelledby={tabId}
            hidden={!selected}
            className={variant === 'editorial' ? 'pt-5' : 'rounded-b-md border border-neutral-border p-4'}
          >
            {selected ? t.content : null}
          </div>
        );
      })}
    </div>
  );
}

export default Tabs;
