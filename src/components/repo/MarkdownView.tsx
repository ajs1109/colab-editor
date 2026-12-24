// Renders Markdown written by users: GitHub flavour, no raw HTML, checked links.
// Works on the server and in the browser.
import { ImageOff } from 'lucide-react';
import Link from 'next/link';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ReactElement } from 'react';
import { cn } from '@/lib/utils';
import { headingIds, isWebImage, resolveLink } from './markdown-links';

const styles = `
  space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]
  [&_h1]:border-b [&_h1]:pb-1 [&_h1]:text-2xl [&_h1]:font-semibold
  [&_h2]:border-b [&_h2]:pb-1 [&_h2]:text-xl [&_h2]:font-semibold
  [&_h3]:text-lg [&_h3]:font-semibold
  [&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold
  [&_:is(h1,h2,h3,h4,h5,h6)]:scroll-mt-20 [&_:is(h1,h2,h3):not(:first-child)]:pt-3
  [&_a]:text-blue-600 [&_a]:underline [&_a]:underline-offset-2 dark:[&_a]:text-blue-400
  [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1
  [&_.contains-task-list]:list-none [&_.contains-task-list]:pl-1
  [&_blockquote]:border-l-4 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground
  [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs
  [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3
  [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:[overflow-wrap:normal]
  [&_table]:block [&_table]:overflow-x-auto [&_table]:[overflow-wrap:normal]
  [&_th]:border [&_th]:px-3 [&_th]:py-1.5 [&_th]:font-semibold
  [&_td]:border [&_td]:px-3 [&_td]:py-1.5
  [&_img]:inline [&_img]:max-w-full
  [&_.sr-only]:sr-only
`;

interface MarkdownViewProps {
  source: string;
  /** Where links to files of the repository lead. Without it they are shown as text. */
  fileHref?: (path: string) => string;
  /** Folder of the file, which relative links start from. */
  folder?: string;
  className?: string;
  /** Runs the conversion, and may give up on it. Some texts take minutes; see withTimeLimit. */
  run?: <T>(work: () => T) => T;
}

/** Real documents stay far below. Deeper ones exhaust the stack, here or in the browser. */
const MAX_DEPTH = 100;

interface TreeNode {
  children?: TreeNode[];
}

/** Doesn't call itself, or it would fail for the same reason. */
function limitDepth() {
  return (tree: TreeNode) => {
    let level = [tree];
    for (let depth = 0; level.length; depth++) {
      if (depth > MAX_DEPTH) throw new RangeError('Nested too deeply');
      level = level.flatMap(({ children }) => children ?? []);
    }
  };
}

/** Markers of quotes and lists at the start of a line, each a level deeper. Costly to parse. */
const DEEP_LINE = new RegExp(`^(?:[ \\t]*(?:>|[-+*]|\\d{1,9}[.)])){${MAX_DEPTH}}`, 'm');

/** Formatted, or as plain text if that would take too much. */
function render(
  options: Parameters<typeof Markdown>[0] & { children: string },
  run: NonNullable<MarkdownViewProps['run']>
): ReactElement {
  try {
    if (!DEEP_LINE.test(options.children)) return run(() => Markdown(options));
  } catch {
    // nested too deeply, or out of time
  }
  return <pre className="!whitespace-pre-wrap">{options.children}</pre>;
}

export function MarkdownView({ source, fileHref, folder, className, run = (work) => work() }: MarkdownViewProps) {
  return (
    <div className={cn(styles, className)}>
      {render({
        children: source,
        remarkPlugins: [remarkGfm, limitDepth],
        rehypePlugins: [headingIds],
        // The components below check addresses instead.
        urlTransform: (url) => url,
        components: {
          a: ({ node: _node, href, children, ...props }) => {
            const target = resolveLink(href ?? '', folder);
            if (target?.kind === 'external') {
              return (
                <a {...props} href={target.href} target="_blank" rel="noopener noreferrer nofollow">
                  {children}
                </a>
              );
            }
            if (target?.kind === 'anchor') return <a {...props} href={`#${target.id}`}>{children}</a>;
            if (target && fileHref) return <Link href={fileHref(target.path)}>{children}</Link>;
            return <span>{children}</span>;
          },
          img: ({ src, alt, title }) =>
            isWebImage(src) ? (
              // eslint-disable-next-line @next/next/no-img-element -- any host, unknown size
              <img src={src} alt={alt ?? ''} title={title} loading="lazy" referrerPolicy="no-referrer" />
            ) : (
              <span
                className="inline-flex items-center gap-1 rounded border border-dashed px-1.5 text-muted-foreground"
                title="Images stored in the repository can't be shown yet"
              >
                <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {alt || 'Image'}
              </span>
            ),
        },
      }, run)}
    </div>
  );
}
