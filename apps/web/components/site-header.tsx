"use client";

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import React, { useState } from 'react';
import Drawer from './ui/drawer';
import { useAuth } from '../hooks/useAuth';
import { LazyDrawerMenu } from './lazy';
import { logoutAll } from '../services/auth';
import { HeaderDropdown } from './header-dropdown';
import { hasPermissionSession, isAdminSession } from '../lib/rbac';
import { ADMIN_NAV_LINKS } from './admin-nav-links';
import { InstallAppButton } from './install-app-button';
import { HeaderNotifyCTA } from './header-notify-cta';
import { MEMBER_LANGUAGE } from '../lib/member-language';
import { getNavMatch, type SearchParamsReader } from '../lib/nav-match';

const ABOUT_ITEMS = [
  { href: '/about/greeting', label: '총동문회장 인사말' },
  { href: '/about/dean-greeting', label: '대학원장 인사말' },
  { href: '/about/org', label: '조직도' },
  { href: '/about/class-presidents', label: '역대 원우회장' },
  { href: '/about/history', label: '연혁' },
  { href: '/about/programs', label: '정규 행사' },
  { href: '/posts?category=notice', label: '공지사항' },
] as const;

const NAV_LINKS = [
  { href: '/posts', label: '소식' },
  { href: '/board', label: '게시판' },
  { href: '/events', label: '행사 일정' },
  { href: '/directory', label: '동문 수첩' },
] as const;

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { status, data } = useAuth();
  const isAdmin = status === 'authorized' && isAdminSession(data);
  const adminItems = isAdmin
    ? ADMIN_NAV_LINKS
        .filter((item) =>
          item.permission == null
            ? true
            : hasPermissionSession(data, item.permission)
        )
        .map(({ href, label }) => ({ href, label }))
    : [];

  return (
    <header className="border-b-2 border-brand-700 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-6">
        {/* 로고 */}
        <Link href="/" className="flex min-h-11 min-w-0 items-center gap-2 text-brand-primary no-underline hover:no-underline" aria-label="홈으로">
          <Image src="/images/brand/sogang-signature.png" alt="서강대학교" width={150} height={50} className="h-auto w-[100px] lg:w-[150px]" priority />
          <span className="font-kopub text-lg tracking-tight text-neutral-ink lg:text-xl truncate">
            경제대학원 총동문회
          </span>
        </Link>

        {/* 데스크톱 네비게이션 */}
        <nav className="site-header__desktop-nav hidden lg:flex items-center gap-0.5" aria-label="주요 메뉴">
          <HeaderDropdown
            label="총동문회 소개"
            items={ABOUT_ITEMS}
            pathname={pathname}
            searchParams={searchParams}
          />
          {NAV_LINKS.map((item) => {
            const match = getNavMatch(pathname, searchParams, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={match === 'page' ? 'page' : undefined}
                className={`inline-flex min-h-11 items-center rounded-md px-2 py-2 font-kopub text-base no-underline transition-colors hover:text-brand-700 hover:no-underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 ${
                  match ? 'font-semibold text-brand-700' : 'text-neutral-ink'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
          {adminItems.length > 0 ? (
            <HeaderDropdown
              label="관리자"
              items={adminItems}
              pathname={pathname}
              searchParams={searchParams}
              variant="admin"
              align="right"
            />
          ) : null}
        </nav>

        {/* 데스크톱 우측 버튼들 */}
        <DesktopAuthButtons status={status} name={data?.name} pathname={pathname} searchParams={searchParams} />

        {/* 모바일 햄버거 버튼 */}
        <button
          type="button"
          className="site-header__hamburger inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-brand-200 p-0 text-sm text-brand-700 transition hover:bg-brand-50 hover:text-brand-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-700 lg:hidden"
          aria-controls="primary-navigation"
          aria-expanded={open}
          aria-label={open ? '전체 메뉴 닫기' : '전체 메뉴 열기'}
          onClick={() => setOpen((v) => !v)}
        >
          <svg aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            {open ? (
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            )}
          </svg>
        </button>
      </div>
      <Drawer open={open} onClose={() => setOpen(false)} title="메뉴" side="right">
        <LazyDrawerMenu status={status} onClose={() => setOpen(false)} />
      </Drawer>
    </header>
  );
}

/** 데스크톱 우측 인증 버튼 영역 */
function DesktopAuthButtons({
  status,
  name,
  pathname,
  searchParams,
}: {
  status: string;
  name?: string;
  pathname: string | null;
  searchParams: SearchParamsReader;
}) {
  if (status === 'loading') {
    return (
      <div className="site-header__auth hidden lg:flex items-center gap-2" aria-hidden="true">
        <span className="inline-block h-11 w-24 animate-pulse rounded-lg bg-surface-raised" />
      </div>
    );
  }
  if (status === 'authorized') {
    const meMatch = getNavMatch(pathname, searchParams, '/me');
    return (
      <div className="site-header__auth hidden lg:flex items-center gap-2">
        <InstallAppButton />
        <HeaderNotifyCTA />
        <Link
          href="/me"
          aria-current={meMatch === 'page' ? 'page' : undefined}
          className={`flex min-h-11 items-center gap-1.5 rounded-md px-3 py-2 text-sm no-underline transition-colors hover:text-brand-700 hover:no-underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 ${
            meMatch ? 'font-semibold text-brand-700' : 'text-neutral-ink'
          }`}
        >
          <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 14a6 6 0 0 1 12 0" strokeLinecap="round" />
          </svg>
          {name || '내 정보'}
        </Link>
        <button
          type="button"
          onClick={() => {
            void logoutAll().finally(() => {
              window.location.href = '/login';
            });
          }}
          className="inline-flex min-h-11 items-center rounded-md px-3 py-2 text-sm text-neutral-muted transition-colors hover:text-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
        >
          로그아웃
        </button>
      </div>
    );
  }

  return (
    <div className="site-header__auth hidden lg:flex items-center gap-2">
      <InstallAppButton />
      <Link
        href="/login"
        className="inline-flex min-h-11 items-center rounded-lg bg-brand-700 px-3 py-2 text-sm text-white no-underline transition-colors hover:bg-brand-800 hover:text-white hover:no-underline"
      >
        로그인
      </Link>
      <Link
        href="/signup"
        className="inline-flex min-h-11 items-center rounded-lg border border-brand-700 px-3 py-2 text-sm text-brand-700 no-underline transition-colors hover:bg-brand-50 hover:no-underline"
      >
        {MEMBER_LANGUAGE.signup}
      </Link>
      <Link href="/activate" className="inline-flex min-h-11 items-center px-2 text-xs text-text-secondary underline">
        {MEMBER_LANGUAGE.activation}
      </Link>
    </div>
  );
}
