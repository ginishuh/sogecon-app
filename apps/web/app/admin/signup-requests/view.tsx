"use client";

import {
  buildActivationMessage,
  buildActivationUrl,
} from '../../../lib/activation';
import { formatPhone } from '../../../lib/phone-utils';
import {
  CONTROL_BASE,
  CONTROL_SIZE,
  CONTROL_VARIANT,
  FIELD_CONTROL,
} from '../../../components/ui/styles';
import type {
  SignupActivationIssueResponse,
  SignupActivationIssueLogRead,
  SignupRequestRead,
  SignupRequestStatus,
} from '../../../services/signup-requests';

import {
  ActivationEmailStatus,
  LINK_OUTDATED,
  OutdatedLinkNotice,
  RESEND_USELESS,
  sendFailureCode,
} from './activation-email';

export {
  LINK_OUTDATED,
  approveFeedback,
  isCardBlockingSendFailure,
  reissueFeedback,
  type ActivationEmailResult,
} from './activation-email';

export type ListState = 'loading' | 'error' | 'empty' | 'ready';

function issueTypeLabel(value: string): string {
  if (value === 'approve') return '승인 발급';
  if (value === 'reissue') return '재발급';
  if (value === 'send') return '안내 메일';
  return value;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('ko-KR');
}

function statusBadgeClass(status: SignupRequestStatus): string {
  if (status === 'pending') return 'bg-state-info-subtle text-state-info ring-state-info-ring';
  if (status === 'approved') return 'bg-state-success-subtle text-state-success ring-state-success-ring';
  if (status === 'rejected') return 'bg-state-error-subtle text-state-error ring-state-error-ring';
  return 'bg-neutral-subtle text-text-secondary ring-neutral-border';
}

export function signupRequestStatusLabel(status: SignupRequestStatus): string {
  if (status === 'pending') return '대기';
  if (status === 'approved') return '승인';
  if (status === 'rejected') return '반려';
  return '활성화 완료';
}

const secondaryButtonClass = `${CONTROL_BASE} ${CONTROL_SIZE.sm} ${CONTROL_VARIANT.secondary}`;
const primaryButtonClass = `${CONTROL_BASE} ${CONTROL_SIZE.sm} ${CONTROL_VARIANT.primary}`;
const dangerButtonClass = `${CONTROL_BASE} ${CONTROL_SIZE.sm} ${CONTROL_VARIANT.danger}`;

export function getListState(params: {
  isLoading: boolean;
  isError: boolean;
  itemsLength: number;
}): ListState {
  if (params.isLoading) return 'loading';
  if (params.isError) return 'error';
  if (params.itemsLength === 0) return 'empty';
  return 'ready';
}

function ListFallback({ state, onRetry }: { state: ListState; onRetry?: () => void }) {
  if (state === 'loading') {
    return <p className="rounded border border-neutral-border bg-white px-3 py-8 text-center text-text-muted">로딩 중...</p>;
  }
  if (state === 'error') {
    return (
      <div role="alert" className="space-y-3 rounded border border-state-error-ring bg-state-error-subtle px-4 py-6 text-center text-sm text-state-error">
        <p>목록을 불러오지 못했습니다.</p>
        {onRetry ? (
          <button type="button" className={secondaryButtonClass} onClick={onRetry}>
            다시 불러오기
          </button>
        ) : null}
      </div>
    );
  }
  if (state === 'empty') {
    return <p className="rounded border border-neutral-border bg-white px-3 py-8 text-center text-text-muted">조회 결과가 없습니다.</p>;
  }
  return null;
}

export function ApproveTokenCard({
  lastApprove,
  activationLogs,
  onCopyToken,
  onCopyLink,
  onCopyMessage,
  onSendEmail,
  isSendPending,
}: {
  lastApprove: SignupActivationIssueResponse | null;
  /** null이면 현재 카드의 이력을 불러오는 중이다. */
  activationLogs: SignupActivationIssueLogRead[] | null;
  onCopyToken: () => void;
  onCopyLink: () => void;
  onCopyMessage: () => void;
  onSendEmail: () => void;
  isSendPending: boolean;
}) {
  if (lastApprove == null) return null;

  const { name, student_id } = lastApprove.activation_context;
  const activationUrl = buildActivationUrl(lastApprove.activation_token);
  const activationMessage = buildActivationMessage(name, student_id, activationUrl);
  const currentIssue = lastApprove.activation_issue;

  const failureCode = sendFailureCode(lastApprove.activation_email);
  if (failureCode === LINK_OUTDATED) {
    return <OutdatedLinkNotice name={name} studentId={student_id} />;
  }
  const canSend = !RESEND_USELESS.has(failureCode);

  const copyBtnClass = `${CONTROL_BASE} ${CONTROL_SIZE.sm} border border-state-success-ring bg-white text-state-success hover:bg-surface-raised`;
  const sendBtnClass = `${CONTROL_BASE} ${CONTROL_SIZE.sm} ${CONTROL_VARIANT.primary}`;

  return (
    <div className="space-y-3 rounded border border-state-success-ring bg-state-success-subtle p-4">
      <p className="text-sm font-medium text-state-success">
        최근 발급 대상: {name} ({student_id})
      </p>
      <p className="text-xs text-state-success">
        최근 발급: {issueTypeLabel(currentIssue.issued_type)} · 담당 {currentIssue.issued_by_student_id} ·{' '}
        {formatDate(currentIssue.issued_at)}
      </p>

      <div className="space-y-2 rounded bg-white px-3 py-3">
        <p className="text-sm text-text-primary">
          보낼 주소:{' '}
          <span className="font-medium">
            {lastApprove.activation_context.email || '없음 (회원 정보를 확인하세요)'}
          </span>
        </p>
        <ActivationEmailStatus email={lastApprove.activation_email} />
        {canSend ? (
          <button
            type="button"
            className={sendBtnClass}
            onClick={onSendEmail}
            disabled={isSendPending}
          >
            {isSendPending
              ? '보내는 중...'
              : lastApprove.activation_email.status === 'sent'
                ? '안내 메일 다시 보내기'
                : '안내 메일 보내기'}
          </button>
        ) : null}
      </div>

      {/* 계정 활성화 코드 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-state-success">계정 활성화 코드</span>
          <button type="button" className={copyBtnClass} onClick={onCopyToken}>
            코드 복사
          </button>
        </div>
        <p className="break-all rounded bg-white px-3 py-2 text-xs text-text-secondary">
          {lastApprove.activation_token}
        </p>
      </div>

      {/* 활성화 링크 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-state-success">활성화 링크</span>
          <button type="button" className={copyBtnClass} onClick={onCopyLink}>
            링크 복사
          </button>
        </div>
        <p className="break-all rounded bg-white px-3 py-2 text-xs text-text-secondary">
          {activationUrl}
        </p>
      </div>

      {/* 안내문구 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-state-success">안내문구</span>
          <button type="button" className={copyBtnClass} onClick={onCopyMessage}>
            안내문구 복사
          </button>
        </div>
        <p className="whitespace-pre-line break-all rounded bg-white px-3 py-2 text-xs text-text-secondary">
          {activationMessage}
        </p>
      </div>

      <div className="space-y-1">
        <span className="text-xs font-medium text-state-success">최근 발급 이력</span>
        {activationLogs == null ? (
          <p className="rounded bg-white px-3 py-2 text-xs text-text-muted" role="status">
            발급 이력을 불러오는 중입니다.
          </p>
        ) : activationLogs.length === 0 ? (
          <p className="rounded bg-white px-3 py-2 text-xs text-text-muted">
            아직 발급 이력이 없습니다.
          </p>
        ) : (
          <ul className="space-y-1">
            {activationLogs.slice(0, 5).map((log) => (
              <li key={log.id} className="rounded bg-white px-3 py-2 text-xs text-text-secondary">
                {formatDate(log.issued_at)} · {issueTypeLabel(log.issued_type)} · 담당{' '}
                {log.issued_by_student_id}
                {log.recipient_masked ? ` · ${log.recipient_masked}` : ''}
                {log.issued_type === 'send' ? '' : ` · 토큰 식별자 ${log.token_tail ?? '-'}`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function FiltersPanel({
  searchInput,
  statusFilter,
  onSearchInput,
  onStatusFilter,
  onSearch,
}: {
  searchInput: string;
  statusFilter: SignupRequestStatus | 'all';
  onSearchInput: (value: string) => void;
  onStatusFilter: (value: SignupRequestStatus | 'all') => void;
  onSearch: () => void;
}) {
  return (
    <div className="grid gap-3 rounded border border-neutral-border bg-white p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
      <label htmlFor="signup-request-search" className="min-w-0 text-xs text-text-secondary">
        검색
        <input
          id="signup-request-search"
          type="search"
          className={`${FIELD_CONTROL} mt-1 text-sm`}
          placeholder="학번/이름/이메일"
          value={searchInput}
          onChange={(e) => onSearchInput(e.currentTarget.value)}
        />
      </label>
      <label htmlFor="signup-request-status" className="text-xs text-text-secondary">
        상태
        <select
          id="signup-request-status"
          className={`${FIELD_CONTROL} mt-1 text-sm sm:w-auto`}
          value={statusFilter}
          onChange={(e) => onStatusFilter(e.currentTarget.value as SignupRequestStatus | 'all')}
        >
          <option value="all">전체</option>
          <option value="pending">대기</option>
          <option value="approved">승인</option>
          <option value="rejected">반려</option>
          <option value="activated">활성화 완료</option>
        </select>
      </label>
      <button
        type="button"
        className={primaryButtonClass}
        onClick={onSearch}
      >
        조회
      </button>
    </div>
  );
}

export function RejectPanel({
  target,
  reason,
  isPending,
  onReason,
  onConfirm,
  onCancel,
}: {
  target: SignupRequestRead | null;
  reason: string;
  isPending: boolean;
  onReason: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (target == null) return null;

  return (
    <div className="space-y-2 rounded border border-state-error-ring bg-state-error-subtle p-4">
      <p className="text-sm font-medium text-state-error">{target.name} ({target.student_id})</p>
      <label
        htmlFor={`signup-request-reject-reason-${target.id}`}
        className="block text-sm font-medium text-state-error"
      >
        반려 사유
      </label>
      <textarea
        id={`signup-request-reject-reason-${target.id}`}
        rows={3}
        className={`${FIELD_CONTROL} min-h-24 resize-y text-sm`}
        value={reason}
        onChange={(e) => onReason(e.currentTarget.value)}
      />
      <div className="flex gap-2">
        <button
          type="button"
          className={dangerButtonClass}
          disabled={isPending || reason.trim().length === 0}
          onClick={onConfirm}
        >
          {isPending ? '처리 중...' : '반려 확정'}
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={onCancel}
        >
          취소
        </button>
      </div>
    </div>
  );
}

function SignupRequestMobileCard({
  row,
  isApprovePending,
  isReissuePending,
  isRejectPending,
  onApprove,
  onReissue,
  onStartReject,
}: {
  row: SignupRequestRead;
  isApprovePending: boolean;
  isReissuePending: boolean;
  isRejectPending: boolean;
  onApprove: (id: number) => void;
  onReissue: (id: number) => void;
  onStartReject: (row: SignupRequestRead) => void;
}) {
  return (
    <article className="rounded border border-neutral-border bg-white p-3">
      <p className="font-medium text-text-primary">{row.name} ({row.student_id})</p>
      <p className="text-xs text-text-secondary">{row.email}</p>
      <p className="mt-1 text-xs text-text-muted">
        기수 {row.cohort}
        {row.major ? ` · ${row.major}` : ''}
        {row.phone ? ` · ${formatPhone(row.phone)}` : ''}
      </p>
      <div className="mt-2 flex items-center justify-between">
        <span className={`inline-flex rounded px-2 py-0.5 text-xs ring-1 ${statusBadgeClass(row.status)}`}>
          {signupRequestStatusLabel(row.status)}
        </span>
        <p className="text-xs text-text-muted">신청: {formatDate(row.requested_at)}</p>
      </div>
      {row.reject_reason ? <p className="mt-1 text-xs text-state-error">반려 사유: {row.reject_reason}</p> : null}
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          className={`${secondaryButtonClass} border-state-success-ring text-state-success`}
          disabled={row.status !== 'pending' || isApprovePending}
          onClick={() => onApprove(row.id)}
        >
          승인
        </button>
        <button
          type="button"
          className={`${secondaryButtonClass} border-brand-500 text-brand-700`}
          disabled={row.status !== 'approved' || isReissuePending}
          onClick={() => onReissue(row.id)}
        >
          재발급·메일 발송
        </button>
        <button
          type="button"
          className={`${secondaryButtonClass} border-state-error-ring text-state-error`}
          disabled={row.status !== 'pending' || isRejectPending}
          onClick={() => onStartReject(row)}
        >
          반려
        </button>
      </div>
    </article>
  );
}

export function SignupRequestsTable({
  state,
  items,
  isApprovePending,
  isReissuePending,
  isRejectPending,
  onRetry,
  onApprove,
  onReissue,
  onStartReject,
}: {
  state: ListState;
  items: SignupRequestRead[];
  isApprovePending: boolean;
  isReissuePending: boolean;
  isRejectPending: boolean;
  onRetry?: () => void;
  onApprove: (id: number) => void;
  onReissue: (id: number) => void;
  onStartReject: (row: SignupRequestRead) => void;
}) {
  if (state !== 'ready') return <ListFallback state={state} onRetry={onRetry} />;

  return (
    <>
      <div className="space-y-3 md:hidden">
        {items.map((row) => (
          <SignupRequestMobileCard
            key={`mobile:${row.id}`}
            row={row}
            isApprovePending={isApprovePending}
            isReissuePending={isReissuePending}
            isRejectPending={isRejectPending}
            onApprove={onApprove}
            onReissue={onReissue}
            onStartReject={onStartReject}
          />
        ))}
      </div>

      <div className="hidden overflow-x-auto rounded border border-neutral-border bg-white md:block">
        <table className="min-w-[980px] text-left text-sm">
          <thead>
            <tr className="border-b bg-surface-raised">
              <th className="px-3 py-2">기본 정보</th>
              <th className="px-3 py-2">상태</th>
              <th className="px-3 py-2">신청/결정 시각</th>
              <th className="px-3 py-2 text-right">액션</th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.id} className="border-b align-top">
                <td className="px-3 py-2">
                  <p className="font-medium text-text-primary">{row.name} ({row.student_id})</p>
                  <p className="text-xs text-text-secondary">{row.email}</p>
                  <p className="mt-1 text-xs text-text-muted">
                    기수 {row.cohort}
                    {row.major ? ` · ${row.major}` : ''}
                    {row.phone ? ` · ${formatPhone(row.phone)}` : ''}
                  </p>
                </td>
                <td className="px-3 py-2">
                  <span className={`inline-flex rounded px-2 py-0.5 text-xs ring-1 ${statusBadgeClass(row.status)}`}>
                    {signupRequestStatusLabel(row.status)}
                  </span>
                  {row.reject_reason ? <p className="mt-1 text-xs text-state-error">{row.reject_reason}</p> : null}
                </td>
                <td className="px-3 py-2 text-xs text-text-secondary">
                  <p>신청: {formatDate(row.requested_at)}</p>
                  <p>결정: {formatDate(row.decided_at)}</p>
                  <p>활성화: {formatDate(row.activated_at)}</p>
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className={`${secondaryButtonClass} border-state-success-ring text-state-success`}
                      disabled={row.status !== 'pending' || isApprovePending}
                      onClick={() => onApprove(row.id)}
                    >
                      승인
                    </button>
                    <button
                      type="button"
                      className={`${secondaryButtonClass} border-brand-500 text-brand-700`}
                      disabled={row.status !== 'approved' || isReissuePending}
                      onClick={() => onReissue(row.id)}
                    >
                      재발급·메일 발송
                    </button>
                    <button
                      type="button"
                      className={`${secondaryButtonClass} border-state-error-ring text-state-error`}
                      disabled={row.status !== 'pending' || isRejectPending}
                      onClick={() => onStartReject(row)}
                    >
                      반려
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function PaginationBar({
  page,
  total,
  totalPages,
  isFetching,
  onPrev,
  onNext,
}: {
  page: number;
  total: number;
  totalPages: number;
  isFetching: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <p className="text-xs text-text-secondary">
        페이지 {page + 1} / {totalPages} · 총 {total}건
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={page === 0 || isFetching}
          onClick={onPrev}
        >
          이전
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={page >= totalPages - 1 || isFetching}
          onClick={onNext}
        >
          다음
        </button>
      </div>
    </div>
  );
}
