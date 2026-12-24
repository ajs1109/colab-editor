// Tells the user menu that an invitation was answered, so it counts them again.
const EVENT = 'invites-changed';

export function invitesChanged() {
  window.dispatchEvent(new Event(EVENT));
}

export function onInvitesChanged(callback: () => void): () => void {
  window.addEventListener(EVENT, callback);
  return () => window.removeEventListener(EVENT, callback);
}
