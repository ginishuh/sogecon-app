import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DirectoryPage from '../app/directory/page';

const listMembersMock = vi.fn();
const countMembersMock = vi.fn();
const createViewRequestMock = vi.fn();
const replaceMock = vi.fn();
const showToastMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('q=%EB%8F%99%EB%AC%B8%EC%9E%A5%ED%95%99%ED%9A%8C'),
}));

vi.mock('../components/toast', () => ({
  useToast: () => ({ show: showToastMock }),
}));

vi.mock('../services/members', () => ({
  listMembers: (...args: unknown[]) => listMembersMock(...args),
  countMembers: (...args: unknown[]) => countMembersMock(...args),
  createViewRequest: (...args: unknown[]) => createViewRequestMock(...args),
}));

const lockedMember = {
  id: 77,
  student_id: '20201234',
  name: '김서강',
  cohort: 61,
  email: null,
  roles: 'member',
  visibility: 'private' as const,
  details_visible: false,
  view_request: null as 'pending' | 'accepted' | 'declined' | 'revoked' | null,
  major: null,
  company: null,
  department: null,
  job_title: null,
  industry: null,
  phone: null,
  company_phone: null,
  addr_personal: null,
  addr_company: null,
  birth_date: null,
  birth_lunar: false,
  avatar_url: '/media/avatars/kim.webp',
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DirectoryPage />
    </QueryClientProvider>,
  );
}

describe('동문 수첩 P1 UI/UX 회귀 검증', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMembersMock.mockResolvedValue([lockedMember]);
    countMembersMock.mockResolvedValue(1);
    createViewRequestMock.mockResolvedValue({ status: 'pending' });
  });

  it('검색 안내가 실제 백엔드 q 범위와 일치하고 아바타를 목록에 렌더링한다', async () => {
    renderPage();

    const searchInput = await screen.findByLabelText('검색어');
    expect(searchInput).toHaveAttribute('placeholder', '이름·이메일·학번으로 검색');

    const avatars = await screen.findAllByAltText('김서강 프로필 사진');
    expect(avatars.length).toBeGreaterThanOrEqual(2);
  });

  it('공유 링크는 줄바꿈 클래스를 가지며 클립보드 복사 실패 시 오류 안내를 표시한다', async () => {
    const writeTextMock = vi.fn().mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: '링크 표시' }));
    const code = screen.getByText(/\/directory\?q=/);
    expect(code).toHaveClass('break-all');

    fireEvent.click(screen.getByRole('button', { name: '복사' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('클립보드 복사에 실패했습니다');
    expect(alert).toHaveTextContent(`${window.location.origin}/directory?q=`);
  });

  it('모달에서 정보 보기 요청 후 닫고 다시 열어도 목록 캐시에 요청 상태가 동기화된다', async () => {
    let currentMember = { ...lockedMember };
    listMembersMock.mockImplementation(async () => [currentMember]);
    createViewRequestMock.mockImplementationOnce(async () => {
      currentMember = { ...currentMember, view_request: 'pending' };
      return { status: 'pending' };
    });

    renderPage();

    const detailButtons = await screen.findAllByRole('button', { name: '김서강 (61기) 상세 정보 보기' });
    fireEvent.click(detailButtons[0]);

    const requestBtn = await screen.findByRole('button', { name: '정보 보기 요청하기' });
    fireEvent.click(requestBtn);
    await waitFor(() => expect(createViewRequestMock).toHaveBeenCalledWith(77));
    expect(await screen.findByText(/보기 요청을 보냈어요/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    const updatedButtons = await screen.findAllByRole('button', { name: '김서강 (61기) 상세 정보 보기' });
    fireEvent.click(updatedButtons[0]);
    expect(await screen.findByText(/보기 요청을 보냈어요/)).toBeInTheDocument();
  });

  it('지연된 열람 요청 응답이 모달 닫기 후 도착해도 닫힌 모달을 다시 열지 않는다', async () => {
    let resolveRequest!: (value: { status: 'pending' }) => void;
    const pendingPromise = new Promise<{ status: 'pending' }>((resolve) => {
      resolveRequest = resolve;
    });
    let currentMember = { ...lockedMember };
    listMembersMock.mockImplementation(async () => [currentMember]);
    createViewRequestMock.mockImplementationOnce(() => pendingPromise);

    renderPage();

    const detailButtons = await screen.findAllByRole('button', { name: '김서강 (61기) 상세 정보 보기' });
    fireEvent.click(detailButtons[0]);
    fireEvent.click(await screen.findByRole('button', { name: '정보 보기 요청하기' }));

    // 응답 전에 모달 닫기
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    currentMember = { ...currentMember, view_request: 'pending' };
    resolveRequest({ status: 'pending' });
    await waitFor(() => expect(showToastMock).toHaveBeenCalled());

    // 닫힌 모달이 되살아나면 안 된다.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
