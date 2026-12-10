// Avisos de lembrete no topo da tela, quando chega a hora: "Feito" conclui, "Ok" só fecha.
import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';

import type { Reminder } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export function ReminderToasts({
  items,
  onDone,
  onClose,
}: {
  items: Reminder[];
  onDone: (r: Reminder) => void;
  onClose: (r: Reminder) => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  if (!items.length) return null;
  return (
    <View style={styles.stack} pointerEvents="box-none">
      {items.map((r) => (
        <FadeIn key={r.id} from="scale" style={styles.toast}>
          <View style={styles.iconWrap}>
            <Feather name="bell" size={18} color={colors.onAccent} />
          </View>
          <View style={styles.texts}>
            <Text style={styles.kicker}>Lembrete · {r.quando_texto}</Text>
            <Text style={styles.text}>{r.texto}</Text>
          </View>
          <AnimatedButton variant="accent" onPress={() => onDone(r)} style={styles.button} accessibilityLabel={`Marcar ${r.texto} como feito`}>
            {() => <Text style={styles.buttonText}>Feito</Text>}
          </AnimatedButton>
          <AnimatedButton variant="outline" onPress={() => onClose(r)} style={styles.button} accessibilityLabel="Fechar aviso">
            {() => <Text style={styles.okText}>Ok</Text>}
          </AnimatedButton>
        </FadeIn>
      ))}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    stack: { position: 'absolute', top: 12, left: 12, right: 12, alignItems: 'center', gap: 8, zIndex: 50 },
    toast: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      width: '100%',
      maxWidth: 560,
      padding: 12,
      borderRadius: 16,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.lineStrong,
      shadowColor: c.shadow,
      shadowOpacity: 0.2,
      shadowRadius: 20,
      shadowOffset: { width: 0, height: 6 },
      elevation: 6,
    },
    iconWrap: { width: 36, height: 36, borderRadius: 11, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
    texts: { flex: 1, gap: 2 },
    kicker: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    text: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    button: { height: 34, borderRadius: 9, paddingHorizontal: 12 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 13.5, fontWeight: '600' },
    okText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
  });
