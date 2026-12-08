import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AdminPostPreviewPage from '../app/admin/posts/[id]/preview/page';
import { DrawerMenu } from '../components/drawer-menu';
import { PostForm } from '../components/post-form';
import { SiteHeader } from '../components/site-header';
import { ToastProvider, useToast } from '../components/toast';

let mockPathname = '/board';
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '99' }),
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    status: 'authorized' as const,
    data: { kind: 'admin' as const, roles: ['admin', 'admin_posts'], permissions: ['admin_posts'] },
  }),
}));

vi.mock('../services/posts', () => ({
  getAdminPostPreview: vi.fn().mockRejectedValue(new Error('network fail')),
}));

vi.mock('../components/install-app-button', () => ({
  InstallAppButton: () => <div />,
}));

vi.mock('../components/notify-cta', () => ({
  NotifyCTA: () => <div />,
}));

vi.mock('../components/multi-image-upload', () => ({
  MultiImageUpload: () => <div />,
}));

function hexToRelativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => {
    const value = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = hexToRelativeLuminance(hexA);
  const l2 = hexToRelativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function ToastTrigger() {
  const { show } = useToast();
  return (
    <button type="button" onClick={() => show('저장 실패 안내', { type: 'error' })}>
      토스트 열기
    </button>
  );
}

describe('P2 UI/UX 회귀 검증 (UX-11~UX-19)', () => {
  afterEach(() => {
    mockPathname = '/board';
    mockSearchParams = new URLSearchParams();
    vi.useRealTimers();
  });

  it('tailwind-theme.css의 --color-state-warning은 흰 배경과 경고 배경에서 WCAG AA(4.5:1)를 충족한다', () => {
    const css = readFileSync(resolve(__dirname, '../app/styles/tailwind-theme.css'), 'utf8');
    const warning = /--color-state-warning:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];
    const subtle = /--color-state-warning-subtle:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];
    expect(warning).toBeDefined();
    expect(subtle).toBeDefined();
    expect(contrastRatio(warning!, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(warning!, subtle!)).toBeGreaterThanOrEqual(4.5);
  });

  it('DrawerMenu는 로딩 중 로그인 깜빡임을 막고 aria-current·아코디언 aria-expanded·SVG aria-hidden을 제공한다', () => {
    const { container, rerender } = render(<DrawerMenu status="loading" onClose={vi.fn()} />);
    expect(screen.queryByRole('link', { name: '로그인' })).not.toBeInTheDocument();

    rerender(<DrawerMenu status="unauthorized" onClose={vi.fn()} />);
    expect(screen.getByRole('link', { name: '게시판' })).toHaveAttribute('aria-current', 'page');

    const aboutToggle = screen.getByRole('button', { name: '총동문회 소개' });
    expect(aboutToggle).toHaveAttribute('aria-expanded', 'false');
    expect(aboutToggle).toHaveAttribute('aria-controls', 'drawer-about-links');
    fireEvent.click(aboutToggle);
    expect(aboutToggle).toHaveAttribute('aria-expanded', 'true');

    const svgs = Array.from(container.querySelectorAll('svg'));
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('DrawerMenu는 쿼리 매개변수와 상위 섹션 강조를 현재 페이지와 구분해 안내한다', () => {
    mockPathname = '/posts';
    mockSearchParams = new URLSearchParams('category=news');
    const { rerender } = render(<DrawerMenu status="unauthorized" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '총동문회 소개' }));
    expect(screen.getByRole('link', { name: '공지사항' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: '총동문회 소식' })).toHaveAttribute('aria-current', 'page');

    mockSearchParams = new URLSearchParams('category=notice');
    rerender(<DrawerMenu status="unauthorized" onClose={vi.fn()} />);
    expect(screen.getByRole('link', { name: '공지사항' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '총동문회 소식' })).not.toHaveAttribute('aria-current');

    mockPathname = '/posts/42';
    mockSearchParams = new URLSearchParams();
    rerender(<DrawerMenu status="unauthorized" onClose={vi.fn()} />);
    const postsLink = screen.getByRole('link', { name: '총동문회 소식' });
    expect(postsLink).not.toHaveAttribute('aria-current');
    expect(postsLink.className).toContain('text-brand-700');
  });

  it('SiteHeader 데스크톱 드롭다운도 공지·소식 쿼리와 상세 경로의 현재 페이지/섹션 표시를 일치시킨다', () => {
    mockPathname = '/posts';
    mockSearchParams = new URLSearchParams('category=notice');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderHeader = () => (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <SiteHeader />
        </ToastProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(renderHeader());

    const aboutTrigger = screen.getByRole('button', { name: '총동문회 소개' });
    expect(aboutTrigger.className).toContain('text-brand-700');
    fireEvent.click(aboutTrigger);
    expect(screen.getByRole('link', { name: '공지사항' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '소식' })).not.toHaveAttribute('aria-current');

    mockSearchParams = new URLSearchParams('category=news');
    rerender(renderHeader());
    expect(screen.getByRole('link', { name: '공지사항' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: '소식' })).toHaveAttribute('aria-current', 'page');

    mockPathname = '/posts/42';
    mockSearchParams = new URLSearchParams();
    rerender(renderHeader());
    const newsLink = screen.getByRole('link', { name: '소식' });
    expect(screen.getByRole('link', { name: '공지사항' })).not.toHaveAttribute('aria-current');
    expect(newsLink).not.toHaveAttribute('aria-current');
    expect(newsLink.className).toContain('text-brand-700');
  });

  it('PostForm은 시맨틱 form을 사용하고 공백 제목·본문 제출을 차단한다', () => {
    const onSubmit = vi.fn();
    const { container } = render(<PostForm onSubmit={onSubmit} submitLabel="저장" />);
    const form = container.querySelector('form');
    expect(form).not.toBeNull();

    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();

    fireEvent.submit(form!);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('ToastProvider는 44px 닫기 버튼과 호버·포커스 교차 일시정지를 지원한다', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <ToastTrigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '토스트 열기' }));
    const closeBtn = screen.getByRole('button', { name: '알림 닫기' });
    expect(closeBtn.className).toContain('h-11');
    expect(closeBtn.className).toContain('w-11');
    const card = closeBtn.parentElement!;

    // 포커스 중 마우스가 나갔다 들어와도 타이머가 재개되지 않는다
    fireEvent.focus(closeBtn);
    fireEvent.mouseEnter(card);
    fireEvent.mouseLeave(card);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('저장 실패 안내')).toBeInTheDocument();

    // 호버 중 포커스가 빠져도 타이머가 재개되지 않는다
    fireEvent.mouseEnter(card);
    fireEvent.blur(closeBtn);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('저장 실패 안내')).toBeInTheDocument();

    // 호버와 포커스가 모두 해제되면 타이머가 재개되어 닫힌다
    fireEvent.mouseLeave(card);
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(screen.queryByText('저장 실패 안내')).not.toBeInTheDocument();

    // 닫기 버튼으로 즉시 닫기
    fireEvent.click(screen.getByRole('button', { name: '토스트 열기' }));
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
    expect(screen.queryByText('저장 실패 안내')).not.toBeInTheDocument();
  });

  it('게시물 미리보기 실패 시 role=alert와 다시 불러오기·관리 목록 복귀 액션을 제공한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AdminPostPreviewPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('게시물을 불러오지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '게시물 관리로 돌아가기' })).toHaveAttribute(
      'href',
      '/admin/posts',
    );
  });
});
