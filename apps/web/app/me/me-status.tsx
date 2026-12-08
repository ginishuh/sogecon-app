"use client";

import Link from 'next/link';
import type { Route } from 'next';

import Button from '../../components/ui/button';
import { ButtonLink } from '../../components/ui/button-link';

export type MePageStatus = 'loading' | 'unauthorized' | 'auth-error' | 'fetching' | 'error';

export function MeStatusFallback({
  status,
  errorMessage,
  onRetryAuth,
  onReload,
}: {
  status: MePageStatus;
  errorMessage?: string;
  onRetryAuth: () => void;
  onReload: () => void;
}) {
  if (status === 'loading') {
    return <p className="text-sm text-text-muted">로딩 중…</p>;
  }
  if (status === 'unauthorized') {
    return (
      <section className="space-y-4 rounded-xl border border-neutral-border bg-surface-raised p-6">
        <p className="text-base font-medium text-text-primary">로그인 후 내 정보를 확인할 수 있어요.</p>
        <p className="text-sm text-text-secondary">
          동문 계정으로 로그인하면 연락처와 동문 수첩 공개 범위를 관리할 수 있습니다.
        </p>
        <div className="flex flex-wrap gap-3">
          <ButtonLink href={'/login?next=/me' as Route} variant="primary" size="md">
            동문 로그인
          </ButtonLink>
          <ButtonLink href="/" variant="secondary" size="md">
            홈으로 돌아가기
          </ButtonLink>
        </div>
      </section>
    );
  }
  if (status === 'auth-error') {
    return (
      <div role="alert" className="space-y-3 rounded-xl bg-state-error-subtle p-4 text-sm text-state-error">
        <p>로그인 상태를 확인하지 못했습니다.</p>
        <Button variant="secondary" onClick={onRetryAuth}>
          다시 확인하기
        </Button>
      </div>
    );
  }
  if (status === 'fetching') {
    return <p className="text-sm text-text-muted">정보를 불러오는 중…</p>;
  }
  return (
    <div role="alert" className="space-y-3 rounded-xl bg-state-error-subtle p-4 text-sm text-state-error">
      <p>{errorMessage}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onReload}>
          다시 불러오기
        </Button>
        <Link href="/support/contact" className="text-link inline-flex min-h-11 items-center">
          사무국에 문의하기
        </Link>
      </div>
    </div>
  );
}
