// Tema claro/escuro. "Automático" segue o tema do aparelho (como o Claude); a escolha fica salva.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { dark, light, type Palette } from './theme';

export type Mode = 'auto' | 'light' | 'dark';

type ThemeValue = { colors: Palette; scheme: 'light' | 'dark'; mode: Mode; setMode: (mode: Mode) => void };

const KEY = 'arion.theme';
const SCROLLBAR_STYLE_ID = 'arion-scrollbars';

// Barras de rolagem do app web: finas, arredondadas, sem setas e nas cores do tema (as do Windows são brancas e
// destoam no escuro). Chrome/Edge usam ::-webkit-scrollbar; o Firefox, scrollbar-width/scrollbar-color.
function applyWebScrollbars(colors: Palette, scheme: 'light' | 'dark') {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  document.documentElement.style.colorScheme = scheme; // campos e menus nativos do navegador no mesmo tema
  let el = document.getElementById(SCROLLBAR_STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = SCROLLBAR_STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = `
*::-webkit-scrollbar { width: 10px; height: 10px; background: transparent; }
*::-webkit-scrollbar-track, *::-webkit-scrollbar-corner { background: transparent; }
*::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
*::-webkit-scrollbar-thumb { background-color: ${colors.line}; border-radius: 99px; border: 3px solid transparent; background-clip: content-box; min-height: 40px; }
*:hover::-webkit-scrollbar-thumb { background-color: ${colors.lineStrong}; }
*::-webkit-scrollbar-thumb:hover, *::-webkit-scrollbar-thumb:active { background-color: ${colors.faint}; border-width: 2px; }
@supports not selector(::-webkit-scrollbar) {
  * { scrollbar-width: thin; scrollbar-color: ${colors.lineStrong} transparent; }
}`;
}
const ThemeContext = createContext<ThemeValue>({ colors: light, scheme: 'light', mode: 'auto', setMode: () => undefined });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<Mode>('auto');

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((saved) => {
        if (saved === 'auto' || saved === 'light' || saved === 'dark') setModeState(saved);
      })
      .catch(() => undefined);
  }, []);

  const setMode = useCallback((next: Mode) => {
    setModeState(next);
    AsyncStorage.setItem(KEY, next).catch(() => undefined);
  }, []);

  const scheme: 'light' | 'dark' = mode === 'auto' ? (system === 'dark' ? 'dark' : 'light') : mode;
  const value = useMemo(
    () => ({ colors: scheme === 'dark' ? dark : light, scheme, mode, setMode }),
    [scheme, mode, setMode],
  );
  useEffect(() => applyWebScrollbars(value.colors, scheme), [value.colors, scheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  return useContext(ThemeContext);
}

// Estilos que dependem das cores: recriados só quando o tema muda.
export function useStyles<T>(factory: (colors: Palette) => T): T {
  const { colors } = useTheme();
  return useMemo(() => factory(colors), [factory, colors]);
}
