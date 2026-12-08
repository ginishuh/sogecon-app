import type { Metadata } from 'next';
import { type ReactNode } from 'react';
import { AuthGuard } from '../../components/auth-guard';

export const metadata: Metadata = {
  title: '동문 수첩',
};

export default function DirectoryLayout({ children }: { children: ReactNode }) {
  return <AuthGuard>{children}</AuthGuard>;
}
