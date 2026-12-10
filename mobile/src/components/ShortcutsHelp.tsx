// Ctrl+/ : lista dos atalhos de teclado (no PC).
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles } from '../ThemeContext';
import { FadeIn } from './FadeIn';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
const MOD = isMac ? '⌘' : 'Ctrl';

export const SHORTCUTS: { keys: string[]; what: string }[] = [
  { keys: [MOD, 'Shift', 'O'], what: 'Nova conversa' },
  { keys: [MOD, 'K'], what: 'Buscar conversas' },
  { keys: [MOD, 'B'], what: 'Mostrar ou esconder a barra lateral' },
  { keys: ['Shift', 'Esc'], what: 'Ir para a caixa de mensagem' },
  { keys: ['↑'], what: 'Editar a sua última mensagem (com a caixa vazia)' },
  { keys: ['Esc'], what: 'Parar a resposta ou cancelar a edição' },
  { keys: [MOD, 'Shift', 'C'], what: 'Copiar a última resposta' },
  { keys: ['Enter'], what: 'Enviar' },
  { keys: ['Shift', 'Enter'], what: 'Nova linha' },
  { keys: [MOD, '/'], what: 'Mostrar estes atalhos' },
];

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  const styles = useStyles(makeStyles);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Fechar atalhos">
        <FadeIn from="scale" style={styles.card}>
          <Text style={styles.title}>Atalhos de teclado</Text>
          {SHORTCUTS.map((s) => (
            <View key={s.what} style={styles.row}>
              <Text style={styles.what}>{s.what}</Text>
              <View style={styles.keys}>
                {s.keys.map((k) => (
                  <Text key={k} style={styles.key}>
                    {k}
                  </Text>
                ))}
              </View>
            </View>
          ))}
        </FadeIn>
      </Pressable>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: c.backdrop, alignItems: 'center', justifyContent: 'center', padding: 20 },
    card: { width: '100%', maxWidth: 460, backgroundColor: c.surface, borderRadius: 18, padding: 20, gap: 4, borderWidth: 1, borderColor: c.line },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 17, fontWeight: '600', marginBottom: 8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: c.line },
    what: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14 },
    keys: { flexDirection: 'row', gap: 4 },
    key: {
      fontFamily: fonts.sans,
      color: c.ink,
      fontSize: 12,
      fontWeight: '600',
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: c.lineStrong,
      backgroundColor: c.bg,
      minWidth: 24,
      textAlign: 'center',
    },
  });
