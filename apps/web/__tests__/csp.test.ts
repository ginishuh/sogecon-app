import { describe, expect, it } from 'vitest';

import { buildCspDirective } from '../lib/csp';

describe('buildCspDirective', () => {
  it('includes nonce, form-action self, and omits wildcard https: in connect-src', () => {
    const csp = buildCspDirective({ nonce: 'abc123', relaxCsp: false });
    expect(csp).toMatch(/script-src 'self' 'nonce-abc123'/);
    expect(csp).toContain("form-action 'self'");
    expect(csp).toMatch(/connect-src 'self'(?:;|$)/);
    expect(csp).not.toMatch(/connect-src[^;]*https:/);
  });

  it('dev/프리뷰 완화 시에는 HMR 허용 지시어를 포함한다', () => {
    const csp = buildCspDirective({ nonce: 'test', relaxCsp: true });
    expect(csp).toMatch(/script-src .*'unsafe-inline'.*'unsafe-eval'.*wasm-unsafe-eval/);
    expect(csp).toContain('connect-src');
    expect(csp).toContain('ws:');
  });

  it('Analytics, API Origin, Sentry DSN Origin을 필요에 따라 connect-src에 추가한다', () => {
    const csp = buildCspDirective({
      nonce: 'test',
      relaxCsp: false,
      analyticsId: 'G-123456',
      apiBase: 'https://api.example.com/v1',
      sentryDsn: 'https://publicKey@o123.ingest.us.sentry.io/456',
    });

    expect(csp).toContain('https://www.googletagmanager.com');
    expect(csp).toContain('https://www.google-analytics.com');
    expect(csp).toContain('https://api.example.com');
    expect(csp).toContain('https://o123.ingest.us.sentry.io');
    expect(csp).not.toContain('publicKey');
  });

  it('잘못된 API Origin과 비HTTP 프로토콜은 무시한다', () => {
    const csp = buildCspDirective({
      nonce: 'n',
      relaxCsp: false,
      apiBase: 'not-a-url',
      sentryDsn: 'javascript:alert(1)',
    });
    expect(csp).not.toContain('not-a-url');
    expect(csp).not.toContain('javascript:');
  });
});
