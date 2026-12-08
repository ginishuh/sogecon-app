import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: '총동문회 소식' };

export default function PostsLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
