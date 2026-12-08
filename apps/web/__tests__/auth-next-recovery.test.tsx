import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthGuard } from '../components/auth-guard';
import { DirectoryConsentGate } from '../components/directory-consent-gate';
import {
  buildDirectoryConsentHref,
  buildLoginHref,
  resolveSafeNextPath,
} from '../lib/safe-next';

const replaceMock = vi.fn();
const retryMock = vi.fn();
let currentPathname = '/directory';
let mockAuthState: {
  status: 'loading' | 'authorized' | 'unauthorized' | 'error';
  data?: Record<string, unknown>;
} = { status: 'error' };

vi.mock('next/navigation', () => ({
  usePathname: () => currentPathname,
  useRouter: () => ({ replace: replaceMock }),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ ...mockAuthState, invalidate: retryMock }),
  useRequireAuth: () => ({
    status: mockAuthState.status,
    session: mockAuthState.data,
    retry: retryMock,
  }),
}));

describe('안전한 next 경로 및 인증 오류 복구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentPathname = '/directory';
    mockAuthState = { status: 'error' };
    window.history.replaceState({}, '', '/directory?q=alice&cohort=10');
  });

  it('프로토콜 상대 경로나 외부 URL을 차단하고 내부 경로만 허용한다', () => {
    expect(resolveSafeNextPath('/directory?q=alice&sort=name')).toBe(
      '/directory?q=alice&sort=name',
    );
    expect(resolveSafeNextPath('//evil.com/phish')).toBe('/');
    expect(resolveSafeNextPath('/\\evil.com')).toBe('/');
    expect(resolveSafeNextPath('/\\/evil.com')).toBe('/');
    expect(resolveSafeNextPath('/foo\\bar')).toBe('/');
    expect(resolveSafeNextPath('https://evil.com')).toBe('/');
    expect(buildLoginHref('/directory?q=alice&cohort=10')).toBe(
      '/login?next=%2Fdirectory%3Fq%3Dalice%26cohort%3D10',
    );
    expect(buildDirectoryConsentHref('/directory?q=alice')).toBe(
      '/directory-consent?next=%2Fdirectory%3Fq%3Dalice',
    );
  });

  it('AuthGuard는 인증 오류 상태에서 재시도 버튼을 제공한다', () => {
    render(
      <AuthGuard>
        <div>보호 영역</div>
      </AuthGuard>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('로그인 상태를 확인하지 못했습니다');
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하기' }));
    expect(retryMock).toHaveBeenCalledTimes(1);
  });

  it('DirectoryConsentGate는 미동의 회원의 원래 경로와 검색 조건을 next에 보존한다', () => {
    mockAuthState = {
      status: 'authorized',
      data: { kind: 'member', directory_choice_at: null, directory_consent_at: null },
    };

    render(
      <DirectoryConsentGate>
        <div>수첩</div>
      </DirectoryConsentGate>,
    );

    expect(replaceMock).toHaveBeenCalledWith(
      '/directory-consent?next=%2Fdirectory%3Fq%3Dalice%26cohort%3D10',
    );
  });

  it('DirectoryConsentGate는 이미 동의한 회원이 /directory-consent?next=... 방문 시 원래 경로로 복귀시킨다', () => {
    currentPathname = '/directory-consent';
    window.history.replaceState({}, '', '/directory-consent?next=%2Fme');
    mockAuthState = {
      status: 'authorized',
      data: {
        kind: 'member',
        directory_choice_at: '2026-08-01T00:00:00Z',
        directory_consent_at: '2026-08-01T00:00:00Z',
      },
    };

    render(
      <DirectoryConsentGate>
        <div>동의</div>
      </DirectoryConsentGate>,
    );

    expect(replaceMock).toHaveBeenCalledWith('/me');
  });
});
