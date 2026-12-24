import type { CSSProperties } from 'react';
import type { Token } from './highlight';

/** One line of code, with colours if `tokens` is given, cut off after `maxLength` characters. */
export function CodeLine({ text, tokens, maxLength = Infinity }: { text: string; tokens?: Token[]; maxLength?: number }) {
  if (text.length > maxLength) {
    return (
      <>
        {text.slice(0, maxLength)}
        <span className="select-none text-muted-foreground">
          … {(text.length - maxLength).toLocaleString('en-US')} more characters
        </span>
      </>
    );
  }
  if (!tokens) return <>{text}</>;
  return (
    <>
      {tokens.map((token, i) => (
        <span
          key={i}
          className="text-[color:var(--light)] dark:text-[color:var(--dark)]"
          style={{ '--light': token.light, '--dark': token.dark } as CSSProperties}
        >
          {token.text}
        </span>
      ))}
    </>
  );
}
