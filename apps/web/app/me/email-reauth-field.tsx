"use client";

export function EmailReauthField({
  value,
  error,
  onChange,
}: {
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  const errorId = 'profile-current-password-error';
  return (
    <div className="sm:col-span-2 rounded-lg border border-brand-200 bg-brand-50/40 p-3">
      <label className="block text-sm text-text-secondary">
        현재 비밀번호 (이메일 변경 확인)
        <input
          type="password"
          autoComplete="current-password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          placeholder="계정 보호를 위해 현재 비밀번호를 입력해 주세요"
          className="mt-1 min-h-11 w-full min-w-0 rounded-md border border-neutral-border bg-white px-3 py-2 text-text-primary placeholder:text-text-muted focus:border-brand-500 focus:outline-hidden focus:ring-2 focus:ring-brand-400"
        />
      </label>
      <p className="mt-1 text-xs text-text-muted">
        계정 복구 이메일을 안전하게 변경하기 위해 현재 비밀번호 확인이 필요합니다.
      </p>
      {error ? (
        <p id={errorId} role="alert" className="mt-1 text-xs text-state-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
