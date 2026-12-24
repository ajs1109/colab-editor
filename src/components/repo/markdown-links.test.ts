import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from './MarkdownView';
import { resolveLink, slugify } from './markdown-links';

// Vitest compiles JSX to React.createElement here; Next doesn't need the import.
vi.stubGlobal('React', React);

const file = (path: string) => ({ kind: 'file', path });

describe('resolveLink', () => {
  it('resolves paths against the folder of the file', () => {
    expect(resolveLink('docs/a.md')).toEqual(file('docs/a.md'));
    expect(resolveLink('./a.md', 'docs')).toEqual(file('docs/a.md'));
    expect(resolveLink('../src/x.ts', 'docs')).toEqual(file('src/x.ts'));
    expect(resolveLink('/src/x.ts', 'docs')).toEqual(file('src/x.ts'));
    expect(resolveLink('docs/')).toEqual(file('docs'));
    expect(resolveLink('./')).toEqual(file(''));
  });

  it('decodes paths and drops query and anchor', () => {
    expect(resolveLink('my%20file.md?raw=1#top')).toEqual(file('my file.md'));
    expect(resolveLink('100%.md')).toEqual(file('100%.md'));
  });

  it('does not leave the repository', () => {
    expect(resolveLink('../secret')).toBeNull();
    expect(resolveLink('%2e%2e/secret')).toBeNull();
    expect(resolveLink('a/../../secret')).toBeNull();
  });

  it('passes on web and mail addresses only', () => {
    for (const href of ['https://a.b/c', 'HTTP://a.b', '//a.b/c', 'mailto:a@b.c']) {
      expect(resolveLink(href)).toEqual({ kind: 'external', href });
    }
    for (const href of ['javascript:alert(1)', 'JaVaScript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///x', 'https:x', '///x', '']) {
      expect(resolveLink(href)).toBeNull();
    }
    // Browsers would drop the tab. As a path it is harmless.
    expect(resolveLink('java\tscript:alert(1)')).toEqual(file('java\tscript:alert(1)'));
  });

  it('points anchors at the prefixed ids', () => {
    expect(resolveLink('#set-up')).toEqual({ kind: 'anchor', id: 'user-content-set-up' });
    expect(resolveLink('#user-content-fn-1')).toEqual({ kind: 'anchor', id: 'user-content-fn-1' });
    expect(resolveLink('#')).toBeNull();
  });
});

it('makes slugs like GitHub', () => {
  expect(slugify("What's new, in v1.0?")).toBe('whats-new-in-v10');
  expect(slugify('Über uns & mehr')).toBe('über-uns--mehr');
});

describe('MarkdownView', () => {
  const render = (source: string, fileHref: ((path: string) => string) | undefined = (path) => `/r?path=${path}`) =>
    renderToStaticMarkup(React.createElement(MarkdownView, { source, fileHref, folder: 'docs' }));

  it('links to files, sections and other sites', () => {
    const html = render('# Set up\n# Set up\n[f](a.md) [s](#set-up) [w](https://a.b)');
    expect(html).toContain('href="/r?path=docs/a.md"');
    expect(html).toContain('id="user-content-set-up"');
    expect(html).toContain('id="user-content-set-up-1"');
    expect(html).toContain('href="#user-content-set-up"');
    expect(html).toMatch(/<a href="https:\/\/a\.b" target="_blank" rel="noopener noreferrer nofollow">/);
  });

  it('never renders HTML or unsafe links', () => {
    const html = render('<script>x</script> <img src=x onerror=y>\n\n[a](javascript:alert(1)) <javascript:alert(1)>');
    expect(html).not.toMatch(/<script|<img|href/);
    expect(html).toContain('&lt;script&gt;');
  });

  it('shows web images, and the description of others', () => {
    const html = render('![shot](https://a.b/c.png) ![logo](logo.png) ![d](data:image/png;base64,AA)');
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain('logo');
  });

  it('shows links to files as text where there is no repository', () => {
    const html = renderToStaticMarkup(React.createElement(MarkdownView, { source: '[f](a.md)' }));
    expect(html).not.toContain('<a');
    expect(html).toContain('f');
  });

  it('shows texts that are nested too deeply as they are', () => {
    for (const source of ['>'.repeat(30_000), '- '.repeat(5_000), Array.from({ length: 150 }, (_, i) => ' '.repeat(2 * i) + '- a').join('\n')]) {
      expect(renderToStaticMarkup(React.createElement(MarkdownView, { source }))).toContain('<pre');
    }
    expect(renderToStaticMarkup(React.createElement(MarkdownView, { source: '> > - a' }))).toContain('<blockquote>');
  });
});
