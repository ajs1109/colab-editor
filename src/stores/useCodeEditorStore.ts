import { create } from 'zustand';

// Editor preferences, remembered in this browser.
interface EditorPreferences {
  theme: string;
  fontSize: number;
  setFontSize: (fontSize: number) => void;
}

function initialPreferences() {
  const defaults = { theme: 'vs-dark', fontSize: 16 };
  if (typeof window === 'undefined') return defaults;
  return {
    theme: localStorage.getItem('editor-theme') || defaults.theme,
    fontSize: Number(localStorage.getItem('editor-font-size')) || defaults.fontSize,
  };
}

export const useCodeEditorStore = create<EditorPreferences>((set) => ({
  ...initialPreferences(),
  setFontSize: (fontSize) => {
    localStorage.setItem('editor-font-size', String(fontSize));
    set({ fontSize });
  },
}));
