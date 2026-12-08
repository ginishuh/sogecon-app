"use client";

import type { Route } from 'next';
import Link from 'next/link';
import React, { useEffect, useId, useRef, useState } from 'react';

interface DropdownItem {
  href: Route;
  label: string;
}

interface HeaderDropdownProps {
  label: string;
  items: readonly DropdownItem[];
  variant?: 'default' | 'admin';
  align?: 'left' | 'right';
}

/**
 * 헤더 드롭다운 메뉴 컴포넌트
 * SiteHeader 복잡도 감소를 위해 분리
 */
export function HeaderDropdown({ label, items, variant = 'default', align = 'left' }: HeaderDropdownProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node | null)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const nextFocused = event.relatedTarget as Node | null;
    if (!event.currentTarget.contains(nextFocused)) {
      setOpen(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    }
  };

  const buttonClass = variant === 'admin'
    ? 'flex min-h-11 items-center gap-1 rounded-md px-2 py-2 font-kopub text-base text-brand-700 transition-colors hover:text-brand-800 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2'
    : 'flex min-h-11 items-center gap-1 rounded-md px-2 py-2 font-kopub text-base text-neutral-ink transition-colors hover:text-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2';

  const alignClass = align === 'right' ? 'right-0' : 'left-0';

  return (
    <div
      ref={wrapperRef}
      className="relative"
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((prev) => !prev)}
        className={buttonClass}
      >
        {label}
        <svg
          aria-hidden="true"
          className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          id={menuId}
          className={`absolute top-full ${alignClass} mt-1 w-44 rounded-lg border border-neutral-border bg-white py-1 shadow-lg z-50`}
        >
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-md px-4 py-2 font-kopub text-sm text-neutral-ink no-underline hover:bg-neutral-subtle hover:text-brand-700 hover:no-underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2"
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
