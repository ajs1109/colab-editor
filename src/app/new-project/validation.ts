// Rules for a new project, shared by the form and POST /api/projects.
// The name rules mirror the database trigger (docs/wave1-contract.md, "Names").
// Each validator returns an error message, or null when the value is fine.

export const MAX_NAME_LENGTH = 100;
export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_README_BYTES = 1_048_576; // 1 MiB, the per-file limit

export const DUPLICATE_NAME_ERROR = 'You already have a project with this name';

export function validateProjectName(name: string): string | null {
  if (!name) return 'Project name is required';
  if (name.length > MAX_NAME_LENGTH) return `Project name must be at most ${MAX_NAME_LENGTH} characters`;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    return 'Use only letters, numbers, hyphens, underscores and periods (no spaces)';
  }
  if (name.startsWith('.')) return 'Project name cannot start with a period';
  if (name.endsWith('.git')) return 'Project name cannot end in .git';
  return null;
}

export function validateDescription(description: string): string | null {
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters`;
  }
  return hasNullCharacter(description) ? 'Description contains an unsupported character' : null;
}

export function validateReadme(readme: string): string | null {
  if (new TextEncoder().encode(readme).length > MAX_README_BYTES) return 'README must be at most 1 MB';
  return hasNullCharacter(readme) ? 'README contains an unsupported character' : null;
}

// Postgres cannot store U+0000 in text columns.
function hasNullCharacter(text: string) {
  return text.includes('\0');
}
