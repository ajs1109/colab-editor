import { authNextPath } from '@/app/auth/flow';
import { CreateAccountForm } from './CreateAccountForm';

export default async function CreateAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;

  return (
    <div className="flex items-center justify-center h-minus-135 ">
      <CreateAccountForm next={authNextPath(next)} />
    </div>
  );
}
