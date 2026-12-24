'use client';

import Image from 'next/image';
import { useState } from 'react';
import { avatarSrc, initial } from '@/lib/avatar';
import { cn } from '@/lib/utils';

interface UserAvatarProps {
  src: string | null | undefined;
  name: string | null | undefined;
  /** Width and height in CSS pixels. */
  size?: number;
  /** Leave out where the name is next to the picture. */
  alt?: string;
  className?: string;
}

/** A profile picture, or the first letter of the name if there is none or it can't be shown. */
export function UserAvatar({ src, name, size = 40, alt = '', className }: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = avatarSrc(src);
  const showsImage = url && url !== failedUrl;

  return (
    <span
      className={cn(
        'relative flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border bg-muted font-medium text-muted-foreground',
        className
      )}
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      {...(!showsImage && (alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true }))}
    >
      {showsImage ? (
        <Image
          src={url}
          alt={alt}
          fill
          sizes={`${size}px`}
          className="object-cover"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        initial(name)
      )}
    </span>
  );
}
