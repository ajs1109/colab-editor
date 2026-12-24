import Image, { type StaticImageData } from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
// Made by scripts/screenshots.mjs. Imported, so that their sizes are always right.
import commitDark from '../../screenshots/commit-dark.webp';
import commitLight from '../../screenshots/commit-light.webp';
import editorDark from '../../screenshots/editor-dark.webp';
import editorLight from '../../screenshots/editor-light.webp';
import repoDark from '../../screenshots/repo-dark.webp';
import repoLight from '../../screenshots/repo-light.webp';

const ROLES = [
  { name: 'Read', can: 'See files and history, and watch live edits as they happen.' },
  { name: 'Write', can: 'Also edit files live and commit.' },
  { name: 'Admin', can: 'Also invite people, set their roles and change the settings.' },
  { name: 'Owner', can: 'Also delete the repository. This is whoever created it.' },
];

export default function Landing({ isSignedIn }: { isSignedIn: boolean }) {
  return (
    <main>
      <section className="container px-4 pt-14 sm:px-8 sm:pt-20 lg:pt-24">
        <h1 className="text-[2.1rem] font-semibold leading-[1.15] tracking-tight sm:text-5xl sm:leading-[1.15] lg:text-6xl lg:leading-[1.15]">
          <span className="block">
            Edit the same file,
            <Cursor name="mira" className="bg-[#5c8aff]" />
          </span>
          <span className="block">
            at the same time.
            <Cursor name="jonas" className="bg-[#f5b83d]" />
          </span>
        </h1>
        <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
          Colab Editor hosts your code and lets your team type in it together. You see each other&apos;s cursors, and
          when the change is right, you commit it.
        </p>
        <Actions isSignedIn={isSignedIn} className="mt-8" />

        <Screenshot
          light={editorLight}
          dark={editorDark}
          alt="The editor with a TypeScript file open. Two people are typing in it, and their cursors carry their names."
          sizes="(min-width: 1400px) 1336px, (min-width: 640px) 94vw, 180vw"
          className="mt-12 sm:mt-16"
        />
      </section>

      <section className="container px-4 pt-20 sm:px-8 sm:pt-28">
        <div className="grid gap-x-12 gap-y-5 md:grid-cols-2">
          <h2 className="text-balance text-3xl font-semibold tracking-tight">Close the tab. The draft stays.</h2>
          <div className="space-y-4 text-muted-foreground">
            <p>
              Edits that nobody has committed yet are kept with the file, not in your browser. Reload, lose the
              connection or go home: whoever opens the file next continues where it was left.
            </p>
            <p>
              Two people typing in the same line don&apos;t overwrite each other. Everyone ends up with the same text.
            </p>
          </div>
        </div>
      </section>

      <Feature
        title="See what changed, and who changed it"
        light={commitLight}
        dark={commitDark}
        alt="A commit: its message, who made it, and the added and removed lines of the changed file."
      >
        <p>Every commit records its author, a message and the lines that were added or removed.</p>
        <p>Filter the history by person, or browse the whole repository as it was at any commit.</p>
      </Feature>

      <Feature
        title="A page for every repository"
        light={repoLight}
        dark={repoDark}
        alt="A repository page with its folders and files, the latest commit and the README below."
        isReversed
      >
        <p>
          Files and folders, the latest commit, and the README below them. Open a file to
          read it with syntax highlighting, or edit it right there.
        </p>
        <p>
          Public repositories can be read by anyone, without an account. Private ones look like a page that
          doesn&apos;t exist to everybody you haven&apos;t invited.
        </p>
      </Feature>

      <section className="container px-4 pt-20 sm:px-8 sm:pt-28">
        <div className="grid gap-x-12 gap-y-8 md:grid-cols-2">
          <div>
            <h2 className="text-balance text-3xl font-semibold tracking-tight">You decide who can do what</h2>
            <p className="mt-5 text-muted-foreground">
              Invite people by username or email address and give each a role. They join once they accept, and you can
              change the role or remove them later.
            </p>
          </div>
          <dl className="divide-y rounded-lg border">
            {ROLES.map(({ name, can }) => (
              <div key={name} className="grid grid-cols-[4.5rem_1fr] gap-4 px-4 py-4 sm:px-5">
                <dt className="font-medium">{name}</dt>
                <dd className="text-sm leading-6 text-muted-foreground">{can}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="mt-20 border-t bg-muted/40 sm:mt-28">
        <div className="container flex flex-col gap-6 px-4 py-14 sm:px-8 md:flex-row md:items-center md:justify-between">
          <h2 className="text-balance text-2xl font-semibold tracking-tight">
            {isSignedIn ? 'Start something new, or pick up a draft.' : 'Create a repository and invite someone.'}
          </h2>
          <Actions isSignedIn={isSignedIn} />
        </div>
      </section>
    </main>
  );
}

function Actions({ isSignedIn, className }: { isSignedIn: boolean; className?: string }) {
  const [first, second] = isSignedIn
    ? [{ href: '/projects', label: 'Go to your projects' }, { href: '/new-project', label: 'New project' }]
    : [{ href: '/create-account', label: 'Create an account' }, { href: '/login', label: 'Sign in' }];
  return (
    <div className={cn('flex flex-wrap gap-3', className)}>
      <Button size="lg" className="px-6" asChild>
        <Link href={first.href}>{first.label}</Link>
      </Button>
      <Button size="lg" variant="outline" className="px-6" asChild>
        <Link href={second.href}>{second.label}</Link>
      </Button>
    </div>
  );
}

/** A collaborator's cursor, drawn as in the editor. The height follows the text. */
function Cursor({ name, className }: { name: string; className: string }) {
  return (
    <span aria-hidden className={cn('relative ml-[0.3em] inline-block h-[1em] w-[3px] translate-y-[0.16em]', className)}>
      <span
        className={cn(
          'absolute bottom-full left-0 whitespace-nowrap rounded rounded-bl-none px-1.5 py-0.5 text-xs font-medium leading-tight tracking-normal text-zinc-950',
          className
        )}
      >
        {name}
      </span>
    </span>
  );
}

function Feature({
  title,
  children,
  isReversed,
  ...images
}: {
  title: string;
  children: ReactNode;
  isReversed?: boolean;
} & Pick<ScreenshotProps, 'light' | 'dark' | 'alt'>) {
  return (
    <section className="container px-4 pt-20 sm:px-8 sm:pt-28">
      <div
        className={cn(
          'grid items-center gap-x-12 gap-y-8 lg:grid-cols-[2fr_3fr]',
          isReversed && 'lg:grid-cols-[3fr_2fr]'
        )}
      >
        <div className={cn('space-y-4 text-muted-foreground', isReversed && 'lg:order-last')}>
          <h2 className="text-balance text-3xl font-semibold tracking-tight text-foreground">{title}</h2>
          {children}
        </div>
        <Screenshot {...images} sizes="(min-width: 1400px) 773px, (min-width: 1024px) 57vw, (min-width: 640px) 94vw, 180vw" />
      </div>
    </section>
  );
}

interface ScreenshotProps {
  light: StaticImageData;
  dark: StaticImageData;
  alt: string;
  sizes: string;
  className?: string;
}

/**
 * The picture for the current theme. The other one is hidden and, being lazy, never loaded.
 * On a phone it shows the top left part, as the whole would be too small to make out.
 */
function Screenshot({ light, dark, alt, sizes, className }: ScreenshotProps) {
  const styles = 'h-auto w-[180%] max-w-none sm:w-full';
  return (
    <div className={cn('overflow-hidden rounded-lg border bg-muted shadow-sm', className)}>
      <Image src={light} alt={alt} sizes={sizes} className={cn(styles, 'dark:hidden')} />
      <Image src={dark} alt={alt} sizes={sizes} className={cn(styles, 'hidden dark:block')} />
    </div>
  );
}
