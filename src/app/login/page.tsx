import type { Metadata } from 'next';
import { authNextPath } from '@/app/auth/flow';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: 'Sign in', alternates: { canonical: '/login' } };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;

  return (
    <div className="flex items-center justify-center h-minus-135 ">
      <LoginForm next={authNextPath(next)} />
    </div>
  );
}
