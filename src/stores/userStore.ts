import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

interface UserState {
  /** The signed-in user, remembered in this browser. Only for display. */
  user: IUser | null;
  setUser: (user: IUser | null) => void;
  updateUser: (updates: Partial<IUser>) => void;
}

export const useUserStore = create<UserState>()(
  persist(
    (set) => ({
      user: null,
      setUser: (user) => set({ user }),
      updateUser: (updates) =>
        set((state) => (state.user ? { user: { ...state.user, ...updates } } : {})),
    }),
    {
      name: 'user-storage',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ user: state.user }),
    }
  )
);
