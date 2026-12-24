import { RepoBrowser } from './RepoBrowser';

export default async function RepositoryPage({ params }: { params: Promise<{ username: string; repo: string }> }) {
  return <RepoBrowser {...await params} />;
}
