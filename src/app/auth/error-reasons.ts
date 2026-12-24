// The error page only shows texts from this list, never text taken from its URL.
export const AUTH_ERROR_MESSAGES = {
  expired:
    'This link has expired or was already used. If you were confirming your email, try logging in: it may already be confirmed. If you were resetting your password, request a new link.',
  other_browser:
    'This link has to be opened in the browser where you started. If you were confirming your email, it is confirmed now and you can log in. If you were resetting your password, request a new link from this browser.',
  cancelled: 'The sign-in was cancelled. You can try again.',
  unknown: 'Something went wrong while signing you in. Please try again.',
} as const;

export type AuthErrorReason = keyof typeof AUTH_ERROR_MESSAGES;

export function authErrorReason(code: string | null | undefined): AuthErrorReason {
  switch (code) {
    case 'otp_expired':
    case 'flow_state_expired':
    case 'flow_state_not_found':
      return 'expired';
    case 'pkce_code_verifier_not_found':
    case 'bad_code_verifier':
      return 'other_browser';
    case 'access_denied':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

export function authErrorMessage(reason: string | string[] | undefined): string {
  return typeof reason === 'string' && Object.hasOwn(AUTH_ERROR_MESSAGES, reason)
    ? AUTH_ERROR_MESSAGES[reason as AuthErrorReason]
    : AUTH_ERROR_MESSAGES.unknown;
}
