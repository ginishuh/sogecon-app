"use client";

import { type ReactNode, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { Route } from 'next';

import { useAuth } from '../hooks/useAuth';
import { isDirectoryConsentExemptPath, needsDirectoryConsent } from '../lib/directory-consent';
import {
  buildDirectoryConsentHref,
  buildPathWithSearch,
  resolveSafeNextPath,
} from '../lib/safe-next';
import type { Session } from '../services/auth';

function resolveConsentRedirect(
  data: Session | undefined,
  pathname: string,
  search: string,
): Route | null {
  if (needsDirectoryConsent(data)) {
    if (isDirectoryConsentExemptPath(pathname)) return null;
    return buildDirectoryConsentHref(buildPathWithSearch(pathname, search));
  }
  const hasConsented =
    pathname === '/directory-consent'
    && data?.kind === 'member'
    && Boolean(data.directory_consent_at);
  if (!hasConsented) return null;
  const nextParam = new URLSearchParams(search).get('next');
  const dest = resolveSafeNextPath(nextParam, '/');
  return (dest === '/directory-consent' ? '/' : dest) as Route;
}

export function DirectoryConsentGate({ children }: { children: ReactNode }) {
  const { status, data } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (status !== 'authorized') return;
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const target = resolveConsentRedirect(data, pathname, search);
    if (target) {
      router.replace(target);
    }
  }, [data, pathname, router, status]);

  return <>{children}</>;
}
