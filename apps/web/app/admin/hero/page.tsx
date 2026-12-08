"use client";

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { ConfirmDialog } from '../../../components/confirm-dialog';
import { AdminAuthState } from '../../../components/admin-auth-state';
import { useToast } from '../../../components/toast';
import { useAuth } from '../../../hooks/useAuth';
import { ApiError } from '../../../lib/api';
import { apiErrorToMessage } from '../../../lib/error-map';
import { getAdminHeroTargetHref } from '../../../lib/post-links';
import { hasPermissionSession } from '../../../lib/rbac';
import {
  deleteAdminHeroItem,
  listAdminHeroItems,
  updateAdminHeroItem,
  type HeroItem,
} from '../../../services/hero';

const PAGE_SIZE = 50;

function targetLabel(item: HeroItem): string {
  if (item.target_type === 'event') return `행사 #${item.target_id}`;
  return `게시글 #${item.target_id}`;
}

function targetHref(item: HeroItem): string {
  return getAdminHeroTargetHref(item.target_type, item.target_id);
}

function shouldShowEmptyState(
  isLoading: boolean,
  isError: boolean,
  itemsLength: number
): boolean {
  if (isLoading) return false;
  if (isError) return false;
  return itemsLength === 0;
}

function buildDeleteDescription(target: HeroItem | null): string {
  if (!target) return '';
  return `"${targetLabel(target)}" 배너를 삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`;
}

export default function AdminHeroPage() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const [page, setPage] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<HeroItem | null>(null);
  const canManageHero = auth.status === 'authorized'
    && hasPermissionSession(auth.data, 'admin_hero');

  const query = useQuery({
    queryKey: ['admin-hero', page],
    queryFn: () => listAdminHeroItems({ limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    enabled: canManageHero,
    retry: false,
  });

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const total = query.data?.total ?? 0;
  const hasMore = (page + 1) * PAGE_SIZE < total;
  const hasItems = items.length > 0;
  const showEmpty = shouldShowEmptyState(query.isLoading, query.isError, items.length);
  const deleteDescription = buildDeleteDescription(deleteTarget);

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteAdminHeroItem(id),
    onSuccess: () => {
      show('배너가 삭제되었습니다.', { type: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['admin-hero'] });
      setDeleteTarget(null);
    },
    onError: (e: unknown) => {
      if (e instanceof ApiError) {
        show(apiErrorToMessage(e.code, e.message), { type: 'error' });
      } else {
        show('삭제 중 오류가 발생했습니다.', { type: 'error' });
      }
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (params: { id: number; enabled?: boolean; pinned?: boolean }) =>
      updateAdminHeroItem(params.id, {
        enabled: params.enabled,
        pinned: params.pinned,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-hero'] });
    },
    onError: (e: unknown) => {
      if (e instanceof ApiError) {
        show(apiErrorToMessage(e.code, e.message), { type: 'error' });
      } else {
        show('저장 중 오류가 발생했습니다.', { type: 'error' });
      }
    },
  });

  if (auth.status !== 'authorized') {
    return <AdminAuthState status={auth.status} />;
  }
  if (!canManageHero) {
    return <div className="p-6 text-sm text-text-secondary">해당 화면 접근 권한이 없습니다.</div>;
  }

  return (
      <section className="mx-auto max-w-4xl space-y-4 p-6">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold">홈 배너(히어로) 관리</h1>
          <p className="text-sm text-text-secondary">
            배너 지정/해제는 “게시물 관리”, “행사 관리”에서 하고, 여기서는 배너 문구·이미지 맞춤 설정과 삭제를 관리합니다.
          </p>
        </header>

        <p hidden={!query.isLoading} className="text-sm text-text-secondary">
          불러오는 중…
        </p>
        {query.isError ? (
          <div role="alert" className="space-y-2 rounded border border-state-error-ring bg-state-error-subtle p-4 text-sm text-state-error">
            <p>목록을 불러오지 못했습니다.</p>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="inline-flex min-h-11 items-center rounded border border-state-error-ring bg-white px-3 py-2 text-sm font-medium text-text-primary hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
            >
              다시 불러오기
            </button>
          </div>
        ) : null}

        <div hidden={!showEmpty} className="rounded border border-neutral-border bg-white p-6 text-sm text-text-secondary">
          등록된 배너가 없습니다. 게시물/행사 관리에서 배너를 켜주세요.
        </div>

        <ul hidden={!hasItems} className="divide-y rounded border border-neutral-border bg-white">
          {items.map((item) => (
            <li key={item.id} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium text-text-primary">{targetLabel(item)}</span>
                  <a
                    href={targetHref(item)}
                    className="inline-flex min-h-11 items-center px-1 text-xs text-text-secondary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
                    target="_blank"
                    rel="noreferrer"
                  >
                    미리보기
                  </a>
                  {!item.enabled ? (
                    <span className="rounded bg-neutral-subtle px-2 py-0.5 text-xs text-text-secondary">비노출</span>
                  ) : null}
                  {item.pinned ? (
                    <span className="rounded bg-state-warning-subtle px-2 py-0.5 text-xs font-medium text-state-warning">상단 고정</span>
                  ) : null}
                </div>
                <div className="text-xs text-text-muted">
                  {item.title_override ? '배너 제목 별도 지정' : '제목: 대상 값 사용'} ·{' '}
                  {item.description_override ? '배너 설명 별도 지정' : '설명: 대상 값 사용'} ·{' '}
                  {item.image_override ? '배너 이미지 별도 지정' : '이미지: 대상/기본값'}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-11 items-center gap-2 px-1 text-sm text-text-secondary">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    onChange={(e) => toggleMutation.mutate({ id: item.id, enabled: e.currentTarget.checked })}
                    disabled={toggleMutation.isPending}
                    className="h-5 w-5 rounded border-neutral-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
                  />
                  노출
                </label>
                <label className="inline-flex min-h-11 items-center gap-2 px-1 text-sm text-text-secondary">
                  <input
                    type="checkbox"
                    checked={item.pinned}
                    onChange={(e) => toggleMutation.mutate({ id: item.id, pinned: e.currentTarget.checked })}
                    disabled={toggleMutation.isPending}
                    className="h-5 w-5 rounded border-neutral-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
                  />
                  상단 고정
                </label>
                <Link
                  href={`/admin/hero/${item.id}/edit`}
                  className="inline-flex min-h-11 items-center rounded border border-neutral-border px-3 py-2 text-sm font-medium text-text-secondary hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
                >
                  수정
                </Link>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center rounded border border-state-error-ring px-3 py-2 text-sm font-medium text-state-error hover:bg-state-error-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-state-error"
                  onClick={() => setDeleteTarget(item)}
                >
                  삭제
                </button>
              </div>
            </li>
          ))}
        </ul>

        <div hidden={!hasItems} className="flex justify-between pt-2">
          <button
            type="button"
            className="inline-flex min-h-11 items-center rounded border px-3 py-2 text-sm text-text-secondary hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 disabled:opacity-40"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0 || query.isLoading}
          >
            이전
          </button>
          <button
            type="button"
            className="inline-flex min-h-11 items-center rounded border px-3 py-2 text-sm text-text-secondary hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 disabled:opacity-40"
            onClick={() => setPage((p) => p + 1)}
            disabled={!hasMore || query.isLoading}
          >
            다음
          </button>
        </div>

        <ConfirmDialog
          open={deleteTarget != null}
          title="배너 삭제"
          description={deleteDescription}
          confirmLabel="삭제"
          variant="danger"
          isPending={deleteMutation.isPending}
          onConfirm={() => {
            if (!deleteTarget) return;
            deleteMutation.mutate(deleteTarget.id);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      </section>
  );
}
