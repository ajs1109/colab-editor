export interface IUserLink {
  id: string;
  label: string;
  url: string;
}

export interface IUser {
  id: string;
  email: string;
  name: string;
  description: string;
  avatar: string;
  created_at: Date;
  updated_at: Date;
  links: IUserLink[];
  provider: 'google' | 'github' | 'email';
}

/** What anyone may read about a user. Never select '*': it includes email and fails. */
export type PublicUser = Omit<IUser, 'email'>;
export const PUBLIC_USER_COLUMNS =
  'id, name, description, avatar, created_at, updated_at, links, provider';
