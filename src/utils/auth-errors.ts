// Turns Supabase Auth errors into messages for people.
// Rule: no message may tell whether an email address has an account.

type ErrorLike =
  | { code?: string; message?: string; name?: string; status?: number }
  | null
  | undefined;

export type AuthErrorType =
  | 'InvalidCredentials'
  | 'EmailNotConfirmed'
  | 'InvalidEmail'
  | 'WeakPassword'
  | 'SamePassword'
  | 'SessionMissing'
  | 'RateLimited'
  | 'Network'
  | 'Default';

const has = (error: ErrorLike, text: string) =>
  !!error?.message?.toLowerCase().includes(text);

/**
 * Sign-up errors that only occur for an address someone already signed up with.
 * The email limit is one of them: it also applies per address, so a second attempt
 * within a minute fails only if the first one created an account.
 */
export function revealsAccount(error: ErrorLike): boolean {
  return (
    error?.code === 'user_already_exists' ||
    error?.code === 'email_exists' ||
    error?.code === 'over_email_send_rate_limit' ||
    has(error, 'already registered')
  );
}

/**
 * For a reset request an unknown address always succeeds, so any error that comes from
 * looking up the account or sending the email gives it away. Only errors that don't
 * depend on the account may be shown.
 */
export function revealsAccountOnReset(error: ErrorLike): boolean {
  const { type } = getAuthError(error);
  return !(
    type === 'Network' ||
    type === 'InvalidEmail' ||
    error?.code === 'over_request_rate_limit' ||
    error?.code === 'captcha_failed'
  );
}

export function getAuthError(e: unknown): {
  type: AuthErrorType;
  message: string;
} {
  const error = e as ErrorLike;
  const code = error?.code;

  if (
    code === 'invalid_credentials' ||
    // Reported before the password is checked, so it would confirm the account exists.
    code === 'user_banned' ||
    has(error, 'invalid login credentials')
  ) {
    return {
      type: 'InvalidCredentials',
      message: 'Invalid email or password. Please try again.',
    };
  }

  // Only reported once the password was right.
  if (code === 'email_not_confirmed' || has(error, 'email not confirmed')) {
    return {
      type: 'EmailNotConfirmed',
      message:
        'Please confirm your email before signing in. To get a new link, create your account again with the same email.',
    };
  }

  if (
    code === 'email_address_invalid' ||
    has(error, 'invalid email') ||
    has(error, 'invalid format')
  ) {
    return {
      type: 'InvalidEmail',
      message: 'Please enter a valid email address.',
    };
  }

  if (code === 'same_password') {
    return {
      type: 'SamePassword',
      message: 'Your new password must be different from the old one.',
    };
  }

  if (code === 'weak_password') {
    return {
      type: 'WeakPassword',
      // Supabase's text states the project's own password rules.
      message: error?.message || 'Please choose a stronger password.',
    };
  }

  if (
    error?.name === 'AuthSessionMissingError' ||
    code === 'session_not_found' ||
    code === 'session_expired'
  ) {
    return {
      type: 'SessionMissing',
      message: 'Your session has expired. Please request a new link.',
    };
  }

  if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') {
    return {
      type: 'RateLimited',
      message: 'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  // Status 0: no answer at all. Supabase uses the same name for its own 5xx errors, such
  // as failing to send a reset email, which only happens for a registered address.
  if (error?.name === 'AuthRetryableFetchError' && !error.status) {
    return {
      type: 'Network',
      message: 'Could not reach the server. Please try again.',
    };
  }

  return {
    type: 'Default',
    message: 'An error occurred. Please try again.',
  };
}
