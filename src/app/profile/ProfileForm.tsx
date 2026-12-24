'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, Loader2, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ProfilePhotoUploader } from '@/components/ProfilePhotoUploader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import { useUserStore } from '@/stores/userStore';
import type { IUser } from '@/types/user';
import { errorMessage } from '@/utils/api';
import { saveProfile } from '@/utils/users';
import { RenameDialog } from './RenameDialog';
import { MAX_BIO_LENGTH, MAX_LINKS, profileDetailsSchema } from './validation';

type Details = z.input<typeof profileDetailsSchema>;

/** Stored values as they are, so that the user can repair an old link that isn't valid. */
function toDetails(profile: { description: string | null; links: IUser['links'] | null }): Details {
  return {
    description: profile.description ?? '',
    links: (Array.isArray(profile.links) ? profile.links : []).map((link) => ({
      label: String(link?.label ?? ''),
      url: String(link?.url ?? ''),
    })),
  };
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-red-600 dark:text-red-400">
      {message}
    </p>
  );
}

export function ProfileForm({ profile }: { profile: IUser }) {
  const [name, setName] = useState(profile.name);
  const [avatar, setAvatar] = useState<string | null>(profile.avatar);
  const router = useRouter();
  const { toast } = useToast();
  const updateUser = useUserStore((state) => state.updateUser);

  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    watch,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<Details>({ resolver: zodResolver(profileDetailsSchema), defaultValues: toDetails(profile) });
  const links = useFieldArray({ name: 'links', control });
  const bioLength = watch('description').trim().length;

  const save = handleSubmit(async (details) => {
    try {
      const saved = await saveProfile(details);
      reset(toDetails(saved));
      updateUser({ description: saved.description ?? '', links: saved.links ?? [] });
      toast({ title: 'Profile saved', duration: 4000 });
      router.refresh();
    } catch (error) {
      setError('root', { message: errorMessage(error) });
    }
  });

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Edit profile</h1>
        <Button variant="outline" size="sm" asChild>
          <Link href={`/u/${encodeURIComponent(name)}`}>
            <Eye className="mr-2 h-4 w-4" aria-hidden />
            View public profile
          </Link>
        </Button>
      </div>

      <section aria-labelledby="picture-title" className="mt-8">
        <h2 id="picture-title" className="mb-3 text-sm font-medium">
          Profile picture
        </h2>
        <ProfilePhotoUploader
          userId={profile.id}
          name={name}
          avatar={avatar}
          onChange={(url) => {
            setAvatar(url);
            updateUser({ avatar: url ?? '' });
            router.refresh();
          }}
        />
      </section>

      <section aria-label="Account" className="mt-8 divide-y rounded-lg border">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">Username</p>
            <p className="break-all font-medium">{name}</p>
          </div>
          <RenameDialog
            current={name}
            onRenamed={(newName) => {
              setName(newName);
              updateUser({ name: newName });
              toast({ title: 'Username changed', description: `You are now ${newName}.`, duration: 4000 });
              router.refresh();
            }}
          />
        </div>
        <div className="p-4">
          <p className="text-sm text-muted-foreground">Email</p>
          <p className="break-all font-medium">{profile.email || 'None'}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            You sign in with this address. It is not shown on your public profile.
          </p>
        </div>
      </section>

      <form onSubmit={save} noValidate className="mt-8 space-y-8">
        <div className="space-y-2">
          <Label htmlFor="bio">Bio</Label>
          <Textarea
            id="bio"
            rows={3}
            className="resize-none"
            placeholder="A few words about yourself"
            aria-invalid={!!errors.description}
            aria-describedby="bio-length bio-error"
            {...register('description')}
          />
          <p
            id="bio-length"
            className={cn(
              'text-xs tabular-nums text-muted-foreground',
              bioLength > MAX_BIO_LENGTH && 'text-red-600 dark:text-red-400'
            )}
          >
            {bioLength} of {MAX_BIO_LENGTH} characters
          </p>
          <FieldError id="bio-error" message={errors.description?.message} />
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">Links</legend>
          <p className="text-xs text-muted-foreground">
            Your website, blog or social profiles. Up to {MAX_LINKS}.
          </p>
          {links.fields.map((field, index) => {
            const error = errors.links?.[index];
            return (
              <div key={field.id} role="group" aria-label={`Link ${index + 1}`} className="space-y-1.5">
                <div className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[10rem_1fr_auto]">
                  <Input
                    placeholder="Label"
                    aria-label="Label"
                    aria-invalid={!!error?.label}
                    aria-describedby={`link-${index}-label-error`}
                    {...register(`links.${index}.label`)}
                  />
                  <Input
                    placeholder="https://example.com"
                    aria-label="Web address"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={!!error?.url}
                    aria-describedby={`link-${index}-url-error`}
                    className="order-last col-span-2 sm:order-none sm:col-span-1"
                    {...register(`links.${index}.url`)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove link ${index + 1}`}
                    onClick={() => links.remove(index)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
                <FieldError id={`link-${index}-label-error`} message={error?.label?.message} />
                <FieldError id={`link-${index}-url-error`} message={error?.url?.message} />
              </div>
            );
          })}
          <FieldError id="links-error" message={errors.links?.message ?? errors.links?.root?.message} />
          {links.fields.length < MAX_LINKS && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => links.append({ label: '', url: '' })}
            >
              <Plus className="mr-2 h-4 w-4" aria-hidden />
              Add link
            </Button>
          )}
        </fieldset>

        <div className="space-y-3 border-t pt-6">
          <FieldError id="form-error" message={errors.root?.message} />
          <Button type="submit" disabled={!isDirty || isSubmitting}>
            {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            Save changes
          </Button>
        </div>
      </form>
    </main>
  );
}
