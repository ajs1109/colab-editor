'use client';

// Syntax highlighting with shiki, loaded on demand and one language at a time. Colours for
// both themes are in every token, so switching theme needs no new pass.
import { useEffect, useState } from 'react';

export interface Token {
  text: string;
  light?: string;
  dark?: string;
}

// Highlighting blocks the page while it runs, so longer files stay plain.
const MAX_CHARS = 150_000;
const MAX_LINES = 4_000;
const MAX_LINE_LENGTH = 1_000;

// Names and extensions that shiki doesn't know under that name.
const LANGUAGES: Record<string, string> = {
  dockerfile: 'docker', makefile: 'make', h: 'c', hpp: 'cpp', cc: 'cpp', cxx: 'cpp',
  htm: 'html', svg: 'xml', ex: 'elixir', exs: 'elixir', gitignore: 'ini', env: 'dotenv', pyi: 'python',
  zsh: 'shellscript', tf: 'terraform', webmanifest: 'json',
};

export async function highlightLines(code: string, path: string): Promise<Token[][] | null> {
  if (!code || code.length > MAX_CHARS || code.split('\n').length > MAX_LINES) return null;
  const extension = path.split('/').pop()!.split('.').pop()!.toLowerCase();
  const name = LANGUAGES[extension] ?? extension;

  const { bundledLanguages, codeToTokens } = await import('shiki');
  if (!Object.hasOwn(bundledLanguages, name)) return null;
  const { tokens } = await codeToTokens(code, {
    lang: name as keyof typeof bundledLanguages,
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: false,
    tokenizeMaxLineLength: MAX_LINE_LENGTH,
  });
  return tokens.map((line) =>
    line.map(({ content, htmlStyle }) => ({
      text: content,
      light: htmlStyle?.['--shiki-light'],
      dark: htmlStyle?.['--shiki-dark'],
    }))
  );
}

/** Highlighted lines of `code`; null until they are ready, or if it stays plain text. */
export function useHighlighted(code: string | null, path: string): Token[][] | null {
  const [result, setResult] = useState<{ code: string; path: string; lines: Token[][] | null } | null>(null);

  useEffect(() => {
    if (!code) return;
    let current = true;
    highlightLines(code, path)
      .catch(() => null) // plain text will do
      .then((lines) => current && setResult({ code, path, lines }));
    return () => {
      current = false;
    };
  }, [code, path]);

  return result && result.code === code && result.path === path ? result.lines : null;
}
