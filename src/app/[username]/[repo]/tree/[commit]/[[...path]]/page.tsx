import { RepoBrowser } from '../../../RepoBrowser';

/** The repository as it was at a commit. Content reads the file or folder from the URL. */
export default async function TreePage({
  params,
}: {
  params: Promise<{ username: string; repo: string; commit: string; path?: string[] }>;
}) {
  const { username, repo, commit } = await params;
  return <RepoBrowser username={username} repo={repo} commitId={commit.toLowerCase()} />;
}
