import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: '동문 가입 신청' };

export default function SignupLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
