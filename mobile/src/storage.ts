// Configurações do app. Token do PC e chave do Gemini ficam no armazenamento seguro do celular
// (Keystore); o resto no AsyncStorage. No navegador (teste no PC) não há armazenamento seguro.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import type { Options, Source, UsedMemory } from './api';

const URL_KEY = 'arion.url';
const TOKEN_KEY = 'arion.token';
const MODE_KEY = 'arion.mode';
const GEMINI_KEY = 'arion.gemini';
const GROQ_KEY = 'arion.groq';
const NAME_KEY = 'arion.name';
const CURRENT_KEY = 'arion.current';

// local = o A.RION pensa no próprio aparelho (Gemini direto); pc = usa o servidor do PC
export type BrainMode = 'local' | 'pc';
export type AppSettings = { mode: BrainMode; geminiKey: string; url: string; token: string };

export function pcOf(s: AppSettings): { url: string; token: string } | null {
  return s.url && s.token ? { url: s.url, token: s.token } : null;
}

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  messageId?: string;
  serverId?: string; // sua mensagem no servidor (para editar depois)
  sources?: Source[];
  saved?: string[];
  rating?: 1 | -1;
  lesson?: boolean;
  attachments?: { id?: string; name: string; mime: string; previewUri?: string }[];
  streaming?: boolean; // a resposta ainda está chegando
  model?: string | null; // qual modelo respondeu (etiqueta discreta embaixo da resposta)
  seconds?: number | null; // quanto levou
  pensou?: boolean; // respondeu no modo "Pensar mais"
  memories?: UsedMemory[]; // o que ele consultou (memórias, notas, PDFs, conversas antigas)
  telas?: string[]; // fotos de tela do navegador do A.RION
  options?: Options | null;
  answered?: string[]; // opções que o usuário escolheu
  fresh?: boolean; // chegou agora: anima a entrada e a digitação
};

const isWeb = Platform.OS === 'web';

// Aberto pelo próprio servidor do A.RION (http://127.0.0.1:8000 ou o endereço do Tailscale), o endereço do
// servidor é o da página. No servidor de desenvolvimento do Expo (porta 8081) não: lá o servidor é outro.
function pageServer(): string {
  if (!isWeb || typeof window === 'undefined' || !window.location) return '';
  const { protocol, port, origin } = window.location;
  if (!/^https?:$/.test(protocol) || port === '8081' || port === '19006') return '';
  return origin;
}
const getSecret = (key: string) => (isWeb ? AsyncStorage.getItem(key) : SecureStore.getItemAsync(key));
const setSecret = (key: string, value: string) =>
  isWeb ? AsyncStorage.setItem(key, value) : SecureStore.setItemAsync(key, value);

// Lê o que estiver salvo (mesmo incompleto), para preencher a tela de configurações.
export async function loadSavedSettings(): Promise<AppSettings> {
  try {
    const [url, token, mode, geminiKey] = await Promise.all([
      AsyncStorage.getItem(URL_KEY),
      getSecret(TOKEN_KEY),
      AsyncStorage.getItem(MODE_KEY),
      getSecret(GEMINI_KEY),
    ]);
    // quem já usava o app com o servidor do PC continua assim; instalações novas no celular pensam no aparelho
    const fallback: BrainMode = url && token ? 'pc' : isWeb ? 'pc' : 'local';
    return {
      // no navegador o cérebro do aparelho não existe (o banco é do celular): sempre o do PC
      mode: isWeb ? 'pc' : mode === 'local' || mode === 'pc' ? mode : fallback,
      geminiKey: geminiKey ?? '',
      url: url || pageServer(),
      token: token ?? '',
    };
  } catch {
    return { mode: isWeb ? 'pc' : 'local', geminiKey: '', url: pageServer(), token: '' };
  }
}

// Pronto para usar? No aparelho: com a chave do Gemini ou com o PC ligado (as chaves vêm dele na sincronização).
export function usable(s: AppSettings): boolean {
  if (s.mode === 'local') return !isWeb && !!(s.geminiKey || (s.url && s.token));
  return !!(s.url && s.token);
}

// Configurações prontas para usar, ou null se falta algo (aí o app abre nas Configurações).
export async function loadSettings(): Promise<AppSettings | null> {
  const s = await loadSavedSettings();
  return usable(s) ? s : null;
}

// Chaves das IAs do cérebro do celular (no cofre seguro). A sincronização copia as do PC na primeira vez.
export async function loadAiKeys(): Promise<{ gemini: string; groq: string }> {
  try {
    const [gemini, groq] = await Promise.all([getSecret(GEMINI_KEY), getSecret(GROQ_KEY)]);
    return { gemini: gemini ?? '', groq: groq ?? '' };
  } catch {
    return { gemini: '', groq: '' };
  }
}

export async function saveAiKeys(keys: { gemini: string; groq: string }): Promise<void> {
  if (keys.gemini) await setSecret(GEMINI_KEY, keys.gemini);
  if (keys.groq) await setSecret(GROQ_KEY, keys.groq);
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(MODE_KEY, settings.mode);
  await AsyncStorage.setItem(URL_KEY, settings.url);
  await setSecret(TOKEN_KEY, settings.token);
  await setSecret(GEMINI_KEY, settings.geminiKey);
}

export async function loadPrefs(): Promise<{ name: string; current?: string }> {
  try {
    const [name, current] = await Promise.all([AsyncStorage.getItem(NAME_KEY), AsyncStorage.getItem(CURRENT_KEY)]);
    return { name: name ?? '', current: current ?? undefined };
  } catch {
    return { name: '' };
  }
}

export async function saveName(name: string): Promise<void> {
  await AsyncStorage.setItem(NAME_KEY, name.trim());
}

// Botão 🧠 fixo ("Manter ligado até eu desligar"): o modo vale para todas as mensagens até você desligar
const THINK_STICKY_KEY = 'arion.pensarFixo';
export async function loadStickyThink(): Promise<'gemini' | 'claude' | null> {
  try {
    const v = await AsyncStorage.getItem(THINK_STICKY_KEY);
    return v === 'gemini' || v === 'claude' ? v : null;
  } catch {
    return null;
  }
}
export async function saveStickyThink(mode: 'gemini' | 'claude' | null): Promise<void> {
  try {
    if (mode) await AsyncStorage.setItem(THINK_STICKY_KEY, mode);
    else await AsyncStorage.removeItem(THINK_STICKY_KEY);
  } catch {
    // só uma preferência
  }
}

// "Ler respostas em voz alta" (botão de alto-falante no topo da conversa)
const READ_ALOUD_KEY = 'arion.lerEmVozAlta';
export async function loadReadAloud(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(READ_ALOUD_KEY)) === '1';
  } catch {
    return false;
  }
}
export async function saveReadAloud(on: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(READ_ALOUD_KEY, on ? '1' : '0');
  } catch {
    // só uma preferência
  }
}

export async function saveCurrent(conversationId?: string): Promise<void> {
  try {
    if (conversationId) await AsyncStorage.setItem(CURRENT_KEY, conversationId);
    else await AsyncStorage.removeItem(CURRENT_KEY);
  } catch {
    // não guardar a conversa aberta não impede de usar o app
  }
}
