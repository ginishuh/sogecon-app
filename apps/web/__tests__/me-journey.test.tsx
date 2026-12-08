import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';

import MePage from '../app/me/page';

const getMeMock = vi.fn();
const updateMeMock = vi.fn();
const updateAvatarMock = vi.fn();
const pushMock = vi.fn();
const showToastMock = vi.fn();
const retryAuthMock = vi.fn();
const toastValue = { show: showToastMock };
let authStatus: 'authorized' | 'unauthorized' | 'error' = 'authorized';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
}));

vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ status: authStatus, invalidate: retryAuthMock }) }));
vi.mock('../components/toast', () => ({ useToast: () => toastValue }));
vi.mock('../app/me/change-request', () => ({ ChangeRequestSection: () => <section>기본 정보 변경 요청</section> }));
vi.mock('../app/me/view-requests', () => ({ ViewRequestInbox: () => <section>동문 수첩 보기 요청</section> }));
vi.mock('../services/me', () => ({
  API_BASE: 'http://localhost:3001',
  getMe: (...args: unknown[]) => getMeMock(...args),
  updateMe: (...args: unknown[]) => updateMeMock(...args),
  updateAvatar: (...args: unknown[]) => updateAvatarMock(...args),
}));

const member = {
  id: 9,
  student_id: 'e2e215',
  email: 'member@example.com',
  name: '서강 동문',
  cohort: 61,
  roles: 'member',
  visibility: 'all' as const,
  directory_consent_at: '2026-08-19T00:00:00Z',
  directory_choice_at: '2026-08-19T00:00:00Z',
  major: '경제학',
  birth_date: null,
  birth_lunar: false,
  phone: null,
  company: null,
  department: null,
  job_title: null,
  company_phone: null,
  addr_personal: null,
  addr_company: null,
  industry: null,
  avatar_url: null,
};

describe('내 정보 공개 범위 여정', () => {
  beforeAll(() => {
    if (typeof HTMLDialogElement !== 'undefined') {
      if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
        HTMLDialogElement.prototype.showModal = function showModal() {
          this.setAttribute('open', '');
        };
      }
      if (typeof HTMLDialogElement.prototype.close !== 'function') {
        HTMLDialogElement.prototype.close = function close() {
          this.removeAttribute('open');
        };
      }
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    authStatus = 'authorized';
    getMeMock.mockResolvedValue(member);
    updateMeMock.mockImplementation(async (payload) => ({ ...member, ...payload }));
    updateAvatarMock.mockResolvedValue({ ...member, avatar_url: '/media/avatars/new.webp' });
  });

  it('변경 여부와 공개 영향을 안내하고 저장 완료 상태를 남긴다', async () => {
    render(<MePage />);

    expect(await screen.findByRole('heading', { name: '내 정보와 공개 범위' })).toBeInTheDocument();
    expect(screen.getByText('저장된 상태예요')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '동문에게 이렇게 보여요' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '비밀번호 변경' })).toHaveAttribute(
      'href',
      '/settings/password',
    );
    expect(screen.getByRole('button', { name: '저장된 상태입니다' })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: '나만 보기' }));
    expect(screen.getByRole('radio', { name: '나만 보기' }).closest('label')).toHaveClass('focus-within:ring-2');
    expect(screen.getByText('현재 선택: 나만 보기')).toBeInTheDocument();
    expect(screen.getByText('저장하지 않은 변경사항이 있어요')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장하기' }));
    await waitFor(() => expect(updateMeMock).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'private' })));
    expect(await screen.findByText('변경사항을 저장했습니다. 동문 수첩에는 선택한 공개 범위에 따라 표시됩니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '비밀번호 변경' })).toHaveAttribute(
      'href',
      '/settings/password',
    );
    expect(screen.getByRole('button', { name: '저장된 상태입니다' })).toBeDisabled();
  });

  it('연락처와 소속 편집을 접힌 요약에서 필요한 영역만 연다', async () => {
    render(<MePage />);

    await screen.findByRole('heading', { name: '내 정보와 공개 범위' });
    const contact = screen.getByRole('button', { name: /연락처 정보/ });
    const organization = screen.getByRole('button', { name: /소속 정보/ });
    expect(contact).toHaveAttribute('aria-expanded', 'false');
    expect(organization).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('휴대전화(선택)')).not.toBeVisible();

    fireEvent.click(contact);
    expect(contact).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('휴대전화(선택)')).toBeVisible();

    fireEvent.click(organization);
    expect(contact).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('휴대전화(선택)')).not.toBeVisible();
    expect(organization).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('회사명(선택)')).toBeVisible();
  });

  it('검증 오류가 있는 편집 영역을 다시 열어 수정할 필드를 보여준다', async () => {
    render(<MePage />);

    await screen.findByRole('heading', { name: '내 정보와 공개 범위' });
    const contact = screen.getByRole('button', { name: /연락처 정보/ });
    fireEvent.click(contact);
    fireEvent.change(screen.getByLabelText('이메일'), { target: { value: 'invalid-email' } });
    fireEvent.click(contact);
    expect(contact).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장하기' }));
    await waitFor(() => expect(contact).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByLabelText('이메일')).toBeVisible();
    expect(updateMeMock).not.toHaveBeenCalled();
  });

  it('모바일 사진 변경 버튼이 활성 DOM의 file input을 연다', async () => {
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click');
    render(<MePage />);

    await screen.findByRole('heading', { name: '내 정보와 공개 범위' });
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).toHaveClass('sr-only');
    expect(fileInput?.closest('.hidden')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '프로필 사진 변경' }));
    expect(inputClick).toHaveBeenCalledTimes(1);
    inputClick.mockRestore();
  });

  it('로그인 상태 조회 실패를 무한 로딩 대신 재시도 상태로 보여준다', () => {
    authStatus = 'error';
    render(<MePage />);

    expect(screen.getByRole('alert')).toHaveTextContent('로그인 상태를 확인하지 못했습니다.');
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하기' }));
    expect(retryAuthMock).toHaveBeenCalledTimes(1);
  });

  it('프로필 사진 업로드 후에도 작성 중인 폼 초안과 변경 상태를 보존한다', async () => {
    const createObjectURLSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:preview-avatar');
    const revokeObjectURLSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});

    try {
      render(<MePage />);
      await screen.findByRole('heading', { name: '내 정보와 공개 범위' });

      fireEvent.click(screen.getByRole('button', { name: /소속 정보/ }));
      const companyInput = screen.getByLabelText('회사명(선택)');
      fireEvent.change(companyInput, { target: { value: '서강경제연구소' } });
      expect(screen.getByText('저장하지 않은 변경사항이 있어요')).toBeInTheDocument();

      const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
      expect(fileInput).not.toBeNull();
      const file = new File(['avatar-bytes'], 'avatar.png', { type: 'image/png' });
      fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

      await waitFor(() => expect(updateAvatarMock).toHaveBeenCalledTimes(1));
      expect(companyInput).toHaveValue('서강경제연구소');
      expect(screen.getByText('저장하지 않은 변경사항이 있어요')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '변경사항 저장하기' }));
      await waitFor(() =>
        expect(updateMeMock).toHaveBeenCalledWith(
          expect.objectContaining({ company: '서강경제연구소' }),
        ),
      );
    } finally {
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
    }
  });

  it('미동의 회원이 공개 범위를 넓히려 할 때 즉시 이탈하지 않고 확인 다이얼로그를 띄운다', async () => {
    getMeMock.mockResolvedValue({
      ...member,
      visibility: 'private' as const,
      directory_consent_at: null,
    });
    render(<MePage />);
    await screen.findByRole('heading', { name: '내 정보와 공개 범위' });

    fireEvent.click(screen.getByRole('button', { name: /소속 정보/ }));
    const companyInput = screen.getByLabelText('회사명(선택)');
    fireEvent.change(companyInput, { target: { value: '작성중회사' } });

    fireEvent.click(screen.getByRole('radio', { name: '모든 동문' }));
    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.getByText('동문 수첩 공개 동의가 필요해요')).toBeInTheDocument();
    expect(screen.getByText(/저장하지 않은 변경사항이 사라집니다/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '머무르기' }));
    expect(pushMock).not.toHaveBeenCalled();
    expect(companyInput).toHaveValue('작성중회사');

    fireEvent.click(screen.getByRole('radio', { name: '모든 동문' }));
    fireEvent.click(screen.getByRole('button', { name: '동의 화면으로 이동' }));
    expect(pushMock).toHaveBeenCalledWith('/directory-consent?next=/me');
  });

  it('비로그인 상태에서 로그인 이동 링크와 홈 링크를 제공한다', () => {
    authStatus = 'unauthorized';
    render(<MePage />);

    expect(screen.getByRole('link', { name: '동문 로그인' })).toHaveAttribute(
      'href',
      '/login?next=/me',
    );
    expect(screen.getByRole('link', { name: '홈으로 돌아가기' })).toHaveAttribute('href', '/');
  });

  it('이메일 변경 시 현재 비밀번호 재인증 입력을 요구하고 함께 전송한다', async () => {
    render(<MePage />);
    await screen.findByRole('heading', { name: '내 정보와 공개 범위' });

    fireEvent.click(screen.getByRole('button', { name: /연락처 정보/ }));
    expect(screen.queryByLabelText(/현재 비밀번호/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('이메일'), { target: { value: 'changed@example.com' } });
    const passwordInput = screen.getByLabelText(/현재 비밀번호/);
    expect(passwordInput).toBeVisible();

    // 비밀번호 없이 저장 시 차단
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장하기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('현재 비밀번호를 입력해 주세요');
    expect(updateMeMock).not.toHaveBeenCalled();

    // 비밀번호 입력 후 저장 시 current_password 포함 전송
    fireEvent.change(passwordInput, { target: { value: 'memberpass' } });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장하기' }));
    await waitFor(() =>
      expect(updateMeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'changed@example.com',
          current_password: 'memberpass',
        }),
      ),
    );
  });
});
