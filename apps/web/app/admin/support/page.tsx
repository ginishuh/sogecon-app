"use client";

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AdminAuthState } from '../../../components/admin-auth-state';
import { RequirePermission } from '../../../components/require-permission';
import { Button } from '../../../components/ui/button';
import {
  CONTROL_BASE,
  CONTROL_SIZE,
  CONTROL_VARIANT,
  FIELD_CONTROL,
} from '../../../components/ui/styles';
import { useAuth } from '../../../hooks/useAuth';
import {
  listAdminSupportTickets,
  type SupportTicketRead,
} from '../../../services/support';

function formatDate(value: string): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('ko-KR');
}

function filterTickets(items: SupportTicketRead[], query: string): SupportTicketRead[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    const haystack = [
      item.subject,
      item.body,
      item.member_email ?? '',
      item.contact ?? '',
      item.client_ip ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function SupportFilters({
  limit,
  search,
  onChangeLimit,
  onChangeSearch,
  onRefresh,
}: {
  limit: number;
  search: string;
  onChangeLimit: (value: number) => void;
  onChangeSearch: (value: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3 rounded border border-neutral-border bg-white p-3">
      <label className="min-w-24 text-xs text-text-secondary">
        조회 개수
        <select
          className={`${FIELD_CONTROL} mt-1 text-sm`}
          value={limit}
          onChange={(event) => onChangeLimit(parseInt(event.currentTarget.value, 10))}
        >
          {[20, 50, 100, 200].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <label className="min-w-0 flex-1 text-xs text-text-secondary sm:max-w-72">
        검색
        <input
          className={`${FIELD_CONTROL} mt-1 text-sm`}
          placeholder="제목/본문/이메일/연락처/IP"
          value={search}
          onChange={(event) => onChangeSearch(event.currentTarget.value)}
        />
      </label>
      <button
        type="button"
        className={`${CONTROL_BASE} ${CONTROL_SIZE.sm} ${CONTROL_VARIANT.secondary}`}
        onClick={onRefresh}
      >
        새로고침
      </button>
    </div>
  );
}

function SupportBodyCell({
  body,
  expanded,
  onToggle,
}: {
  body: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const isLong = body.length > 90 || body.includes('\n');
  return (
    <div className="space-y-1">
      <p
        className={`whitespace-pre-wrap wrap-break-word ${isLong && !expanded ? 'line-clamp-3' : ''}`}
        title={body}
      >
        {body}
      </p>
      {isLong ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="inline-flex min-h-11 items-center text-xs font-medium text-brand-700 underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
        >
          {expanded ? '접기' : '본문 펼치기'}
        </button>
      ) : null}
    </div>
  );
}

function AdminSupportPageContent() {
  const [limit, setLimit] = useState(50);
  const [search, setSearch] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  const query = useQuery({
    queryKey: ['admin-support-tickets', limit],
    queryFn: () => listAdminSupportTickets(limit),
    staleTime: 10_000,
  });

  const items = useMemo(
    () => filterTickets(query.data ?? [], search),
    [query.data, search]
  );

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-4 p-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">문의 내역</h1>
        <p className="text-sm text-text-secondary">
          회원이 제출한 문의를 최근순으로 확인합니다.
        </p>
      </div>

      <SupportFilters
        limit={limit}
        search={search}
        onChangeLimit={setLimit}
        onChangeSearch={setSearch}
        onRefresh={() => void query.refetch()}
      />

      {query.isLoading ? (
        <p className="rounded border border-neutral-border bg-white px-3 py-8 text-center text-text-muted">
          로딩 중...
        </p>
      ) : query.isError ? (
        <div role="alert" className="space-y-3 rounded border border-state-error-ring bg-state-error-subtle px-4 py-6 text-center text-sm text-state-error">
          <p>문의 내역을 불러오지 못했습니다.</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>
            다시 불러오기
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded border border-neutral-border bg-white px-3 py-8 text-center text-text-muted">
          조회 결과가 없습니다.
        </p>
      ) : (
        <>
          <ul className="space-y-3 md:hidden" aria-label="문의 내역 목록">
            {items.map((item) => (
              <li key={item.id} className="space-y-2 rounded-xl border border-neutral-border bg-white p-4 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-text-primary wrap-break-word">{item.subject}</p>
                  <span className="shrink-0 text-xs text-text-muted">{formatDate(item.created_at)}</span>
                </div>
                <div className="text-text-secondary">
                  <SupportBodyCell
                    body={item.body}
                    expanded={expandedIds.has(item.id)}
                    onToggle={() => toggleExpand(item.id)}
                  />
                </div>
                <dl className="grid grid-cols-2 gap-2 border-t border-neutral-border pt-2 text-xs text-text-secondary">
                  <div><dt className="text-text-muted">이메일</dt><dd className="break-all">{item.member_email ?? '-'}</dd></div>
                  <div><dt className="text-text-muted">연락처</dt><dd>{item.contact ?? '-'}</dd></div>
                  <div className="col-span-2"><dt className="text-text-muted">IP</dt><dd className="font-mono">{item.client_ip ?? '-'}</dd></div>
                </dl>
              </li>
            ))}
          </ul>

          <div className="hidden overflow-x-auto rounded border border-neutral-border bg-white md:block">
            <table className="min-w-[960px] text-left text-sm">
              <thead>
                <tr className="border-b bg-surface-raised">
                  <th className="p-2">접수시각</th>
                  <th className="p-2">제목</th>
                  <th className="p-2">본문</th>
                  <th className="p-2">회원 이메일</th>
                  <th className="p-2">연락처</th>
                  <th className="p-2">IP</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b align-top last:border-0">
                    <td className="p-2 text-xs text-text-secondary">
                      {formatDate(item.created_at)}
                    </td>
                    <td className="max-w-[220px] p-2 font-medium text-text-primary">
                      <p className="line-clamp-2 wrap-break-word">{item.subject}</p>
                    </td>
                    <td className="max-w-[420px] p-2 text-text-secondary">
                      <SupportBodyCell
                        body={item.body}
                        expanded={expandedIds.has(item.id)}
                        onToggle={() => toggleExpand(item.id)}
                      />
                    </td>
                    <td className="p-2 text-text-secondary">{item.member_email ?? '-'}</td>
                    <td className="p-2 text-text-secondary">{item.contact ?? '-'}</td>
                    <td className="p-2 font-mono text-xs text-text-secondary">
                      {item.client_ip ?? '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export default function AdminSupportPage() {
  const { status } = useAuth();

  if (status !== 'authorized') {
    return <AdminAuthState status={status} />;
  }

  return (
    <RequirePermission
      permission="admin_support"
      fallback={
        <div className="p-4 text-sm text-text-secondary">
          해당 화면 접근 권한이 없습니다.
        </div>
      }
    >
      <AdminSupportPageContent />
    </RequirePermission>
  );
}
