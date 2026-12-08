"use client";

import { type ReactNode } from 'react';
import { useRequireAuth } from '../hooks/useAuth';
import Button from './ui/button';

type Props = {
  children: ReactNode;
  fallback?: ReactNode;
};

/**
 * 인증 필수 페이지를 감싸는 가드 컴포넌트.
 * 미인증(401/403) 시 로그인 페이지로 리다이렉트.
 * 네트워크/서버 에러 시 에러 메시지와 재시도 버튼 표시.
 */
export function AuthGuard({ children, fallback }: Props) {
  const { status, retry } = useRequireAuth();

  if (status === 'authorized') {
    return <>{children}</>;
  }

  if (status === 'error') {
    return (
      <div role="alert" className="mx-auto max-w-xl space-y-3 p-6 text-sm text-state-error">
        <p>로그인 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
        <Button type="button" variant="secondary" onClick={() => void retry?.()}>
          다시 확인하기
        </Button>
      </div>
    );
  }

  return (
    fallback ?? (
      <div className="p-6 text-sm text-text-muted">
        {status === 'loading' ? '로딩 중…' : '로그인 페이지로 이동 중…'}
      </div>
    )
  );
}
