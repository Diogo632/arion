// Alert.alert não aparece no navegador (react-native-web ignora): lá usamos as caixas nativas do navegador.
import { Alert, Platform } from 'react-native';

type BrowserDialogs = { confirm: (message: string) => boolean; alert: (message: string) => void };
const browser = globalThis as unknown as BrowserDialogs;

export function confirmAction(title: string, message: string, confirmLabel: string, onConfirm: () => void) {
  if (Platform.OS === 'web') {
    if (browser.confirm(`${title}\n\n${message}`)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancelar', style: 'cancel' },
    { text: confirmLabel, onPress: onConfirm },
  ]);
}

// Baixa um texto como arquivo (no navegador). No celular devolve false: quem chamou decide o que fazer.
export function downloadText(filename: string, text: string, mime = 'text/markdown'): boolean {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return false;
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return true;
}

export function notify(title: string, message: string) {
  if (Platform.OS === 'web') browser.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}
