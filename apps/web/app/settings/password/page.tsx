"use client";

import Link from 'next/link';
import { useState, type FormEvent } from 'react';

import { AuthHeading, AuthPage } from '../../../components/auth-page';
import { useToast } from '../../../components/toast';
import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { Input } from '../../../components/ui/input';
import { useAuth } from '../../../hooks/useAuth';
import { ApiError } from '../../../lib/api';
import { memberApiErrorToMessage } from '../../../lib/error-map';
import { isPasswordWithinBcryptLimit, PASSWORD_TOO_LONG_MESSAGE } from '../../../lib/password';
import { buildLoginHref } from '../../../lib/safe-next';
import { changePassword } from '../../../services/member';

const MIN_PASSWORD_LENGTH = 8;

type PasswordFeedback = { tone: 'success' | 'error'; message: string };

function validatePasswordChange(cur: string, nw: string, confirm: string): string | null {
  if (!cur) return '현재 비밀번호를 입력해 주세요.';
  if (!isPasswordWithinBcryptLimit(nw)) return PASSWORD_TOO_LONG_MESSAGE;
  if (nw.length < MIN_PASSWORD_LENGTH) {
    return `새 비밀번호는 최소 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`;
  }
  if (nw !== confirm) return '새 비밀번호와 확인 입력이 일치하지 않습니다.';
  return null;
}

function PasswordAuthFallback({
  status,
  onRetry,
}: {
  status: 'loading' | 'unauthorized' | 'error';
  onRetry: () => void;
}) {
  if (status === 'loading') {
    return <p className="text-sm text-text-muted">로그인 상태를 확인하는 중…</p>;
  }
  if (status === 'error') {
    return (
      <div role="alert" className="space-y-3 rounded-2xl border border-state-error-ring bg-state-error-subtle p-5 text-sm text-state-error">
        <p>로그인 상태를 확인하지 못했습니다.</p>
        <Button type="button" variant="secondary" onClick={onRetry}>
          다시 확인하기
        </Button>
      </div>
    );
  }
  return (
    <section className="space-y-4 rounded-2xl border border-neutral-border bg-white p-6">
      <p className="text-base font-medium text-text-primary">로그인 후 비밀번호를 변경할 수 있어요.</p>
      <p className="text-sm text-text-secondary">
        동문 계정으로 로그인한 뒤 비밀번호를 안전하게 변경해 주세요.
      </p>
      <div className="flex flex-wrap gap-3">
        <ButtonLink href={buildLoginHref('/settings/password')} variant="primary" size="md">
          동문 로그인
        </ButtonLink>
        <ButtonLink href="/forgot-password" variant="secondary" size="md">
          비밀번호 재설정
        </ButtonLink>
      </div>
    </section>
  );
}

function resolvePasswordErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return memberApiErrorToMessage(error.code, error.message);
  }
  return '비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도해 주세요.';
}

function PasswordFeedbackBanner({ feedback }: { feedback: PasswordFeedback | null }) {
  if (!feedback) return null;
  const isSuccess = feedback.tone === 'success';
  return (
    <p
      id="password-change-feedback"
      role={isSuccess ? 'status' : 'alert'}
      className={
        isSuccess
          ? 'rounded-lg bg-state-success-subtle px-4 py-3 text-sm text-state-success'
          : 'rounded-lg bg-state-error-subtle px-4 py-3 text-sm text-state-error'
      }
    >
      {feedback.message}
    </p>
  );
}

export default function ChangePasswordPage() {
  const { status, invalidate } = useAuth();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [nw, setNw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<PasswordFeedback | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const validationError = validatePasswordChange(cur, nw, confirm);
    if (validationError) {
      setFeedback({ tone: 'error', message: validationError });
      toast.show(validationError, { type: 'error' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await changePassword({ current_password: cur, new_password: nw });
      const message = '비밀번호가 변경되었습니다.';
      setFeedback({ tone: 'success', message });
      toast.show(message, { type: 'success' });
      setCur('');
      setNw('');
      setConfirm('');
    } catch (error) {
      const message = resolvePasswordErrorMessage(error);
      setFeedback({ tone: 'error', message });
      toast.show(message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const hasError = feedback?.tone === 'error';
  const describedBy = feedback ? 'password-change-feedback' : undefined;

  return (
    <AuthPage width="narrow">
      <AuthHeading
        eyebrow="계정 보안"
        title="비밀번호 변경"
        description="현재 비밀번호를 확인한 뒤 8자 이상의 새 비밀번호로 변경해 주세요."
      />
      {status !== 'authorized' ? (
        <PasswordAuthFallback status={status} onRetry={() => void invalidate?.()} />
      ) : (
        <form
          onSubmit={onSubmit}
          className="space-y-5 rounded-2xl border border-neutral-border bg-white p-5 md:p-7"
          noValidate
        >
          <PasswordFeedbackBanner feedback={feedback} />
          <Input
            id="current-password"
            type="password"
            label="현재 비밀번호"
            autoComplete="current-password"
            value={cur}
            aria-invalid={hasError}
            aria-describedby={describedBy}
            onChange={(e) => setCur(e.currentTarget.value)}
            required
          />
          <Input
            id="new-password"
            type="password"
            label="새 비밀번호"
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            helperText="8자 이상 입력해 주세요."
            value={nw}
            aria-invalid={hasError}
            aria-describedby={describedBy}
            onChange={(e) => setNw(e.currentTarget.value)}
            required
          />
          <Input
            id="confirm-password"
            type="password"
            label="새 비밀번호 확인"
            autoComplete="new-password"
            minLength={MIN_PASSWORD_LENGTH}
            value={confirm}
            aria-invalid={hasError}
            aria-describedby={describedBy}
            onChange={(e) => setConfirm(e.currentTarget.value)}
            required
          />
          <Button type="submit" loading={busy} size="lg" className="w-full">
            {busy ? '변경 중…' : '비밀번호 변경하기'}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-sm">
            <Link href="/me" className="text-link inline-flex min-h-11 items-center">
              내 정보로 돌아가기
            </Link>
            <Link href="/forgot-password" className="text-link inline-flex min-h-11 items-center">
              현재 비밀번호를 잊으셨나요?
            </Link>
          </div>
        </form>
      )}
    </AuthPage>
  );
}
