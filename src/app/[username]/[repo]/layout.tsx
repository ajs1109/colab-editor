import type { Metadata } from 'next';
import { repoMetadata } from './metadata';

type Props = { params: Promise<{ username: string; repo: string }>; children: React.ReactNode };

export const generateMetadata = ({ params }: Props): Promise<Metadata> => repoMetadata(params);

/** Only here for the metadata; the pages use repoLayout.tsx for what is visible. */
export default function RepoMetadataLayout({ children }: Props) {
  return children;
}
