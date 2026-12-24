import { create } from 'zustand';

interface AccessState {
  /** The signed-in user's role per project id. */
  roles: Record<string, Role>;
  reset: () => void;
}

// Pages get the visitor's role from the server, so nothing fills this any more. It is
// only still here because Header and utils/auth reset it on sign-out.
export const useAccessStore = create<AccessState>((set) => ({
  roles: {},
  reset: () => set({ roles: {} }),
}));
