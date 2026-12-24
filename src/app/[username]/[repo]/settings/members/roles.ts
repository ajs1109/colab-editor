import type { MemberRole } from '@/server/members';

export const ROLES: { value: MemberRole; label: string; help: string; /** Without reference to the role before it. */ all: string }[] = [
  { value: 'read', label: 'Read', help: 'See files and history', all: 'see files and history' },
  { value: 'write', label: 'Write', help: 'Also commit and edit live', all: 'see files, commit and edit live' },
  { value: 'admin', label: 'Admin', help: 'Also manage settings and members', all: 'commit, edit, and manage settings and members' },
];

export const roleLabel = (role: string) => ROLES.find(({ value }) => value === role)?.label ?? role;
