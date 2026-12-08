import { useEffect, useLayoutEffect, useState } from 'react';
import type { Language } from './transport';

type Theme = 'system' | 'light' | 'dark';
type AndroidPreferences = { theme: Theme; language: Language | 'system' };
const key = 'dfsc-android-remote:preferences';
const systemTheme = '(prefers-color-scheme: dark)';

export function androidPreferences(value: unknown): AndroidPreferences {
  const data = value && typeof value === 'object' ? value as Partial<AndroidPreferences> : undefined;
  return {
    theme: data?.theme === 'light' || data?.theme === 'dark' ? data.theme : 'system',
    language: data?.language === 'zh' || data?.language === 'en' ? data.language : 'system',
  };
}

function load() {
  try { return androidPreferences(JSON.parse(localStorage.getItem(key) ?? 'null')); }
  catch { return androidPreferences(null); }
}

export function useAndroidPreferences(initialTheme?: Theme) {
  const [value, setValue] = useState(() => {
    const saved = load();
    return initialTheme ? { ...saved, theme: initialTheme } : saved;
  });
  const [systemDark, setSystemDark] = useState(() => matchMedia(systemTheme).matches);
  useEffect(() => {
    const query = matchMedia(systemTheme);
    const update = () => setSystemDark(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  const dark = value.theme === 'dark' || value.theme === 'system' && systemDark;
  useLayoutEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  return {
    value, dark,
    update(patch: Partial<Record<keyof AndroidPreferences, string>>) {
      const next = androidPreferences({ ...value, ...patch });
      setValue(next);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* The choice can still apply for this visit. */ }
    },
  };
}

export type AndroidPreferenceControls = ReturnType<typeof useAndroidPreferences>;
