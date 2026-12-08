"use client";

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { Route } from 'next';
import { Suspense, useEffect, useRef, useState } from 'react';
import { AuthHeading, AuthPage } from '../../components/auth-page';
import { useToast } from '../../components/toast';
import { SignupJourney } from '../../components/signup-journey';
import { Button } from '../../components/ui/button';
import { ButtonLink } from '../../components/ui/button-link';
import { Input } from '../../components/ui/input';
import { useAuth } from '../../hooks/useAuth';
import { ApiError } from '../../lib/api';
import { memberApiErrorToMessage } from '../../lib/error-map';
import { MEMBER_LANGUAGE } from '../../lib/member-language';
import { isPasswordWithinBcryptLimit, PASSWORD_TOO_LONG_MESSAGE } from '../../lib/password';
import { activate } from '../../services/member';

type Feedback = {
  tone: 'success' | 'error';
  message: string;
  recovery?: 'login' | 'contact';
};

function activationErrorFeedback(error: unknown): Feedback {
  if (!(error instanceof ApiError)) {
    return {
      tone: 'error',
      message: '첫 로그인 설정을 완료하지 못했습니다. 안내받은 링크를 다시 확인해 주세요.',
      recovery: 'contact',
    };
  }
  const identity = `${error.code ?? ''} ${error.message}`;
  if (identity.includes('activation_already_used')) {
    return {
      tone: 'error',
      message: '이미 비밀번호 만들기를 마친 안내입니다. 기존 비밀번호로 로그인해 주세요.',
      recovery: 'login',
    };
  }
  if (identity.includes('invalid_or_expired_activation_token')) {
    return {
      tone: 'error',
      message: '안내 링크가 올바르지 않거나 사용 기한이 지났습니다. 동문회 사무국에 새 안내를 요청해 주세요.',
      recovery: 'contact',
    };
  }
  return {
    tone: 'error',
    message: memberApiErrorToMessage(error.code, error.message),
    recovery: 'contact',
  };
}

function RecoveryActions({ recovery }: { recovery?: Feedback['recovery'] }) {
  if (recovery === 'login') {
    return <Link href="/login" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline">로그인하기</Link>;
  }
  if (recovery === 'contact') {
    return <Link href="/support/contact" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline">동문회 사무국에 문의하기</Link>;
  }
  return null;
}

function FeedbackBanner({ feedback }: { feedback: Feedback | null }) {
  if (feedback == null) return null;

  const className =
    feedback.tone === 'success'
      ? 'border-state-success-ring bg-state-success-subtle text-state-success'
      : 'border-state-error-ring bg-state-error-subtle text-state-error';

  return (
    <div
      id="activation-feedback"
      className={`space-y-2 rounded border px-3 py-2 text-sm ${className}`}
      role={feedback.tone === 'error' ? 'alert' : 'status'}
    >
      <p>{feedback.message}</p>
      <RecoveryActions recovery={feedback.recovery} />
    </div>
  );
}

export default function ActivatePage() {
  return (
    <Suspense fallback={<div className="max-w-xl p-6 text-sm text-text-secondary">첫 로그인 설정 화면을 준비 중입니다…</div>}>
      <ActivateForm />
    </Suspense>
  );
}

type ActivationSetupProps = {
  busy: boolean;
  confirmPassword: string;
  feedback: Feedback | null;
  hasLinkedToken: boolean;
  manualEntry: boolean;
  password: string;
  status: string;
  token: string;
  codeInputRef: React.RefObject<HTMLInputElement | null>;
  onConfirmPasswordChange: (value: string) => void;
  onManualEntry: () => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onTokenChange: (value: string) => void;
};

function LinkPrompt({ onManualEntry }: { onManualEntry: () => void }) {
  return (
    <section className="space-y-4 rounded-2xl border border-neutral-border bg-white p-5 md:p-7">
      <h2 className="font-semibold text-text-primary">안내 링크를 받으셨나요?</h2>
      <p className="text-sm text-text-secondary">받은 메시지의 링크를 다시 열어 주세요. 링크를 열면 별도의 코드 입력 없이 비밀번호를 만들 수 있습니다.</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" onClick={onManualEntry} variant="secondary">
          코드 직접 입력하기
        </Button>
        <ButtonLink href="/support/contact" variant="ghost">안내를 받지 못했어요</ButtonLink>
      </div>
    </section>
  );
}

function ActivationInputForm(props: ActivationSetupProps) {
  const hasError = props.feedback?.tone === 'error';
  return (
    <form onSubmit={props.onSubmit} className="flex flex-col gap-5 rounded-2xl border border-neutral-border bg-white p-5 md:p-7">
      <FeedbackBanner feedback={props.feedback} />
      {!props.hasLinkedToken ? (
        <Input
          ref={props.codeInputRef}
          id="activation-code"
          label={MEMBER_LANGUAGE.activationCode}
          required
          aria-invalid={hasError}
          aria-describedby={hasError ? 'activation-feedback' : undefined}
          value={props.token}
          onChange={(event) => props.onTokenChange(event.target.value)}
          placeholder="안내받은 코드를 입력해 주세요"
        />
      ) : (
        <p className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">안내 링크에서 코드를 불러왔습니다.</p>
      )}
      <Input
        id="activation-password"
        label="새 비밀번호"
        required
        minLength={8}
        autoComplete="new-password"
        type="password"
        helperText="8자 이상, 영문 72자(한글 약 24자) 이하로 만들어 주세요."
        aria-invalid={hasError}
        aria-describedby={hasError ? 'activation-feedback' : undefined}
        value={props.password}
        onChange={(event) => props.onPasswordChange(event.target.value)}
      />
      <Input
        id="activation-password-confirm"
        label="새 비밀번호 확인"
        required
        minLength={8}
        autoComplete="new-password"
        type="password"
        aria-invalid={hasError}
        aria-describedby={hasError ? 'activation-feedback' : undefined}
        value={props.confirmPassword}
        onChange={(event) => props.onConfirmPasswordChange(event.target.value)}
      />
      <Button loading={props.busy} size="lg" className="w-full">
        {props.busy ? '설정 중...' : '비밀번호 만들기 완료'}
      </Button>
    </form>
  );
}

function ActivationSetup(props: ActivationSetupProps) {
  const showForm = props.hasLinkedToken || props.manualEntry;
  const description = props.hasLinkedToken
    ? '안내 링크의 코드가 적용되었습니다. 앞으로 사용할 비밀번호를 만들어 주세요.'
    : '가입 확인이 끝나면 동문회 사무국에서 비밀번호 만들기 링크를 보내드립니다.';

  return (
    <AuthPage>
      <SignupJourney currentStep={3} />
      <AuthHeading eyebrow="첫 로그인 설정" title="비밀번호 만들기" description={description} />
      {showForm ? <ActivationInputForm {...props} /> : <LinkPrompt onManualEntry={props.onManualEntry} />}
      {props.status === 'authorized' ? <p className="text-sm text-state-success">로그인 상태입니다.</p> : null}
      <ButtonLink href="/login" variant="ghost" className="w-full sm:w-auto">로그인 페이지로 이동</ButtonLink>
    </AuthPage>
  );
}

function ActivateForm() {
  const { status, invalidate } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const linkedToken = params.get('token') ?? '';
  const [token, setToken] = useState(linkedToken);
  const [hasLinkedToken, setHasLinkedToken] = useState(linkedToken.length > 0);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [manualEntry, setManualEntry] = useState(false);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!linkedToken) return;
    setToken(linkedToken);
    setHasLinkedToken(true);
    const url = new URL(window.location.href);
    if (!url.searchParams.has('token')) return;
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [linkedToken]);

  useEffect(() => {
    if (manualEntry) codeInputRef.current?.focus();
  }, [manualEntry]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      setFeedback({ tone: 'error', message: '새 비밀번호는 최소 8자 이상이어야 합니다.' });
      return;
    }
    if (!isPasswordWithinBcryptLimit(password)) {
      setFeedback({ tone: 'error', message: PASSWORD_TOO_LONG_MESSAGE });
      return;
    }
    if (password !== confirmPassword) {
      setFeedback({ tone: 'error', message: '새 비밀번호와 확인 입력이 일치하지 않습니다.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await activate({ token, password });
      await invalidate();
      const message = '비밀번호를 만들었습니다. 동문 수첩 공개 여부를 선택해 주세요.';
      toast.show(message, { type: 'success' });
      router.replace('/directory-consent' as Route);
    } catch (error: unknown) {
      const nextFeedback = activationErrorFeedback(error);
      setFeedback(nextFeedback);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ActivationSetup
      busy={busy}
      codeInputRef={codeInputRef}
      confirmPassword={confirmPassword}
      feedback={feedback}
      hasLinkedToken={hasLinkedToken}
      manualEntry={manualEntry}
      password={password}
      status={status}
      token={token}
      onConfirmPasswordChange={setConfirmPassword}
      onManualEntry={() => setManualEntry(true)}
      onPasswordChange={setPassword}
      onSubmit={onSubmit}
      onTokenChange={setToken}
    />
  );
}
