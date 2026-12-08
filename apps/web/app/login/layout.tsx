import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: '동문 로그인' };

export default function LoginLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
