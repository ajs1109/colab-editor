'use client';

import { Loader2, Trash2, Upload } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { AVATAR_BUCKET, AVATAR_TYPES, avatarFileError, newAvatarPath } from '@/lib/avatar';
import { supabase } from '@/lib/apiClient';
import { ApiError, errorMessage } from '@/utils/api';
import { saveProfile } from '@/utils/users';
import { UserAvatar } from './Avatar';
import { Button } from './ui/button';

interface ProfilePhotoUploaderProps {
  userId: string;
  name: string;
  avatar: string | null;
  onChange: (avatar: string | null) => void;
}

const SIZE = 96;

/** Uploads the file to the user's folder and makes it their picture. Returns its URL. */
async function saveAvatar(userId: string, file: File, hasAvatar: boolean): Promise<string | null> {
  const bucket = supabase.storage.from(AVATAR_BUCKET);
  const path = newAvatarPath(userId, file.type);
  const { error } = await bucket.upload(path, file, {
    contentType: file.type,
    cacheControl: '31536000', // a new picture gets a new name
  });
  if (error) {
    console.error('Could not upload the picture:', error);
    // In one's own folder, only the limit on the number of files (0009_limits.sql) refuses.
    if (/row-level security/i.test(error.message)) {
      if (hasAvatar) {
        throw new ApiError('You have too many uploaded pictures. Remove your present one, then try again.', 403);
      }
      // Saving also deletes uploads that were never used, once they are an hour old.
      await saveProfile({ avatar: null }).catch(() => {});
      throw new ApiError('You have uploaded too many pictures. Please try again in an hour.', 403);
    }
    throw new ApiError('The picture could not be uploaded. Please try again.', 0);
  }
  try {
    return (await saveProfile({ avatar: path })).avatar;
  } catch (failure) {
    await bucket.remove([path]).catch(() => {});
    throw failure;
  }
}

/** Lets the user choose a new picture, look at it, and then save it; or remove the present one. */
export function ProfilePhotoUploader({ userId, name, avatar, onChange }: ProfilePhotoUploaderProps) {
  const [chosen, setChosen] = useState<{ file: File; url: string; isLoaded: boolean } | null>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const url = chosen?.url;

  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  // The button that was used is replaced by others; keep the focus nearby.
  const isChoosing = !chosen;
  const wasChoosing = useRef(isChoosing);
  useEffect(() => {
    if (isChoosing && !wasChoosing.current) chooseRef.current?.focus();
    wasChoosing.current = isChoosing;
  }, [isChoosing]);

  const handleSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // so that choosing the same file again is noticed
    if (!file) return;
    setMessage('');
    const problem = avatarFileError(file);
    setError(problem);
    setChosen(problem ? null : { file, url: URL.createObjectURL(file), isLoaded: false });
  };

  const run = async (kind: 'upload' | 'remove', work: () => Promise<string | null>, done: string) => {
    setBusy(kind);
    setError(null);
    setMessage(kind === 'upload' ? 'Uploading…' : 'Removing…');
    try {
      onChange(await work());
      setChosen(null);
      setMessage(done);
      if (kind === 'remove') chooseRef.current?.focus();
    } catch (failure) {
      setMessage('');
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
      <div className="relative">
        {chosen ? (
          <span
            className="relative block overflow-hidden rounded-full border bg-muted"
            style={{ width: SIZE, height: SIZE }}
          >
            <Image
              src={chosen.url}
              alt="Preview of your new picture"
              fill
              unoptimized
              className="object-cover"
              onLoad={() => setChosen((now) => now && { ...now, isLoaded: true })}
              onError={() => {
                setChosen(null);
                setError('This file could not be read as an image. Please choose another one.');
              }}
            />
          </span>
        ) : (
          <UserAvatar src={avatar} name={name} size={SIZE} alt="Your profile picture" />
        )}
        {busy && (
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-background/70">
            <Loader2 className="h-6 w-6 animate-spin" aria-hidden />
          </span>
        )}
      </div>

      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-2">
          {chosen ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={!!busy || !chosen.isLoaded}
                onClick={() =>
                  run('upload', () => saveAvatar(userId, chosen.file, !!avatar), 'Your new picture has been saved.')
                }
              >
                Save picture
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => setChosen(null)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                ref={chooseRef}
                type="button"
                size="sm"
                variant="outline"
                aria-describedby="avatar-rules"
                disabled={!!busy}
                onClick={() => inputRef.current?.click()}
              >
                <Upload className="mr-2 h-4 w-4" aria-hidden />
                {avatar ? 'Change picture' : 'Upload picture'}
              </Button>
              {avatar && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      'remove',
                      async () => (await saveProfile({ avatar: null })).avatar,
                      'Your picture has been removed.'
                    )
                  }
                >
                  <Trash2 className="mr-2 h-4 w-4" aria-hidden />
                  Remove
                </Button>
              )}
            </>
          )}
          <input
            ref={inputRef}
            type="file"
            accept={Object.keys(AVATAR_TYPES).join(',')}
            aria-label="Profile picture file"
            className="hidden"
            onChange={handleSelect}
          />
        </div>
        <p id="avatar-rules" className="text-xs text-muted-foreground">
          PNG, JPEG or WebP, up to 2 MB.
        </p>
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {message}
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
