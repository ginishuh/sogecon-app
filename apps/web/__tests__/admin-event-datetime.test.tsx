import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';

import AdminEventEditPage from '../app/admin/events/[id]/edit/page';
import AdminNewEventPage from '../app/admin/events/new/page';
import { fromKstDateTimeLocal, toKstDateTimeLocal } from '../lib/date-utils';

const pushMock = vi.fn();
const showToastMock = vi.fn();
const getEventMock = vi.fn();
const updateAdminEventMock = vi.fn();
const deleteAdminEventMock = vi.fn();
const createEventMock = vi.fn();

vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  useParams: () => ({ id: '42' }),
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    status: 'authorized' as const,
    data: {
      kind: 'admin' as const,
      email: 'admin@example.com',
      roles: ['admin', 'admin_events'],
      permissions: ['admin_events'],
    },
  }),
}));

vi.mock('../hooks/useHeroTargetControls', () => ({
  useHeroTargetControls: () => ({
    isHero: false,
    isPending: false,
    toggleHero: vi.fn(),
  }),
}));

vi.mock('../components/toast', () => ({
  useToast: () => ({ show: showToastMock }),
}));

vi.mock('../services/events', () => ({
  getEvent: (...args: unknown[]) => getEventMock(...args),
  updateAdminEvent: (...args: unknown[]) => updateAdminEventMock(...args),
  deleteAdminEvent: (...args: unknown[]) => deleteAdminEventMock(...args),
  createEvent: (...args: unknown[]) => createEventMock(...args),
}));

function renderWithQuery(node: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

describe('KST datetime-local 변환 유틸', () => {
  it('UTC ISO 문자열을 Asia/Seoul 벽시계와 왕복 변환한다', () => {
    expect(toKstDateTimeLocal('2026-05-01T09:00:00Z')).toBe('2026-05-01T18:00');
    expect(fromKstDateTimeLocal('2026-05-01T18:00')).toBe('2026-05-01T09:00:00.000Z');
  });

  it('자정 경계에서 24:00이 아닌 00:00을 반환하고 유효하지 않은 날짜를 거부한다', () => {
    expect(toKstDateTimeLocal('2026-05-01T15:00:00Z')).toBe('2026-05-02T00:00');
    expect(fromKstDateTimeLocal('2026-05-02T00:00')).toBe('2026-05-01T15:00:00.000Z');
    expect(fromKstDateTimeLocal('2026-02-31T10:00')).toBeNull();
    expect(fromKstDateTimeLocal('')).toBeNull();
  });
});

describe('행사 수정·생성 화면 KST 일시 보존', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEventMock.mockResolvedValue({
      id: 42,
      title: '봄 정기총회',
      location: '서강대 정하상관',
      description: '안내 문구',
      capacity: 100,
      starts_at: '2026-05-01T09:00:00Z',
      ends_at: '2026-05-01T11:00:00Z',
    });
    updateAdminEventMock.mockResolvedValue({
      id: 42,
      title: '봄 정기총회 (수정)',
      location: '서강대 정하상관',
      description: '안내 문구',
      capacity: 100,
      starts_at: '2026-05-01T09:00:00Z',
      ends_at: '2026-05-01T11:00:00Z',
    });
    createEventMock.mockResolvedValue({ id: 99 });
  });

  it('수정 화면에서 시각을 건드리지 않고 제목만 저장해도 원본 시각(9시간 이동 없음)을 보존한다', async () => {
    renderWithQuery(<AdminEventEditPage />);

    const startsInput = await screen.findByLabelText(/시작 일시/);
    const endsInput = screen.getByLabelText(/종료 일시/);
    await waitFor(() => {
      expect(startsInput).toHaveValue('2026-05-01T18:00');
      expect(endsInput).toHaveValue('2026-05-01T20:00');
    });

    fireEvent.change(screen.getByLabelText('제목'), {
      target: { value: '봄 정기총회 (수정)' },
    });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(updateAdminEventMock).toHaveBeenCalledTimes(1));
    const [, payload] = updateAdminEventMock.mock.calls[0] as [
      number,
      { title: string; starts_at: string; ends_at: string },
    ];
    expect(payload.title).toBe('봄 정기총회 (수정)');
    expect(new Date(payload.starts_at).toISOString()).toBe('2026-05-01T09:00:00.000Z');
    expect(new Date(payload.ends_at).toISOString()).toBe('2026-05-01T11:00:00.000Z');
  });

  it('수정 화면에서 KST 시각을 변경하면 해당 KST에 맞는 UTC ISO로 저장한다', async () => {
    renderWithQuery(<AdminEventEditPage />);

    const startsInput = await screen.findByLabelText(/시작 일시/);
    await waitFor(() => expect(startsInput).toHaveValue('2026-05-01T18:00'));

    fireEvent.change(startsInput, { target: { value: '2026-05-01T19:30' } });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(updateAdminEventMock).toHaveBeenCalledTimes(1));
    const [, payload] = updateAdminEventMock.mock.calls[0] as [
      number,
      { starts_at: string; ends_at: string },
    ];
    expect(payload.starts_at).toBe('2026-05-01T10:30:00.000Z');
    expect(new Date(payload.ends_at).toISOString()).toBe('2026-05-01T11:00:00.000Z');
  });

  it('새 행사 생성 화면도 입력한 KST 시각을 UTC ISO로 변환해 전송한다', async () => {
    renderWithQuery(<AdminNewEventPage />);

    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '가을 홈커밍' } });
    fireEvent.change(screen.getByLabelText('장소'), { target: { value: '곤자가 컨벤션' } });
    fireEvent.change(screen.getByLabelText('정원'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText(/시작 일시/), {
      target: { value: '2026-10-10T18:00' },
    });
    fireEvent.change(screen.getByLabelText(/종료 일시/), {
      target: { value: '2026-10-10T21:00' },
    });

    fireEvent.click(screen.getByRole('button', { name: '생성' }));

    await waitFor(() => expect(createEventMock).toHaveBeenCalledTimes(1));
    expect(createEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        starts_at: '2026-10-10T09:00:00.000Z',
        ends_at: '2026-10-10T12:00:00.000Z',
      }),
    );
  });
});
