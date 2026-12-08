"use client";

import { useState, useEffect, useCallback, useMemo } from 'react';
import { MultiImageUpload } from './multi-image-upload';
import type { Post } from '../services/posts';
import {
  collectImageUrls,
  useDiscardUploadsOnLeave,
  useUploadLifecycle,
} from '../lib/upload-lifecycle';

export type PostFormData = {
  title: string;
  content: string;
  category: 'notice' | 'news';
  pinned: boolean;
  cover_image: string | null;
  images: string[];
  published: boolean;
};

type PostFormProps = {
  initialData?: Post;
  submitLabel?: string;
  loadingLabel?: string;
  isPending?: boolean;
  error?: string | null;
  onSubmit: (data: PostFormData) => void | Promise<void>;
  /** mutation + attached 이미지 lifecycle 완료 후 toast/navigation 등 */
  onLifecycleCommitted?: () => void | Promise<void>;
  onCancel?: () => void;
  /** 관리자 전용 옵션 숨김 (카테고리, 공개 상태, 상단 고정) - 일반 사용자 수정 시 */
  hideAdminOptions?: boolean;
  /** 레거시/특수 카테고리 등으로 카테고리 변경을 막고 싶을 때 */
  hideCategory?: boolean;
  /** board 글처럼 published_at으로 공개 여부를 표현하지 않는 경우 공개 상태 숨김 */
  hidePublication?: boolean;
};

type CategoryType = 'notice' | 'news';

const DEFAULT_VALUES = {
  title: '',
  content: '',
  category: 'notice' as CategoryType,
  pinned: false,
  coverImage: null as string | null,
  images: [] as string[],
  published: true,
};

/** 초기 데이터에서 폼 기본값 추출 */
function getInitialValues(initialData?: Post) {
  if (!initialData) return DEFAULT_VALUES;
  const category: CategoryType = initialData.category === 'news' ? 'news' : 'notice';
  return {
    title: initialData.title,
    content: initialData.content,
    category,
    pinned: initialData.pinned || false,
    coverImage: initialData.cover_image ?? null,
    images: initialData.images || [],
    published: initialData.published_at !== null,
  };
}

/** initialData 변경 시 상태 동기화 */
function useSyncInitialData(
  initialData: Post | undefined,
  setters: {
    setTitle: (v: string) => void;
    setContent: (v: string) => void;
    setCategory: (v: CategoryType) => void;
    setPinned: (v: boolean) => void;
    setCoverImage: (v: string | null) => void;
    setImages: (v: string[]) => void;
    setPublished: (v: boolean) => void;
  }
) {
  useEffect(() => {
    if (!initialData) return;
    const vals = getInitialValues(initialData);
    setters.setTitle(vals.title);
    setters.setContent(vals.content);
    setters.setCategory(vals.category);
    setters.setPinned(vals.pinned);
    setters.setCoverImage(vals.coverImage);
    setters.setImages(vals.images);
    setters.setPublished(vals.published);
  }, [initialData, setters]);
}

/** 폼 상태 관리 훅 */
function usePostFormState(initialData?: Post) {
  const init = getInitialValues(initialData);
  const [title, setTitle] = useState(init.title);
  const [content, setContent] = useState(init.content);
  const [category, setCategory] = useState<CategoryType>(init.category);
  const [pinned, setPinned] = useState(init.pinned);
  const [coverImage, setCoverImage] = useState<string | null>(init.coverImage);
  const [images, setImages] = useState<string[]>(init.images);
  const [published, setPublished] = useState(init.published);

  const setters = useMemo(
    () => ({
      setTitle,
      setContent,
      setCategory,
      setPinned,
      setCoverImage,
      setImages,
      setPublished,
    }),
    []
  );

  useSyncInitialData(initialData, setters);

  const getData = useCallback(
    (): PostFormData => ({
      title,
      content,
      category,
      pinned,
      cover_image: coverImage,
      images,
      published,
    }),
    [title, content, category, pinned, coverImage, images, published]
  );

  return {
    title,
    setTitle,
    content,
    setContent,
    category,
    setCategory,
    pinned,
    setPinned,
    coverImage,
    setCoverImage,
    images,
    setImages,
    published,
    setPublished,
    getData,
  };
}

/** 게시글 최대 이미지 수 */
function getMaxImages(): number {
  return 10;
}

/** 관리자 전용 상단 필드 (카테고리) */
function AdminTopFields({
  category,
  setCategory,
}: {
  category: CategoryType;
  setCategory: (v: CategoryType) => void;
}) {
  return <CategoryField value={category} onChange={setCategory} />;
}

/** 관리자 전용 하단 필드 (공개상태 + 핀) */
function AdminBottomFields({
  hidePublication,
  published,
  setPublished,
  pinned,
  setPinned,
}: {
  hidePublication: boolean;
  published: boolean;
  setPublished: (v: boolean) => void;
  pinned: boolean;
  setPinned: (v: boolean) => void;
}) {
  return (
    <>
      {!hidePublication && <PublishField value={published} onChange={setPublished} />}
      <PinnedField value={pinned} onChange={setPinned} />
    </>
  );
}

function PostFormAdminFields({
  hideAdminOptions,
  hideCategory,
  hidePublication,
  category,
  setCategory,
  published,
  setPublished,
  pinned,
  setPinned,
}: {
  hideAdminOptions: boolean;
  hideCategory: boolean;
  hidePublication: boolean;
  category: CategoryType;
  setCategory: (v: CategoryType) => void;
  published: boolean;
  setPublished: (v: boolean) => void;
  pinned: boolean;
  setPinned: (v: boolean) => void;
}) {
  if (hideAdminOptions) return null;

  return (
    <>
      <div hidden={hideCategory}>
        <AdminTopFields category={category} setCategory={setCategory} />
      </div>
      <AdminBottomFields
        hidePublication={hidePublication}
        published={published}
        setPublished={setPublished}
        pinned={pinned}
        setPinned={setPinned}
      />
    </>
  );
}

function PostFormError({ error }: { error: string | null }) {
  if (!error) return null;
  return <ErrorMessage message={error} />;
}

function isSubmitDisabled(title: string, content: string): boolean {
  return !title.trim() || !content.trim();
}

export function PostForm({
  initialData,
  submitLabel = '저장',
  loadingLabel = '저장 중...',
  isPending = false,
  error = null,
  onSubmit,
  onLifecycleCommitted,
  onCancel,
  hideAdminOptions = false,
  hideCategory = false,
  hidePublication = false,
}: PostFormProps) {
  const state = usePostFormState(initialData);
  const [imageError, setImageError] = useState<string | null>(null);
  const [isImageUploading, setIsImageUploading] = useState(false);
  const initialImageUrls = useMemo(() => {
    const init = getInitialValues(initialData);
    return collectImageUrls(init.coverImage, init.images);
  }, [initialData]);
  const uploadLifecycle = useUploadLifecycle(initialImageUrls);
  useDiscardUploadsOnLeave(
    uploadLifecycle.discardSession,
    () => collectImageUrls(state.coverImage, state.images),
  );

  const handleBeforeRemove = useCallback(
    async (url: string) => {
      const result = await uploadLifecycle.removeUpload(url);
      if (!result.ok) {
        setImageError(result.error ?? '이미지 삭제에 실패했습니다.');
        return false;
      }
      setImageError(null);
      return true;
    },
    [uploadLifecycle],
  );

  const handleRegisterUpload = useCallback(
    (url: string) => {
      uploadLifecycle.registerUpload(url);
    },
    [uploadLifecycle],
  );

  const handleSubmit = useCallback(async () => {
    if (isPending || isImageUploading || isSubmitDisabled(state.title, state.content)) return;
    try {
      await Promise.resolve(onSubmit(state.getData()));
      const commit = await uploadLifecycle.commitPendingDeletes();
      if (!commit.ok) {
        setImageError(commit.error ?? '이미지 정리에 실패했습니다.');
        return;
      }
      uploadLifecycle.finalizeSuccessfulSubmit();
      setImageError(null);
      await Promise.resolve(onLifecycleCommitted?.());
    } catch {
      // mutation error는 상위 error prop으로 표시
    }
  }, [isImageUploading, isPending, onLifecycleCommitted, onSubmit, state, uploadLifecycle]);

  const handleCancel = useCallback(async () => {
    await uploadLifecycle.discardSession(
      collectImageUrls(state.coverImage, state.images),
    );
    setImageError(null);
    onCancel?.();
  }, [onCancel, state.coverImage, state.images, uploadLifecycle]);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      <PostFormAdminFields
        hideAdminOptions={hideAdminOptions}
        hideCategory={hideCategory}
        hidePublication={hidePublication}
        category={state.category}
        setCategory={state.setCategory}
        published={state.published}
        setPublished={state.setPublished}
        pinned={state.pinned}
        setPinned={state.setPinned}
      />
      <TitleField value={state.title} onChange={state.setTitle} />
      <ImageField
        coverImage={state.coverImage}
        images={state.images}
        onCoverChange={state.setCoverImage}
        onImagesChange={state.setImages}
        onUploaded={handleRegisterUpload}
        onBeforeRemove={handleBeforeRemove}
        onUploadingChange={setIsImageUploading}
        disabled={isPending}
        maxImages={getMaxImages()}
      />
      <ContentField value={state.content} onChange={state.setContent} />
      <PostFormError error={error ?? imageError} />
      <FormButtons
        onCancel={onCancel ? handleCancel : undefined}
        isPending={isPending}
        isImageUploading={isImageUploading}
        disabled={isSubmitDisabled(state.title, state.content)}
        submitLabel={submitLabel}
        loadingLabel={loadingLabel}
      />
    </form>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Sub-components (complexity isolation)
───────────────────────────────────────────────────────────────────────── */

function CategoryField({
  value,
  onChange,
}: {
  value: CategoryType;
  onChange: (v: CategoryType) => void;
}) {
  return (
    <label className="block text-sm text-text-secondary">
      카테고리
      <select
        className="mt-1 w-full rounded border border-neutral-border px-3 py-2"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value as CategoryType)}
      >
        <option value="notice">공지</option>
        <option value="news">소식</option>
      </select>
    </label>
  );
}

function TitleField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block text-sm text-text-secondary">
      제목
      <input
        className="mt-1 w-full rounded border border-neutral-border px-3 py-2"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder="글 제목을 입력하세요"
      />
    </label>
  );
}

function ImageField({
  coverImage,
  images,
  onCoverChange,
  onImagesChange,
  onUploaded,
  onBeforeRemove,
  onUploadingChange,
  disabled,
  maxImages,
}: {
  coverImage: string | null;
  images: string[];
  onCoverChange: (v: string | null) => void;
  onImagesChange: (v: string[]) => void;
  onUploaded: (url: string) => void;
  onBeforeRemove: (url: string) => Promise<boolean>;
  onUploadingChange: (uploading: boolean) => void;
  disabled: boolean;
  maxImages: number;
}) {
  return (
    <div className="space-y-1">
      <span className="block text-sm text-text-secondary">
        이미지 (선택)
      </span>
      <MultiImageUpload
        coverImage={coverImage}
        images={images}
        onCoverChange={onCoverChange}
        onImagesChange={onImagesChange}
        onUploaded={onUploaded}
        onBeforeRemove={onBeforeRemove}
        onUploadingChange={onUploadingChange}
        disabled={disabled}
        maxImages={maxImages}
      />
    </div>
  );
}

function ContentField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block text-sm text-text-secondary">
      내용
      <textarea
        className="mt-1 w-full rounded border border-neutral-border px-3 py-2"
        rows={8}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        placeholder="내용을 입력하세요"
      />
    </label>
  );
}

function PublishField({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <span className="block text-sm font-medium text-text-secondary">공개 상태</span>
      <div className="flex gap-4">
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          <input
            type="radio"
            name="published"
            checked={value}
            onChange={() => onChange(true)}
            className="border-neutral-border"
          />
          즉시 공개
        </label>
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          <input
            type="radio"
            name="published"
            checked={!value}
            onChange={() => onChange(false)}
            className="border-neutral-border"
          />
          비공개 (초안)
        </label>
      </div>
    </div>
  );
}

function PinnedField({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-sm text-text-secondary">
        <input
          type="checkbox"
          checked={value}
          onChange={(e) => onChange(e.currentTarget.checked)}
          className="rounded border-neutral-border"
        />
        게시판 상단 고정
      </label>
      <p className="text-xs text-text-muted">공지/소식 목록에서 상단에 고정됩니다.</p>
    </div>
  );
}

function ErrorMessage({ message }: { message: string }) {
  return (
    <p role="alert" className="text-sm text-state-error">
      {message}
    </p>
  );
}

function FormButtons({
  onCancel,
  isPending,
  isImageUploading,
  disabled,
  submitLabel,
  loadingLabel,
}: {
  onCancel?: () => void;
  isPending: boolean;
  isImageUploading: boolean;
  disabled: boolean;
  submitLabel: string;
  loadingLabel: string;
}) {
  return (
    <div className="flex gap-2">
      {onCancel && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded border border-neutral-border px-4 py-2 text-sm font-medium text-text-secondary hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400"
          onClick={onCancel}
        >
          취소
        </button>
      )}
      <button
        type="submit"
        className="inline-flex min-h-11 items-center rounded bg-brand-700 px-4 py-2 text-sm font-medium text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 disabled:opacity-50"
        disabled={isPending || isImageUploading || disabled}
        aria-busy={isPending || isImageUploading}
      >
        {isPending ? loadingLabel : isImageUploading ? '이미지 업로드 중…' : submitLabel}
      </button>
    </div>
  );
}
