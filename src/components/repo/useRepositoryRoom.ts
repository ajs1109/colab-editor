'use client';

import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/apiClient';
import { type Editing, joinRepository, type Membership, type RoomHandlers } from './room';

/**
 * Joins the realtime channel of a repository while the component is shown; see room.ts.
 * The handlers may change with every render.
 *
 * `editing` tells everyone who has the repository open that this person is editing that file.
 * Pass it only if they can write and the repository isn't closed.
 */
export function useRepositoryRoom(
  /** Null to stay out. Only signed-in visitors should join. */
  projectId: string | null,
  { editing = null, ...handlers }: RoomHandlers & { editing?: Editing | null }
) {
  const latest = useRef<RoomHandlers>(handlers);
  const membership = useRef<Membership | null>(null);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    if (!projectId) return;
    const joined = joinRepository(supabase, projectId, {
      onEditing: (list) => latest.current.onEditing?.(list),
      onCommit: (commit) => latest.current.onCommit?.(commit),
      onConnected: () => latest.current.onConnected?.(),
    });
    membership.current = joined;
    return () => {
      membership.current = null;
      joined.leave();
    };
  }, [projectId]);

  const userId = editing?.userId;
  const path = editing?.path;
  useEffect(() => {
    membership.current?.setEditing(userId && path ? { userId, path } : null);
  }, [projectId, userId, path]);
}
