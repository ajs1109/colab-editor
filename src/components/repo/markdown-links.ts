// What the links, images and heading anchors of a Markdown file in a repository point at.
//
// The text comes from users, so nothing is passed on unchecked: a link is either a web or
// mail address, an anchor on the page, or a path inside the repository that we encode.

export type LinkTarget =
  | { kind: 'external'; href: string }
  | { kind: 'anchor'; id: string }
  | { kind: 'file'; path: string };

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Resolves a link in a file inside `folder` ('' for the root). A leading slash means the
 * root of the repository. Null if it is unsafe or leads out of the repository.
 */
export function resolveLink(url: string, folder = ''): LinkTarget | null {
  if (url.startsWith('#')) return url.length > 1 ? { kind: 'anchor', id: anchorId(decode(url.slice(1))) } : null;
  if (/^(https?:)?\/\/[^/\\]/i.test(url) || /^mailto:/i.test(url)) return { kind: 'external', href: url };
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return null;

  const path = decode(url.replace(/[?#].*$/, ''));
  const parts = path.startsWith('/') ? [] : folder.split('/').filter(Boolean);
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') {
      parts.push(part);
    }
  }
  return path ? { kind: 'file', path: parts.join('/') } : null;
}

/** Only images on the web can be shown; files of the repository aren't served yet. */
export const isWebImage = (src: unknown): src is string =>
  typeof src === 'string' && /^(https?:)?\/\/[^/\\]/i.test(src);

const PREFIX = 'user-content-';
// Prefixed so a heading can't take the place of an id or global the app uses.
const anchorId = (slug: string) => (slug.startsWith(PREFIX) ? slug : PREFIX + slug);

/** GitHub's rule for heading anchors, more or less: lower case, dashes, no punctuation. */
export const slugify = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join('');

/** Rehype plugin that gives headings an id, so that links to sections work. */
export function headingIds() {
  return (tree: HastNode) => {
    const used = new Map<string, number>();
    const visit = (node: HastNode) => {
      if (/^h[1-6]$/.test(node.tagName ?? '') && !node.properties?.id) {
        const slug = slugify(textOf(node));
        const count = used.get(slug) ?? 0;
        used.set(slug, count + 1);
        node.properties = { ...node.properties, id: anchorId(count ? `${slug}-${count}` : slug) };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
