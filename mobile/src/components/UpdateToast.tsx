// Aviso de versão nova do app (baixada pelo EAS Update): "Reiniciar" aplica agora; "Depois" aplica sozinho na
// próxima vez que o app abrir.
import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export function UpdateToast({ onRestart, onLater }: { onRestart: () => void; onLater: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <FadeIn from="scale" style={styles.toast}>
        <View style={styles.icon}>
          <Feather name="download" size={17} color={colors.onAccent} />
        </View>
        <View style={styles.texts}>
          <Text style={styles.title}>Nova versão do A.RION pronta</Text>
          <Text style={styles.detail}>Reinicie para usar agora (ou ela entra na próxima vez que abrir).</Text>
        </View>
        <View style={styles.buttons}>
          <AnimatedButton variant="accent" onPress={onRestart} style={styles.button} accessibilityLabel="Reiniciar com a versão nova">
            {() => <Text style={styles.buttonText}>Reiniciar</Text>}
          </AnimatedButton>
          <AnimatedButton variant="ghost" onPress={onLater} style={styles.button} accessibilityLabel="Atualizar depois">
            {() => <Text style={styles.laterText}>Depois</Text>}
          </AnimatedButton>
        </View>
      </FadeIn>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { position: 'absolute', left: 12, right: 12, bottom: 16, alignItems: 'center', zIndex: 52 },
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
    icon: { width: 34, height: 34, borderRadius: 10, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
    texts: { flex: 1, minWidth: 160, gap: 2 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, fontWeight: '600' },
    detail: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    buttons: { flexDirection: 'row', gap: 6, marginLeft: 'auto' },
    button: { height: 34, borderRadius: 9, paddingHorizontal: 12 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 13.5, fontWeight: '600' },
    laterText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, fontWeight: '600' },
  });
