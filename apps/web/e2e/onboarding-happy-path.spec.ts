import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import puppeteer, { Browser, Page, HTTPRequest } from 'puppeteer';
import { WEB_BASE_URL, isApiUrl } from './utils/env';
import { configureMockServer } from './utils/mockServer';

let browser: Browser | null = null;
let page: Page | null = null;

const ACTIVATE_TOKEN = 'mock-activation-token';
type SignupStatus = 'pending' | 'approved';
type MockState = { signupStatus: SignupStatus };

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': WEB_BASE_URL,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  } as Record<string, string>;
}

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    headers: corsHeaders(),
    body: JSON.stringify(body),
  };
}

async function fillFieldByLabel(page: Page, labelText: string, value: string) {
  const labels = await page.$$('label');
  for (const label of labels) {
    const text = await label.evaluate((node) => node.textContent ?? '');
    if (!text.includes(labelText)) continue;

    const controlHandle = await label.evaluateHandle((node) => {
      const htmlLabel = node as HTMLLabelElement;
      return htmlLabel.control ?? htmlLabel.querySelector('input, textarea');
    });
    const input = controlHandle.asElement();
    if (!input) throw new Error(`input/textarea not found: ${labelText}`);
    await input.click({ clickCount: 3 });
    await input.type(value);
    return;
  }
  throw new Error(`label not found: ${labelText}`);
}

async function waitForBodyText(page: Page, expected: string) {
  try {
    await page.waitForFunction(
      (text) => document.body.textContent?.includes(text),
      { timeout: 10_000 },
      expected
    );
  } catch (error) {
    const visibleText = await page.$eval('body', (body) => body.innerText.slice(0, 2_000));
    throw new Error(`화면에서 '${expected}' 문구를 찾지 못했습니다. 현재 화면:\n${visibleText}`, {
      cause: error,
    });
  }
}

async function setupOnboardingMocks(page: Page) {
  if (process.env.E2E_MOCK_API_CONTROL_URL) return;
  const state: MockState = { signupStatus: 'pending' };
  const routeResponders = createOnboardingRouteResponders(state);

  await page.setRequestInterception(true);

  page.on('request', async (request: HTTPRequest) => {
    try {
      const handled = await respondOnboardingApiRequest(request, routeResponders);
      if (handled) return;
      await request.continue();
    } catch (error) {
      console.error('[onboarding-mock-error]', request.method(), request.url(), error);
      await request.abort('failed');
    }
  });
}

function signupRequestPayload(status: SignupStatus) {
  return {
    id: 1,
    student_id: '20251234',
    email: 'new-member@example.com',
    name: '신규회원',
    cohort: 60,
    major: '경제학',
    phone: '010-1234-5678',
    note: '테스트 신청',
    status,
    requested_at: '2026-02-18T08:00:00Z',
    decided_at: status === 'approved' ? '2026-02-18T08:05:00Z' : null,
    activated_at: null,
    decided_by_student_id: status === 'approved' ? '__seed__admin' : null,
    reject_reason: null,
  };
}

function createOnboardingRouteResponders(state: MockState) {
  return {
    'GET /auth/session': () =>
      jsonResponse({
        kind: 'admin',
        student_id: '__seed__admin',
        email: 'admin@test.example.com',
        name: 'Admin',
        id: 1,
        roles: ['member', 'admin', 'super_admin', 'admin_signup', 'admin_roles'],
      }),
    'POST /auth/member/signup': () => {
      state.signupStatus = 'pending';
      return jsonResponse(signupRequestPayload('pending'), 201);
    },
    'GET /admin/signup-requests/': () =>
      jsonResponse({
        items: [signupRequestPayload(state.signupStatus)],
        total: 1,
      }),
    'POST /admin/signup-requests/1/approve': () => {
      state.signupStatus = 'approved';
      return jsonResponse({
        request: signupRequestPayload('approved'),
        activation_context: {
          signup_request_id: 1,
          student_id: '20251234',
          email: 'new-member@example.com',
          name: '신규회원',
          cohort: 60,
        },
        activation_token: ACTIVATE_TOKEN,
        activation_issue: {
          id: 1,
          signup_request_id: 1,
          issued_type: 'approve',
          issued_by_student_id: '__seed__admin',
          token_tail: 'ion-token',
          issued_at: '2026-02-18T08:05:00Z',
        },
        activation_email: { status: 'sent', sent_to: 'new-member@example.com', error_code: null },
      });
    },
    'GET /admin/signup-requests/1/activation-token-logs': () =>
      jsonResponse({
        items: [
          {
            id: 1,
            signup_request_id: 1,
            issued_type: 'approve',
            issued_by_student_id: '__seed__admin',
            token_tail: 'ion-token',
            issued_at: '2026-02-18T08:05:00Z',
          },
        ],
      }),
    'POST /admin/signup-requests/1/send-activation-email': () =>
      jsonResponse({ sent_to: 'new-member@example.com' }),
    'POST /auth/member/activate': () => jsonResponse({ ok: 'true' }),
  } as Record<string, () => ReturnType<typeof jsonResponse>>;
}

async function respondOnboardingApiRequest(
  request: HTTPRequest,
  routeResponders: Record<string, () => ReturnType<typeof jsonResponse>>
) {
  const url = new URL(request.url());
  if (!isApiUrl(url)) return false;

  if (request.method() === 'OPTIONS') {
    await request.respond({
      status: 204,
      headers: corsHeaders(),
      body: '',
    });
    return true;
  }

  const routeKey = `${request.method()} ${url.pathname}`;
  const responder = routeResponders[routeKey];
  if (responder) {
    await request.respond(responder());
    return true;
  }

  await request.respond(jsonResponse({ ok: true }));
  return true;
}

describe('Onboarding happy path (CDP E2E)', () => {
  beforeAll(async () => {
    browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    page.on('pageerror', (err: Error) => console.log('[pageerror]', err.message));
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'serviceWorker', { value: undefined });
    });
  });

  afterAll(async () => {
    try {
      if (page) await page.close();
    } finally {
      if (browser) await browser.close();
    }
  });

  it('signup -> admin approve -> activate 흐름이 동작한다', async () => {
    if (!page) throw new Error('Puppeteer page not initialized');

    await configureMockServer('admin');
    await setupOnboardingMocks(page);

    await page.goto(`${WEB_BASE_URL}/signup`, { waitUntil: 'networkidle0' });
    await fillFieldByLabel(page, '학번', '20251234');
    await fillFieldByLabel(page, '이름', '신규회원');
    await fillFieldByLabel(page, '이메일', 'new-member@example.com');
    await fillFieldByLabel(page, '기수', '60');
    await fillFieldByLabel(page, '전공', '경제학');
    await fillFieldByLabel(page, '연락처', '010-1234-5678');
    await page.click('details summary');
    await fillFieldByLabel(page, '사무국에 전할 내용', '테스트 신청');

    await page.click('button[type="submit"]');
    await waitForBodyText(page, '가입 신청 완료');

    await page.goto(`${WEB_BASE_URL}/admin/signup-requests`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.body.textContent?.includes('가입신청 심사'));

    const clickedApprove = await page.$$eval('button', (buttons) => {
      const target = buttons.find((button) => (button.textContent || '').includes('승인'));
      if (!target) return false;
      (target as HTMLElement).click();
      return true;
    });
    expect(clickedApprove).toBe(true);

    await page.waitForFunction(() => document.body.textContent?.includes('최근 발급 대상'));
    await page.waitForFunction(() => document.body.textContent?.includes('코드 복사'));

    await page.goto(`${WEB_BASE_URL}/activate?token=${ACTIVATE_TOKEN}`, { waitUntil: 'networkidle0' });
    await fillFieldByLabel(page, '새 비밀번호', 'new-password-1234');
    await fillFieldByLabel(page, '새 비밀번호 확인', 'new-password-1234');
    const clickedActivate = await page.$$eval('button', (buttons) => {
      const target = buttons.find((button) => (button.textContent || '').trim() === '비밀번호 만들기 완료');
      if (!target) return false;
      (target as HTMLElement).click();
      return true;
    });
    expect(clickedActivate).toBe(true);

    await page.waitForFunction(() => document.body.textContent?.includes('동문 수첩에 정보를 공개할까요?'));
    expect(page.url()).toBe(`${WEB_BASE_URL}/directory-consent`);
  });
});
