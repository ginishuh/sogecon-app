import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { vi } from 'vitest';

import EventDetailPage from '../app/events/[id]/page';
import { ApiError } from '../lib/api';

const getEventMock = vi.fn();
const getOptionalRsvpMock = vi.fn();
const upsertEventRsvpMock = vi.fn();
const showToastMock = vi.fn();
const routeParams = vi.hoisted(() => ({ id: '1' }));

vi.mock('next/navigation', () => ({ useParams: () => routeParams }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ status: 'authorized', data: { id: 9 } }) }));
vi.mock('../components/toast', () => ({ useToast: () => ({ show: showToastMock }) }));
vi.mock('../services/events', () => ({
  getEvent: (...args: unknown[]) => getEventMock(...args),
  upsertEventRsvp: (...args: unknown[]) => upsertEventRsvpMock(...args),
}));
vi.mock('../services/rsvps', () => ({ getOptionalRsvp: (...args: unknown[]) => getOptionalRsvpMock(...args) }));

const event = {
  id: 1,
  title: '서강 동문 모임',
  location: '서강대학교',
  starts_at: '2099-08-01T09:00:00+09:00',
  ends_at: '2099-08-01T11:00:00+09:00',
  capacity: 50,
  description: '함께 만나는 자리입니다.',
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><EventDetailPage /></QueryClientProvider>);
}

describe('행사 참여 사용자 여정', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeParams.id = '1';
    getEventMock.mockResolvedValue(event);
    upsertEventRsvpMock.mockResolvedValue(undefined);
  });

  it('미신청에서 참여 신청 후 완료 상태를 안내한다', async () => {
    getOptionalRsvpMock.mockResolvedValueOnce(null).mockResolvedValue({ status: 'going' });
    renderPage();

    expect(await screen.findByText('아직 신청하지 않았어요')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '참여 신청하기' }));

    await waitFor(() => expect(upsertEventRsvpMock).toHaveBeenCalledWith(1, 'going'));
    expect(await screen.findByText('행사 참여 신청이 완료되었습니다.')).toBeInTheDocument();
  });

  it('신청 완료 상태에서는 취소 행동만 제공한다', async () => {
    getOptionalRsvpMock.mockResolvedValue({ status: 'going' });
    renderPage();

    expect(await screen.findByText('참여 신청 완료')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '참여 신청하기' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '참여 취소' }));
    await waitFor(() => expect(upsertEventRsvpMock).toHaveBeenCalledWith(1, 'cancel'));
  });

  it('존재하지 않는 행사를 무한 로딩 대신 복구 가능한 안내로 보여준다', async () => {
    getEventMock.mockRejectedValue(new ApiError(404, 'Event not found', 'event_not_found'));
    renderPage();

    expect(await screen.findByRole('heading', { name: '행사를 찾지 못했습니다.' })).toBeInTheDocument();
    expect(screen.queryByText('행사 정보를 불러오는 중…')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '행사 목록으로' })).toHaveAttribute('href', '/events');
    expect(screen.getByRole('link', { name: '사무국에 문의하기' })).toHaveAttribute('href', '/support/contact');
  });

  it('잘못된 행사 주소도 같은 한국어 복구 화면으로 안내한다', async () => {
    routeParams.id = '잘못된-id';
    renderPage();

    expect(screen.getByRole('heading', { name: '행사를 찾지 못했습니다.' })).toBeInTheDocument();
    expect(getEventMock).not.toHaveBeenCalled();
  });

  it('RSVP 조회 실패(503) 시 미신청 문구를 함께 띄우지 않고 오류와 재조회만 안내한다', async () => {
    getOptionalRsvpMock.mockRejectedValueOnce(new ApiError(503, 'Service unavailable'));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('참여 상태를 확인하지 못했습니다.');
    expect(screen.queryByText('아직 신청하지 않았어요')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '참여 신청하기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 확인하기' })).toBeInTheDocument();
  });

  it('정원 초과로 서버가 waitlist를 반환하면 대기 명단 등록 안내를 표시한다', async () => {
    getOptionalRsvpMock.mockResolvedValueOnce(null).mockResolvedValue({ status: 'waitlist' });
    upsertEventRsvpMock.mockResolvedValueOnce({ status: 'waitlist' });
    renderPage();

    expect(await screen.findByText('아직 신청하지 않았어요')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '참여 신청하기' }));

    expect(await screen.findByText('정원이 마감되어 대기 명단에 등록되었습니다.')).toBeInTheDocument();
  });

  it('종료된 행사에서는 참여 신청 및 취소 버튼을 차단한다', async () => {
    getEventMock.mockResolvedValue({
      ...event,
      starts_at: '2020-01-01T09:00:00+09:00',
      ends_at: '2020-01-01T11:00:00+09:00',
    });
    getOptionalRsvpMock.mockResolvedValue(null);
    renderPage();

    expect(await screen.findByText(/이미 종료된 행사입니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '참여 신청하기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '참여 취소' })).not.toBeInTheDocument();
  });

  it('화면을 연 채 종료 시각이 지나면 자동으로 신청 버튼을 닫고 클릭을 차단한다', async () => {
    const endsSoon = new Date(Date.now() + 80).toISOString();
    getEventMock.mockResolvedValue({
      ...event,
      starts_at: new Date(Date.now() - 60_000).toISOString(),
      ends_at: endsSoon,
    });
    getOptionalRsvpMock.mockResolvedValue(null);
    renderPage();

    expect(await screen.findByRole('button', { name: '참여 신청하기' })).toBeInTheDocument();
    expect(screen.getByText('진행 중')).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByText('종료')).toBeInTheDocument();
        expect(screen.queryByText('진행 중')).not.toBeInTheDocument();
        expect(screen.getByText(/이미 종료된 행사입니다/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '참여 신청하기' })).not.toBeInTheDocument();
      },
      { timeout: 1000 },
    );
  });
});
