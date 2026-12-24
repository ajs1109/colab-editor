import { MarkdownView } from '@/components/repo/MarkdownView';

export default function ReadmePreview({ source }: { source: string }) {
  return <MarkdownView source={source} />;
}
