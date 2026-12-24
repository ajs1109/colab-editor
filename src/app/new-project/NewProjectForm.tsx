'use client';

import { useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { successBtnStyles } from '../commonStyles';
import { validateDescription, validateProjectName, validateReadme } from './validation';

const ReadmePreview = dynamic(() => import('./ReadmePreview'), {
  loading: () => <p className="text-sm text-muted-foreground">Loading preview...</p>,
});

const VISIBILITIES = [
  {
    value: 'public',
    label: 'Public',
    help: 'Anyone on the internet can see this project. You choose who can commit.',
  },
  {
    value: 'private',
    label: 'Private',
    help: 'You choose who can see and commit to this project.',
  },
];

const errorStyles = 'text-xs text-red-600 dark:text-red-400';
const invalidStyles = 'border-red-500 dark:border-red-500';

// Always rendered, so screen readers announce messages that appear later.
function FieldError({ id, message }: { id: string; message: string | null }) {
  return (
    <p id={id} aria-live="polite" className={errorStyles}>
      {message}
    </p>
  );
}

export function NewProjectForm() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState('private');
  const [readme, setReadme] = useState('');
  const [readmeTab, setReadmeTab] = useState('write');

  // An untouched, empty name is only an error once the user has typed or submitted.
  const [showNameError, setShowNameError] = useState(false);
  const [takenError, setTakenError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  // State updates too late to stop a second submit in the same tick.
  const inFlight = useRef(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const readmeRef = useRef<HTMLTextAreaElement>(null);

  const nameError = validateProjectName(name);
  const shownNameError = showNameError ? nameError ?? takenError : null;
  const descriptionError = validateDescription(description);
  const readmeError = validateReadme(readme);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;

    setShowNameError(true);
    setFormError(null);
    setSignedOut(false);
    if (nameError || takenError) return nameRef.current?.focus();
    if (descriptionError) return descriptionRef.current?.focus();
    if (readmeError) {
      flushSync(() => setReadmeTab('write')); // a hidden textarea can't take focus
      return readmeRef.current?.focus();
    }

    inFlight.current = true;
    setIsCreating(true);
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, isPublic: visibility === 'public', readme }),
      });
      const result = await res.json();

      const destination = res.ok ? result.url : result.redirect;
      if (destination) {
        // Stay disabled while the next page loads.
        router.push(destination);
        return;
      }

      if (res.status === 409) {
        setTakenError(result.error);
        nameRef.current?.focus();
      } else {
        setSignedOut(res.status === 401);
        setFormError(
          res.status < 500 && result.error
            ? result.error
            : 'Something went wrong while creating the project. Please try again.'
        );
      }
    } catch {
      setFormError('Could not create the project. Check your connection and try again.');
    }
    inFlight.current = false;
    setIsCreating(false);
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <div className="max-w-96 space-y-1.5">
        <Label htmlFor="project-name">Project name</Label>
        <Input
          id="project-name"
          ref={nameRef}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setShowNameError(true);
            setTakenError(null);
          }}
          placeholder="my-project"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          aria-invalid={!!shownNameError}
          aria-describedby="project-name-error project-name-help"
          className={cn(shownNameError && invalidStyles)}
        />
        <FieldError id="project-name-error" message={shownNameError} />
        <p id="project-name-help" className="text-xs text-muted-foreground">
          Up to 100 letters, numbers, hyphens, underscores and periods.
        </p>
      </div>

      <div className="max-w-[28rem] space-y-1.5">
        <Label htmlFor="project-description">Short description (optional)</Label>
        <Textarea
          id="project-description"
          ref={descriptionRef}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="A short description of this project"
          rows={3}
          aria-invalid={!!descriptionError}
          aria-describedby="project-description-error"
          className={cn(descriptionError && invalidStyles)}
        />
        <FieldError id="project-description-error" message={descriptionError} />
      </div>

      <div className="space-y-3">
        <Label id="visibility-label" asChild>
          <span>Visibility</span>
        </Label>
        <RadioGroup
          value={visibility}
          onValueChange={setVisibility}
          aria-labelledby="visibility-label"
          className="gap-3"
        >
          {VISIBILITIES.map(({ value, label, help }) => (
            <div key={value} className="flex items-start gap-3">
              <RadioGroupItem value={value} id={value} className="mt-1" aria-describedby={`${value}-help`} />
              <div className="space-y-1">
                <Label htmlFor={value} className="cursor-pointer">
                  {label}
                </Label>
                <p id={`${value}-help`} className="text-xs text-muted-foreground">
                  {help}
                </p>
              </div>
            </div>
          ))}
        </RadioGroup>
      </div>

      <div className="max-w-[40rem] space-y-1.5">
        <Label htmlFor="project-readme">README (optional)</Label>
        <p id="project-readme-help" className="text-xs text-muted-foreground">
          Written in Markdown and saved as README.md in your project.
        </p>
        <Tabs value={readmeTab} onValueChange={setReadmeTab}>
          <TabsList aria-label="README editor">
            <TabsTrigger value="write">Write</TabsTrigger>
            <TabsTrigger value="preview">Preview</TabsTrigger>
          </TabsList>
          {/* Kept mounted so undo history and scroll position survive a preview. */}
          <TabsContent value="write" forceMount tabIndex={-1} className="data-[state=inactive]:hidden">
            <Textarea
              id="project-readme"
              ref={readmeRef}
              value={readme}
              onChange={(e) => setReadme(e.target.value)}
              placeholder="# My project"
              rows={12}
              spellCheck={false}
              aria-invalid={!!readmeError}
              aria-describedby="project-readme-error project-readme-help"
              className={cn('font-mono', readmeError && invalidStyles)}
            />
          </TabsContent>
          <TabsContent value="preview" className="min-h-[266px] rounded-md border p-4">
            {readme.trim() ? (
              <ReadmePreview source={readme} />
            ) : (
              <p className="text-sm text-muted-foreground">Nothing to preview</p>
            )}
          </TabsContent>
        </Tabs>
        <FieldError id="project-readme-error" message={readmeError} />
      </div>

      <div className="space-y-3">
        <div role="alert" className={cn(errorStyles, 'text-sm')}>
          {formError}
          {signedOut && (
            <>
              {'. '}
              {/* A new tab, so what has been typed here isn't lost. */}
              <a href="/login" target="_blank" rel="noopener noreferrer" className="underline">
                Sign in in a new tab
              </a>
              , then try again.
            </>
          )}
        </div>
        <Button type="submit" className={cn(successBtnStyles, 'min-w-28')} disabled={isCreating}>
          {isCreating ? 'Creating...' : 'Create project'}
        </Button>
      </div>
    </form>
  );
}
