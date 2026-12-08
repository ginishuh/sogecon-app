import type { Route } from 'next';

const SAFE_ORIGIN = 'https://sogecon.invalid';

function isSingleLeadingSlashPath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\');
}

function parseSameOriginPath(value: string): string | null {
  try {
    const parsed = new URL(value, SAFE_ORIGIN);
    if (parsed.origin !== SAFE_ORIGIN || !isSingleLeadingSlashPath(parsed.pathname)) {
      return null;
    }
    const candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return isSingleLeadingSlashPath(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * 내부 이동용 `next` 경로를 안전하게 정규화한다.
 * 프로토콜 상대 URL(`//evil.com`), 백슬래시(`/\evil.com`), 정규화 후 이중 슬래시(`/\/evil.com`),
 * 외부 origin, 제어문자는 차단한다.
 */
export function resolveSafeNextPath(
  next: string | null | undefined,
  fallback = '/',
): string {
  if (!next) return fallback;
  const trimmed = next.trim();
  if (!isSingleLeadingSlashPath(trimmed) || /[\r\n\0\\]/.test(trimmed)) {
    return fallback;
  }
  const firstPass = parseSameOriginPath(trimmed);
  if (!firstPass) return fallback;
  return parseSameOriginPath(firstPass) ?? fallback;
}

export function buildPathWithSearch(pathname: string, search?: string): string {
  if (!search) return pathname;
  const normalized = search.startsWith('?') ? search : `?${search}`;
  return `${pathname}${normalized}`;
}

export function buildLoginHref(nextPath?: string | null): Route {
  const safe = resolveSafeNextPath(nextPath, '');
  if (!safe || safe === '/' || safe.startsWith('/login')) {
    return '/login' as Route;
  }
  return `/login?next=${encodeURIComponent(safe)}` as Route;
}

export function buildDirectoryConsentHref(nextPath?: string | null): Route {
  const safe = resolveSafeNextPath(nextPath, '');
  if (!safe || safe === '/' || safe.startsWith('/directory-consent')) {
    return '/directory-consent' as Route;
  }
  return `/directory-consent?next=${encodeURIComponent(safe)}` as Route;
}
