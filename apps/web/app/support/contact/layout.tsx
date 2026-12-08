import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: '문의하기' };

export default function SupportContactLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
