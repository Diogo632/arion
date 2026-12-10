// Avisos de tarefa no topo da tela: na hora ("Hora de: Academia") e a cobrança ("Você fez Academia?").
// "Feito" marca, "Não deu" abre a tela de Tarefas perguntando o motivo, "Adiar 30 min" faz o aviso voltar depois e
// o X só fecha (a cobrança volta no horário dela).
import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';

import type { TaskAlert } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export function TaskToasts({
  items,
  onDone,
  onFailed,
  onSnooze,
  onClose,
}: {
  items: TaskAlert[];
  onDone: (t: TaskAlert) => void;
  onFailed: (t: TaskAlert) => void;
  onSnooze?: (t: TaskAlert) => void;
  onClose: (t: TaskAlert) => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  if (!items.length) return null;
  return (
    <View style={styles.stack} pointerEvents="box-none">
      {items.map((t) => (
        <FadeIn key={`${t.tarefa_id}|${t.dia}|${t.tipo}`} from="scale" style={styles.toast}>
          <View style={[styles.iconWrap, t.tipo === 'cobranca' && { backgroundColor: colors.danger }]}>
            <Feather name={t.tipo === 'hora' ? 'check-square' : 'alert-circle'} size={18} color={colors.onAccent} />
          </View>
          <View style={styles.texts}>
            <Text style={styles.kicker}>{t.tipo === 'hora' ? `Tarefa${t.hora ? ` · ${t.hora}` : ''}` : 'Cobrança'}</Text>
            <Text style={styles.text}>{t.tipo === 'hora' ? `Hora de: ${t.titulo}` : `Você fez "${t.titulo}"?`}</Text>
          </View>
          <View style={styles.buttons}>
            <AnimatedButton
              variant="accent"
              onPress={() => onDone(t)}
              style={styles.button}
              accessibilityLabel={`Marcar ${t.titulo} como feito`}
            >
              {() => <Text style={styles.buttonText}>Feito</Text>}
            </AnimatedButton>
            <AnimatedButton variant="outline" onPress={() => onFailed(t)} style={styles.button} accessibilityLabel={`${t.titulo}: não deu`}>
              {() => <Text style={styles.okText}>Não deu</Text>}
            </AnimatedButton>
            {onSnooze ? (
              <AnimatedButton variant="ghost" onPress={() => onSnooze(t)} style={styles.button} accessibilityLabel={`Adiar ${t.titulo} por 30 minutos`}>
                {(h) => <Text style={[styles.okText, !h && { color: colors.muted }]}>Adiar 30 min</Text>}
              </AnimatedButton>
            ) : null}
            <AnimatedButton variant="ghost" onPress={() => onClose(t)} style={styles.close} accessibilityLabel="Fechar aviso">
              {(h) => <Feather name="x" size={15} color={h ? colors.ink : colors.muted} />}
            </AnimatedButton>
          </View>
        </FadeIn>
      ))}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    stack: { position: 'absolute', top: 12, left: 12, right: 12, alignItems: 'center', gap: 8, zIndex: 51 },
    toast: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 10,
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
    texts: { flex: 1, minWidth: 140, gap: 2 },
    kicker: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    text: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    buttons: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    button: { height: 34, borderRadius: 9, paddingHorizontal: 12 },
    close: { width: 30, height: 30, borderRadius: 8 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 13.5, fontWeight: '600' },
    okText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
  });
