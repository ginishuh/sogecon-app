import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';

import BoardNewPage from '../app/board/new/page';
import { HeroItemForm } from '../components/hero-item-form';
import { PostForm } from '../components/post-form';

const createPostMock = vi.fn();
const uploadImageMock = vi.fn();
const deleteUploadMock = vi.fn();
const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    status: 'authorized' as const,
    data: { kind: 'member' as const, email: 'user@example.com', student_id: '20250001' },
  }),
}));

vi.mock('../services/posts', () => ({
  createPost: (...args: unknown[]) => createPostMock(...args),
}));

vi.mock('../services/uploads', () => ({
  uploadImage: (...args: unknown[]) => uploadImageMock(...args),
  deleteUpload: (...args: unknown[]) => deleteUploadMock(...args),
  filenameFromUploadUrl: (url: string) => {
    const marker = '/media/images/';
    const index = url.indexOf(marker);
    if (index < 0) return null;
    return url.slice(index + marker.length).split('?')[0] || null;
  },
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderWithQuery(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('이미지 업로드 진행 중 제출 차단 회귀 검증', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createPostMock.mockResolvedValue({ id: 101 });
    deleteUploadMock.mockResolvedValue(undefined);
  });

  it('게시판 글쓰기에서 이미지 업로드 중에는 제출을 막고 완료 후 cover_image를 포함해 등록한다', async () => {
    const deferred = createDeferred<{ url: string }>();
    uploadImageMock.mockReturnValueOnce(deferred.promise);

    renderWithQuery(<BoardNewPage />);

    fireEvent.change(screen.getByLabelText(/^제목/), { target: { value: '사진 포함 글' } });
    fireEvent.change(screen.getByLabelText(/^내용/), { target: { value: '본문입니다.' } });

    const submitButton = screen.getByRole('button', { name: '게시글 등록하기' });
    expect(submitButton).toBeEnabled();

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const file = new File(['img-bytes'], 'cover.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    const uploadingButton = await screen.findByRole('button', { name: '이미지 업로드 중…' });
    expect(uploadingButton).toBeDisabled();
    expect(screen.getByText('이미지 업로드가 끝난 뒤 게시글을 등록할 수 있어요.')).toBeInTheDocument();

    // Enter 제출 등 직접 form submit 이벤트가 발생해도 cover_image: null로 등록되면 안 된다.
    const form = uploadingButton.closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    expect(createPostMock).not.toHaveBeenCalled();

    deferred.resolve({ url: 'https://api.example.com/media/images/cover-ok.jpg' });

    const readyButton = await screen.findByRole('button', { name: '게시글 등록하기' });
    await waitFor(() => expect(readyButton).toBeEnabled());
    fireEvent.click(readyButton);

    await waitFor(() =>
      expect(createPostMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '사진 포함 글',
          content: '본문입니다.',
          cover_image: 'https://api.example.com/media/images/cover-ok.jpg',
        }),
      ),
    );
  });

  it('게시판 글쓰기에서 이미지 업로드 실패 후 오류를 안내하고 사진 없이 등록할 수 있다', async () => {
    uploadImageMock.mockRejectedValueOnce(new Error('network fail'));

    renderWithQuery(<BoardNewPage />);

    fireEvent.change(screen.getByLabelText(/^제목/), { target: { value: '실패 후 등록' } });
    fireEvent.change(screen.getByLabelText(/^내용/), { target: { value: '본문입니다.' } });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    const file = new File(['img-bytes'], 'broken.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    expect(await screen.findByRole('alert')).toHaveTextContent(/사진 없이 진행할 수 있습니다/);

    const submitButton = screen.getByRole('button', { name: '게시글 등록하기' });
    expect(submitButton).toBeEnabled();
    fireEvent.click(submitButton);

    await waitFor(() =>
      expect(createPostMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '실패 후 등록',
          cover_image: null,
        }),
      ),
    );
  });

  it('PostForm은 MultiImageUpload 업로드 진행 중 저장 버튼을 비활성화하고 완료 후 이미지를 포함해 제출한다', async () => {
    const deferred = createDeferred<{ url: string }>();
    uploadImageMock.mockReturnValueOnce(deferred.promise);
    const onSubmit = vi.fn();

    render(<PostForm onSubmit={onSubmit} submitLabel="저장" />);

    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '공지 제목' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '공지 본문' } });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    const file = new File(['img-bytes'], 'notice.png', { type: 'image/png' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    const uploadingBtn = await screen.findByRole('button', { name: '이미지 업로드 중…' });
    expect(uploadingBtn).toBeDisabled();
    fireEvent.click(uploadingBtn);
    expect(onSubmit).not.toHaveBeenCalled();

    deferred.resolve({ url: 'https://api.example.com/media/images/notice-1.png' });

    const saveBtn = await screen.findByRole('button', { name: '저장' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          cover_image: 'https://api.example.com/media/images/notice-1.png',
          images: ['https://api.example.com/media/images/notice-1.png'],
        }),
      ),
    );
  });

  it('HeroItemForm은 배너 이미지 업로드 진행 중 저장을 막고 완료 후 image_override를 포함해 제출한다', async () => {
    const deferred = createDeferred<{ url: string }>();
    uploadImageMock.mockReturnValueOnce(deferred.promise);
    const onSubmit = vi.fn();

    render(
      <HeroItemForm
        initialData={{
          id: 1,
          target_type: 'event',
          target_id: 10,
          enabled: true,
          pinned: false,
          title_override: null,
          description_override: null,
          image_override: null,
          created_at: '2026-05-01T00:00:00Z',
          updated_at: '2026-05-01T00:00:00Z',
        }}
        onSubmit={onSubmit}
        submitLabel="배너 저장"
      />,
    );

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    const file = new File(['img-bytes'], 'hero.webp', { type: 'image/webp' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    const uploadingBtn = await screen.findByRole('button', { name: '이미지 업로드 중…' });
    expect(uploadingBtn).toBeDisabled();

    deferred.resolve({ url: 'https://api.example.com/media/images/hero-1.webp' });

    const saveBtn = await screen.findByRole('button', { name: '배너 저장' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          image_override: 'https://api.example.com/media/images/hero-1.webp',
        }),
      ),
    );
  });

  it('업로드 진행 중 폼을 떠나 언마운트된 뒤 늦게 완료된 파일은 서버에서 정리한다', async () => {
    const deferred = createDeferred<{ url: string }>();
    uploadImageMock.mockReturnValueOnce(deferred.promise);

    const { unmount } = render(<PostForm onSubmit={vi.fn()} submitLabel="저장" />);
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    const file = new File(['img-bytes'], 'late.png', { type: 'image/png' });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [file] } });

    await screen.findByRole('button', { name: '이미지 업로드 중…' });
    unmount();

    deferred.resolve({ url: 'https://api.example.com/media/images/late-orphan.png' });
    await waitFor(() => expect(deleteUploadMock).toHaveBeenCalledWith('late-orphan.png'));
  });

  it('다중 이미지 업로드 중 기존 이미지를 삭제해도 완료 시 삭제된 이미지가 복원되지 않는다', async () => {
    const deferredB = createDeferred<{ url: string }>();
    uploadImageMock
      .mockResolvedValueOnce({ url: 'https://api.example.com/media/images/img-a.png' })
      .mockReturnValueOnce(deferredB.promise);
    const onSubmit = vi.fn();

    render(<PostForm onSubmit={onSubmit} submitLabel="저장" />);
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '경합 테스트' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '본문' } });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] },
    });
    expect(await screen.findByRole('button', { name: '이미지 삭제' })).toBeInTheDocument();

    // B 업로드 시작(지연) 후 A 삭제
    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [new File(['b'], 'b.png', { type: 'image/png' })] },
    });
    await screen.findByRole('button', { name: '이미지 업로드 중…' });
    fireEvent.click(screen.getByRole('button', { name: '이미지 삭제' }));
    await waitFor(() => expect(deleteUploadMock).toHaveBeenCalledWith('img-a.png'));

    // B 완료 후 저장 시 A가 되살아나지 않고 B만 제출돼야 한다.
    deferredB.resolve({ url: 'https://api.example.com/media/images/img-b.png' });
    const saveBtn = await screen.findByRole('button', { name: '저장' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          cover_image: 'https://api.example.com/media/images/img-b.png',
          images: ['https://api.example.com/media/images/img-b.png'],
        }),
      ),
    );
  });

  it('지연된 A 삭제보다 B 업로드가 먼저 끝나도 삭제 완료까지 저장을 잠그고 B만 제출한다', async () => {
    const deferredB = createDeferred<{ url: string }>();
    const deferredDeleteA = createDeferred<void>();
    uploadImageMock
      .mockResolvedValueOnce({ url: 'https://api.example.com/media/images/img-a.png' })
      .mockReturnValueOnce(deferredB.promise);
    deleteUploadMock.mockReturnValueOnce(deferredDeleteA.promise);
    const onSubmit = vi.fn();

    render(<PostForm onSubmit={onSubmit} submitLabel="저장" />);
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '역순 경합' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '본문' } });

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] },
    });
    const removeBtn = await screen.findByRole('button', { name: '이미지 삭제' });

    // B 업로드 시작 + A 삭제 시작(삭제 응답 지연)
    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [new File(['b'], 'b.png', { type: 'image/png' })] },
    });
    await screen.findByRole('button', { name: '이미지 업로드 중…' });
    fireEvent.click(removeBtn);

    // B가 먼저 완료돼 썸네일이 반영돼도 A 삭제가 끝나기 전까지 저장 잠금 유지
    deferredB.resolve({ url: 'https://api.example.com/media/images/img-b.png' });
    expect(await screen.findByRole('img', { name: '추가 이미지' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이미지 업로드 중…' })).toBeDisabled();

    // A 삭제 완료 후 저장 가능, 최종 결과는 cover_image=B, images=[B]
    deferredDeleteA.resolve(undefined);
    const saveBtn = await screen.findByRole('button', { name: '저장' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          cover_image: 'https://api.example.com/media/images/img-b.png',
          images: ['https://api.example.com/media/images/img-b.png'],
        }),
      ),
    );
  });
});
