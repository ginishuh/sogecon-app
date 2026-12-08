import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import puppeteer, { Browser, HTTPRequest, Page } from 'puppeteer';

import { WEB_BASE_URL, isApiUrl } from './utils/env';
import { setLocalAdminBoardExtraImage, setLocalMockSession, setupDirectoryMocks } from './utils/mockApi';
import { configureMockServer } from './utils/mockServer';

let browser: Browser | null = null;
let page: Page | null = null;

const heroPreviewLink =
  'section[aria-label="홈 배너"] a[aria-label="E2E 관리자 초안 자세히 보기"]';

async function waitForBodyText(currentPage: Page, expected: string): Promise<void> {
  await currentPage.waitForFunction(
    (text) => document.body.textContent?.includes(text),
    { timeout: 30_000 },
    expected,
  );
}

async function clickButtonByText(currentPage: Page, text: string): Promise<void> {
  await currentPage.$$eval('button', (buttons, expectedText) => {
    const button = buttons.find((candidate) => candidate.textContent?.trim() === expectedText);
    if (!(button instanceof HTMLElement)) throw new Error(`버튼을 찾지 못했습니다: ${expectedText}`);
    button.click();
  }, text);
}

type ImageActionMetric = {
  label: string | null;
  width: number;
  height: number;
  clipped: boolean;
};

async function measureImageActions(currentPage: Page): Promise<ImageActionMetric[]> {
  return currentPage.evaluate(() => {
    const isClipped = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      let parent = el.parentElement;
      while (parent) {
        const style = getComputedStyle(parent);
        const clips =
          ['hidden', 'clip'].includes(style.overflowX)
          || ['hidden', 'clip'].includes(style.overflowY);
        if (clips) {
          const prect = parent.getBoundingClientRect();
          if (
            rect.left < prect.left - 0.5
            || rect.right > prect.right + 0.5
            || rect.top < prect.top - 0.5
            || rect.bottom > prect.bottom + 0.5
          ) {
            return true;
          }
        }
        parent = parent.parentElement;
      }
      return false;
    };

    const setMain = document.querySelector<HTMLElement>('button[aria-label="메인 이미지로 지정"]');
    const removes = Array.from(
      document.querySelectorAll<HTMLElement>('button[aria-label="이미지 삭제"]'),
    );
    return [setMain, ...removes]
      .filter((el): el is HTMLElement => el != null)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          label: el.getAttribute('aria-label'),
          width: rect.width,
          height: rect.height,
          clipped: isClipped(el),
        };
      });
  });
}

describe('Admin post preview (CDP E2E)', () => {
  beforeAll(async () => {
    browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
      // E2E 안정화를 위해 readonly 속성 오버라이드(의도적): SW 등록 후 controllerchange 리로드 방지
      Object.defineProperty(navigator, 'serviceWorker', { value: undefined });
    });
  });

  afterAll(async () => {
    await configureMockServer('member');
    setLocalMockSession('member');
    try {
      if (page) await page.close();
    } finally {
      if (browser) await browser.close();
    }
  });

  it('admin_hero가 홈의 미발행 hero를 읽기 전용 preview까지 연다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin_hero');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin_hero');
      await setupDirectoryMocks(page);
    }

    await page.goto(`${WEB_BASE_URL}/`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('section[aria-label="홈 배너"]');
    await page.waitForFunction(() => document.body.innerText.includes('관리자 미리보기'));

    const href = await page.$eval(heroPreviewLink, (anchor) => anchor.getAttribute('href'));
    expect(href).toBe('/admin/posts/42/preview');

    await page.$eval(heroPreviewLink, (anchor) => {
      anchor.scrollIntoView({ block: 'center', inline: 'center' });
    });
    await page.waitForFunction((selector) => {
      const anchor = document.querySelector<HTMLElement>(selector);
      if (!anchor) return false;
      const rect = anchor.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    }, {}, heroPreviewLink);
    await page.click(heroPreviewLink);
    await page.waitForFunction(() => window.location.pathname === '/admin/posts/42/preview');
    await page.waitForFunction(() => document.body.innerText.includes('E2E 관리자 preview 본문'));
    expect(await page.$('a[href="/admin/posts/42/edit"]')).toBeNull();
  });

  it('관리자 목록에서 draft 수정 화면까지 실제 클릭으로 진입해 본문을 읽는다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
    }

    await page.goto(`${WEB_BASE_URL}/admin/posts`, { waitUntil: 'networkidle0' });
    const editLink = 'a[href="/admin/posts/42/edit"]';
    await page.waitForSelector(editLink);
    await page.click(editLink);
    await page.waitForFunction(() => window.location.pathname === '/admin/posts/42/edit');
    await page.waitForSelector('input[placeholder="글 제목을 입력하세요"]');

    expect(
      await page.$eval(
        'input[placeholder="글 제목을 입력하세요"]',
        (input) => (input as HTMLInputElement).value,
      ),
    ).toBe('E2E 관리자 초안');
    expect(
      await page.$eval(
        'textarea[placeholder="내용을 입력하세요"]',
        (textarea) => (textarea as HTMLTextAreaElement).value,
      ),
    ).toBe('E2E 관리자 preview 본문');
  });

  it('관리자 목록의 발행 글도 조회수 비집계 preview로 실제 이동한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
    }

    await page.goto(`${WEB_BASE_URL}/admin/posts`, { waitUntil: 'networkidle0' });
    const previewLink = 'a[href="/admin/posts/43/preview"]';
    await page.waitForSelector(previewLink);
    await page.click(previewLink);
    await page.waitForFunction(() => window.location.pathname === '/admin/posts/43/preview');
    await page.waitForFunction(() =>
      document.body.innerText.includes('E2E 관리자 공개 preview 본문'),
    );
  });

  it('관리자 목록에서 published_at 없는 board 글을 공개로 표시하고 필터링한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
    }

    await page.goto(`${WEB_BASE_URL}/admin/posts`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.innerText.includes('E2E board 공개 글'));
    const boardRowText = await page.$eval(
      'tbody tr:nth-child(3)',
      (row) => row.textContent ?? '',
    );
    expect(boardRowText).toContain('자유게시판');
    expect(boardRowText).toContain('공개');
    expect(boardRowText).not.toContain('비공개');

    await page.select('#admin-posts-status', 'draft');
    await page.waitForFunction(() => !document.body.innerText.includes('E2E board 공개 글'));

    await page.select('#admin-posts-status', 'published');
    await page.waitForFunction(() => document.body.innerText.includes('E2E board 공개 글'));
    const publishedBoardRowText = await page.$eval(
      'tbody tr:nth-child(2)',
      (row) => row.textContent ?? '',
    );
    expect(publishedBoardRowText).toContain('자유게시판');
    expect(publishedBoardRowText).toContain('공개');
  });

  it('관리자 board 편집은 공개 상태 UI와 공개 필드를 숨기고 null readback을 보존한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
    }

    let patchBody: Record<string, unknown> | null = null;
    const recordRequest = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (isApiUrl(url) && request.method() === 'PATCH' && url.pathname === '/posts/44') {
        patchBody = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      }
    };
    page.on('request', recordRequest);

    await page.goto(`${WEB_BASE_URL}/admin/posts`, { waitUntil: 'networkidle0' });
    await page.click('a[href="/admin/posts/44/edit"]');
    await page.waitForFunction(() => window.location.pathname === '/admin/posts/44/edit');
    await page.waitForSelector('input[placeholder="글 제목을 입력하세요"]');

    expect(await page.$('input[name="published"]')).toBeNull();
    expect(
      await page.$eval('select', (select) => select.closest('[hidden]') !== null),
    ).toBe(true);

    await clickButtonByText(page, '수정');
    await page.waitForFunction(() => window.location.pathname === '/admin/posts');
    await waitForBodyText(page, 'E2E board 공개 글');
    expect(patchBody).not.toBeNull();
    expect(patchBody).not.toHaveProperty('category');
    expect(patchBody).not.toHaveProperty('published_at');
    expect(patchBody).not.toHaveProperty('unpublish');

    const previewResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return isApiUrl(url)
        && url.pathname === '/admin/posts/44/preview'
        && response.request().method() === 'GET';
    });
    await page.goto(`${WEB_BASE_URL}/admin/posts/44/preview`, { waitUntil: 'networkidle0' });
    const preview = await (await previewResponse).json() as { published_at: string | null };
    expect(preview.published_at).toBeNull();
  });

  it('좁은 모바일 viewport에서 이미지 액션이 잘리지 않고 44px·Tab 순서를 유지한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin', { adminBoardExtraImage: true });
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
      setLocalAdminBoardExtraImage(true);
    }

    try {
      await page.goto(`${WEB_BASE_URL}/admin/posts/44/edit`, { waitUntil: 'networkidle0' });
      await page.waitForSelector('button[aria-label="메인 이미지로 지정"]');
      await page.$eval('button[aria-label="메인 이미지로 지정"]', (el) => {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      });

      for (const width of [320, 390]) {
        await page.setViewport({ width, height: 844, deviceScaleFactor: 2 });
        await page.waitForSelector('button[aria-label="메인 이미지로 지정"]');
        await page.$eval('button[aria-label="메인 이미지로 지정"]', (el) => {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
        const metrics = await measureImageActions(page);
        expect(metrics.length).toBeGreaterThanOrEqual(3);
        for (const metric of metrics) {
          expect(metric.width, `${metric.label} @${width}`).toBeGreaterThanOrEqual(44);
          expect(metric.height, `${metric.label} @${width}`).toBeGreaterThanOrEqual(44);
          expect(metric.clipped, `${metric.label} @${width}`).toBe(false);
        }
      }

      await page.focus('button[aria-label="메인 이미지로 지정"]');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
        .toBe('메인 이미지로 지정');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
        .toBe('이미지 삭제');
    } finally {
      await page.setViewport({ width: 800, height: 600 });
    }
  });

  it('관리자 board 편집에서 마지막 이미지를 삭제하면 null/빈 배열을 저장한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');
    await configureMockServer('admin');
    if (!process.env.E2E_MOCK_API_CONTROL_URL) {
      setLocalMockSession('admin');
      await setupDirectoryMocks(page);
    }

    let patchBody: Record<string, unknown> | null = null;
    const recordRequest = (request: HTTPRequest) => {
      const url = new URL(request.url());
      if (isApiUrl(url) && request.method() === 'PATCH' && url.pathname === '/posts/44') {
        patchBody = JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
      }
    };
    page.on('request', recordRequest);

    try {
      await page.goto(`${WEB_BASE_URL}/admin/posts`, { waitUntil: 'networkidle0' });
      await page.click('a[href="/admin/posts/44/edit"]');
      await page.waitForFunction(() => window.location.pathname === '/admin/posts/44/edit');
      await page.waitForSelector('button[aria-label="이미지 삭제"]');

      await page.hover('[role="img"][aria-label="메인 이미지"]');
      await page.click('button[aria-label="이미지 삭제"]');
      expect(await page.$('button[aria-label="이미지 삭제"]')).toBeNull();

      await clickButtonByText(page, '수정');
      await page.waitForFunction(() => window.location.pathname === '/admin/posts');
      await waitForBodyText(page, 'E2E board 공개 글');

      expect(patchBody).toEqual(expect.objectContaining({
        cover_image: null,
        images: [],
      }));
      expect(patchBody).not.toHaveProperty('category');
      expect(patchBody).not.toHaveProperty('published_at');
      expect(patchBody).not.toHaveProperty('unpublish');

      const previewResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return isApiUrl(url)
          && url.pathname === '/admin/posts/44/preview'
          && response.request().method() === 'GET';
      });
      await page.goto(`${WEB_BASE_URL}/admin/posts/44/preview`, { waitUntil: 'networkidle0' });
      const preview = await (await previewResponse).json() as {
        cover_image: string | null;
        images: string[];
      };
      expect(preview.cover_image).toBeNull();
      expect(preview.images).toEqual([]);
    } finally {
      page.off('request', recordRequest);
    }
  });

  it('익명 사용자는 같은 draft의 공개 상세에서 404를 받는다', async () => {
    if (!browser) throw new Error('Puppeteer browser not initialized');
    await configureMockServer('anonymous');
    setLocalMockSession('anonymous');
    const anonymousPage = await browser.newPage();
    try {
      const response = await anonymousPage.goto(`${WEB_BASE_URL}/posts/42`, {
        waitUntil: 'networkidle0',
      });
      expect(response?.status()).toBe(404);
      await anonymousPage.waitForFunction(() =>
        document.body.innerText.includes('소식을 찾지 못했습니다.'),
      );
    } finally {
      await anonymousPage.close();
    }
  });
});
