// app/api/projects/route.ts
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import {
  DUPLICATE_NAME_ERROR,
  validateDescription,
  validateProjectName,
  validateReadme,
} from '@/app/new-project/validation';

// Errors create_project raises on purpose. Anything else is unexpected and must
// not reach the client, since it may contain database details.
const RPC_ERRORS: Record<string, { status: number; error: string }> = {
  PT400: { status: 400, error: 'That project name is not allowed' },
  PT401: { status: 401, error: 'You must be signed in' },
  PT409: { status: 409, error: DUPLICATE_NAME_ERROR },
  // The README's size has been checked already, so this is about all of the user's projects.
  PT413: {
    status: 413,
    error: 'You have reached the limit on projects or storage. Delete a project you no longer need, then try again.',
  },
  PT429: { status: 429, error: 'You have created too many projects in a short time. Try again later.' },
};

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

// Creates a project owned by the signed-in user. The owner is never read from the body.
export async function POST(req: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return errorResponse('You must be signed in', 401);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return errorResponse('Invalid JSON body', 400);
    }

    const { name, description = '', isPublic, readme = '' } = (body ?? {}) as Record<string, unknown>;
    if (
      typeof name !== 'string' ||
      typeof description !== 'string' ||
      typeof isPublic !== 'boolean' ||
      typeof readme !== 'string'
    ) {
      return errorResponse(
        'Expected { name: string, description?: string, isPublic: boolean, readme?: string }',
        400
      );
    }

    const invalid = validateProjectName(name) ?? validateDescription(description) ?? validateReadme(readme);
    if (invalid) return errorResponse(invalid, 400);

    // The project's URL contains the username, so one has to be chosen first.
    const { data: profile, error: profileError } = await supabase
      .from('users')
      .select('name')
      .eq('id', user.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.name) {
      return NextResponse.json(
        { error: 'Choose a username before creating a project', redirect: '/profile/setup' },
        { status: 409 }
      );
    }

    const { data: id, error } = await supabase.rpc('create_project', {
      p_name: name,
      p_description: description.trim(),
      p_is_public: isPublic,
      p_readme: readme,
    });
    if (error) {
      const known = RPC_ERRORS[error.code];
      if (known) return errorResponse(known.error, known.status);
      throw error;
    }

    return NextResponse.json({ id, url: `/${profile.name}/${name}` }, { status: 201 });
  } catch (error) {
    console.error('Failed to create project', error);
    return errorResponse('Internal server error', 500);
  }
}
