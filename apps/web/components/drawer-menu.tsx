import React, { useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { RequireAdmin } from './require-admin';
import { NotifyCTA } from './notify-cta';
import { logoutAll } from '../services/auth';
import { useAuth } from '../hooks/useAuth';
import { ADMIN_NAV_LINKS } from './admin-nav-links';
import { InstallAppButton } from './install-app-button';
import {
  hasPermissionSession,
  isAdminSession,
} from '../lib/rbac';
import { MEMBER_LANGUAGE } from '../lib/member-language';
import { getNavMatch, type SearchParamsReader } from '../lib/nav-match';

type LinkItem = {
  href: Route;
  label: string;
};

const ABOUT_LINKS: LinkItem[] = [
  { href: '/about/greeting', label: '총동문회장 인사말' },
  { href: '/about/dean-greeting', label: '대학원장 인사말' },
  { href: '/about/org', label: '조직도' },
  { href: '/about/class-presidents', label: '역대 원우회장' },
  { href: '/about/history', label: '연혁' },
  { href: '/about/programs', label: '정규 행사' },
  { href: '/posts?category=notice', label: '공지사항' }
];

const SUPPORT_LINKS: LinkItem[] = [
  { href: '/faq', label: '자주 묻는 질문' },
  { href: '/support/contact', label: '문의하기' },
  { href: '/terms', label: '이용약관' },
  { href: '/privacy', label: '개인정보처리방침' }
];

type DrawerMenuProps = {
  status: 'loading' | 'authorized' | 'unauthorized' | 'error';
  onClose: () => void;
};

const NAV_ITEM_CLASS =
  'flex min-h-11 items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm transition-colors hover:bg-neutral-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400';

const SUB_ITEM_CLASS =
  'flex min-h-11 items-center rounded-[10px] px-3 py-2 text-sm transition-colors hover:bg-neutral-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400';

function DrawerAuthSection({
  status,
  pathname,
  searchParams,
  onClose,
  onLogout,
}: {
  status: DrawerMenuProps['status'];
  pathname: string | null;
  searchParams: SearchParamsReader;
  onClose: () => void;
  onLogout: () => void;
}) {
  if (status === 'loading') {
    return (
      <div className="border-b border-neutral-border pb-4" aria-hidden="true">
        <div className="h-11 w-full animate-pulse rounded-[10px] bg-surface-raised" />
      </div>
    );
  }
  if (status !== 'authorized') {
    return (
      <div className="border-b border-neutral-border pb-4">
        <div className="flex gap-2">
          <Link
            href="/login"
            onClick={onClose}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[10px] bg-brand-primary px-3 py-2.5 text-sm text-white no-underline transition-colors hover:bg-brand-800 hover:text-white hover:no-underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 14a6 6 0 0 1 12 0" strokeLinecap="round" />
            </svg>
            로그인
          </Link>
          <Link
            href="/signup"
            onClick={onClose}
            className="flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-[10px] border border-brand-primary px-3 py-2.5 text-sm text-brand-primary transition-colors hover:bg-brand-primary/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            {MEMBER_LANGUAGE.signup}
          </Link>
        </div>
        <Link
          href="/activate"
          onClick={onClose}
          className="mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-[10px] text-center text-xs text-text-secondary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
        >
          승인받은 뒤 {MEMBER_LANGUAGE.activation}
        </Link>
      </div>
    );
  }
  return (
    <div className="flex gap-2 border-b border-neutral-border pb-4">
      <Link
        href="/me"
        onClick={onClose}
        aria-current={getNavMatch(pathname, searchParams, '/me') === 'page' ? 'page' : undefined}
        className="flex min-h-11 flex-1 items-center justify-center rounded-[10px] border border-brand-primary px-3 py-2.5 text-sm text-brand-primary transition-colors hover:bg-brand-primary/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
      >
        내 정보
      </Link>
      <button
        type="button"
        onClick={onLogout}
        className="flex min-h-11 flex-1 items-center justify-center rounded-[10px] bg-neutral-muted px-3 py-2.5 text-sm text-white transition-colors hover:bg-neutral-ink focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
      >
        로그아웃
      </button>
    </div>
  );
}

function DrawerAccordion({
  id,
  label,
  icon,
  open,
  links,
  pathname,
  searchParams,
  onToggle,
  onClose,
}: {
  id: string;
  label: string;
  icon: React.ReactNode;
  open: boolean;
  links: readonly LinkItem[];
  pathname: string | null;
  searchParams: SearchParamsReader;
  onToggle: () => void;
  onClose: () => void;
}) {
  const hasActiveChild = links.some((link) => getNavMatch(pathname, searchParams, link.href) !== null);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 text-sm transition-colors hover:bg-neutral-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 ${
          hasActiveChild ? 'font-semibold text-brand-700' : 'text-neutral-ink'
        }`}
      >
        <div className="flex items-center gap-3">
          {icon}
          {label}
        </div>
        <svg
          aria-hidden="true"
          className={`size-4 text-neutral-muted transition-transform ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul id={id} className="ml-8 mt-1 space-y-1">
          {links.map((link) => {
            const match = getNavMatch(pathname, searchParams, link.href);
            return (
              <li key={link.href}>
                <Link
                  href={link.href}
                  onClick={onClose}
                  aria-current={match === 'page' ? 'page' : undefined}
                  className={`${SUB_ITEM_CLASS} ${match ? 'font-semibold text-brand-700' : 'text-neutral-muted'}`}
                >
                  {link.label}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Drawer 내부 메뉴 컴포넌트
 */
export function DrawerMenu({ status, onClose }: DrawerMenuProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: session } = useAuth();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const adminLinks = ADMIN_NAV_LINKS.filter((link) =>
    link.permission == null
      ? isAdminSession(session)
      : hasPermissionSession(session, link.permission)
  );
  const directoryMatch = getNavMatch(pathname, searchParams, '/directory');
  const postsMatch = getNavMatch(pathname, searchParams, '/posts');
  const boardMatch = getNavMatch(pathname, searchParams, '/board');
  const eventsMatch = getNavMatch(pathname, searchParams, '/events');

  const handleLogout = () => {
    onClose();
    void logoutAll().finally(() => {
      router.push('/login');
    });
  };

  return (
    <nav id="primary-navigation" aria-label="전체 메뉴" className="flex h-full flex-col gap-4 overflow-y-auto">
      <DrawerAuthSection status={status} pathname={pathname} searchParams={searchParams} onClose={onClose} onLogout={handleLogout} />

      <Link
        href="/directory"
        onClick={onClose}
        aria-current={directoryMatch === 'page' ? 'page' : undefined}
        className={`${NAV_ITEM_CLASS} ${directoryMatch ? 'font-semibold text-brand-700' : 'text-neutral-ink'}`}
      >
        <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 2h10a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" />
          <path d="M7 6h6M7 10h4" />
        </svg>
        동문 수첩
      </Link>

      <DrawerAccordion
        id="drawer-about-links"
        label="총동문회 소개"
        open={aboutOpen}
        links={ABOUT_LINKS}
        pathname={pathname}
        searchParams={searchParams}
        onToggle={() => setAboutOpen((prev) => !prev)}
        onClose={onClose}
        icon={(
          <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M4 13.33L10 4l6 9.33v6.67a1.33 1.33 0 0 1-1.33 1.33H5.33A1.33 1.33 0 0 1 4 20v-6.67Z" />
            <path d="M8 20v-6.67h4V20" />
          </svg>
        )}
      />

      <Link
        href="/posts"
        onClick={onClose}
        aria-current={postsMatch === 'page' ? 'page' : undefined}
        className={`${NAV_ITEM_CLASS} ${postsMatch ? 'font-semibold text-brand-700' : 'text-neutral-ink'}`}
      >
        <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2.67" y="2.67" width="14" height="14.67" rx="1.33" />
          <path d="M16 5.33h3.33V16a1.33 1.33 0 0 1-1.33 1.33H16V5.33Z" />
        </svg>
        총동문회 소식
      </Link>

      <Link
        href="/board"
        onClick={onClose}
        aria-current={boardMatch === 'page' ? 'page' : undefined}
        className={`${NAV_ITEM_CLASS} ${boardMatch ? 'font-semibold text-brand-700' : 'text-neutral-ink'}`}
      >
        <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 3h14v11a1 1 0 0 1-1 1H3V3z" />
          <path d="M6 7h8M6 10h8" />
        </svg>
        게시판
      </Link>

      <Link
        href="/events"
        onClick={onClose}
        aria-current={eventsMatch === 'page' ? 'page' : undefined}
        className={`${NAV_ITEM_CLASS} ${eventsMatch ? 'font-semibold text-brand-700' : 'text-neutral-ink'}`}
      >
        <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="4" width="14" height="13" rx="1" />
          <path d="M3 8h14M7 2v4M13 2v4" />
        </svg>
        행사 일정
      </Link>

      <DrawerAccordion
        id="drawer-support-links"
        label="이용 안내"
        open={supportOpen}
        links={SUPPORT_LINKS}
        pathname={pathname}
        searchParams={searchParams}
        onToggle={() => setSupportOpen((prev) => !prev)}
        onClose={onClose}
        icon={(
          <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="10" cy="10" r="7" />
            <path d="M10 14v.01M10 11a2 2 0 0 1 2-2" />
          </svg>
        )}
      />

      <RequireAdmin fallback={null}>
        <div
          className="border-t border-neutral-border pt-4"
          hidden={adminLinks.length === 0}
        >
          <DrawerAccordion
            id="drawer-admin-links"
            label="관리자 메뉴"
            open={adminOpen}
            links={adminLinks}
            pathname={pathname}
            searchParams={searchParams}
            onToggle={() => setAdminOpen((prev) => !prev)}
            onClose={onClose}
            icon={(
              <svg aria-hidden="true" className="size-5 text-neutral-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M10 2l2 6h6l-5 4 2 6-5-4-5 4 2-6-5-4h6l2-6z" />
              </svg>
            )}
          />
        </div>
      </RequireAdmin>

      <div className="border-t border-neutral-border pt-4">
        <InstallAppButton variant="drawer" />
      </div>

      <NotifyCTA />
    </nav>
  );
}
