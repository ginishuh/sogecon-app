import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ChangePasswordPage from '../app/settings/password/page';
import { ApiError } from '../lib/api';

const changePasswordMock = vi.fn();
const toastShowMock = vi.fn();
const invalidateMock = vi.fn();
let authStatus: 'authorized' | 'unauthorized' | 'error' | 'loading' = 'authorized';

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ status: authStatus, invalidate: invalidateMock }),
}));

vi.mock('../components/toast', () => ({
  useToast: () => ({ show: toastShowMock }),
}));

vi.mock('../services/member', () => ({
  changePassword: (...args: unknown[]) => changePasswordMock(...args),
}));

describe('비밀번호 변경 화면', () => {
  beforeEach(() => {
    authStatus = 'authorized';
    changePasswordMock.mockReset();
    toastShowMock.mockReset();
    invalidateMock.mockReset();
  });

  it('UTF-8 72바이트 초과를 화면에 안내하고 요청하지 않는다', () => {
    render(<ChangePasswordPage />);

    expect(screen.getByRole('heading', { level: 1, name: '비밀번호 변경' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('현재 비밀번호'), {
      target: { value: 'current-password' },
    });
    fireEvent.change(screen.getByLabelText('새 비밀번호'), {
      target: { value: '한'.repeat(25) },
    });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), {
      target: { value: '한'.repeat(25) },
    });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경하기' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      '비밀번호가 너무 깁니다. 영문 72자(한글 약 24자) 이하로 입력해 주세요.',
    );
    expect(changePasswordMock).not.toHaveBeenCalled();
  });

  it('새 비밀번호 8자 미만과 확인 불일치를 클라이언트에서 차단한다', () => {
    render(<ChangePasswordPage />);

    fireEvent.change(screen.getByLabelText('현재 비밀번호'), { target: { value: 'oldpass12' } });
    fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: 'short7' } });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), { target: { value: 'short7' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경하기' }));
    expect(screen.getByRole('alert')).toHaveTextContent('최소 8자 이상');

    fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: 'newpassword1' } });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), { target: { value: 'different123' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경하기' }));
    expect(screen.getByRole('alert')).toHaveTextContent('일치하지 않습니다');
    expect(changePasswordMock).not.toHaveBeenCalled();
  });

  it('정상 입력 시 변경 요청을 보내고 서버 오류 시 코드별 메시지를 노출한다', async () => {
    changePasswordMock.mockRejectedValueOnce(new ApiError(401, 'Invalid current password', 'invalid_password'));
    render(<ChangePasswordPage />);

    fireEvent.change(screen.getByLabelText('현재 비밀번호'), { target: { value: 'wrong-pass' } });
    fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: 'new-pass-1234' } });
    fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), { target: { value: 'new-pass-1234' } });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경하기' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();

    changePasswordMock.mockResolvedValueOnce({ status: 'ok' });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경하기' }));
    expect(await screen.findByRole('status')).toHaveTextContent('비밀번호가 변경되었습니다.');
    await waitFor(() => expect(screen.getByLabelText('현재 비밀번호')).toHaveValue(''));
  });

  it('비로그인 상태에서는 폼 대신 로그인 링크를 제공한다', () => {
    authStatus = 'unauthorized';
    render(<ChangePasswordPage />);

    expect(screen.queryByLabelText('현재 비밀번호')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '동문 로그인' })).toHaveAttribute(
      'href',
      '/login?next=%2Fsettings%2Fpassword',
    );
  });
});
