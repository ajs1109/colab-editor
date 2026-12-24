import type { Metadata } from 'next';
import { RepoBrowser } from '../../../RepoBrowser';

export async function generateMetadata({ params }: { params: Promise<{ commit: string }> }): Promise<Metadata> {
  // Search engines get the latest version.
  return { title: `Files at ${(await params).commit.slice(0, 7)}`, robots: { index: false } };
}

/** The repository as it was at a commit. Content reads the file or folder from the URL. */
export default async function TreePage({
  params,
}: {
  params: Promise<{ username: string; repo: string; commit: string; path?: string[] }>;
}) {
  const { username, repo, commit } = await params;
  return <RepoBrowser username={username} repo={repo} commitId={commit.toLowerCase()} />;
}
