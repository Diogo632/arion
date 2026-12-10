// Configurações → Atualizações do app: qual versão está rodando e o botão para procurar uma nova agora.
import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { appVersionInfo, applyAppUpdate, checkForAppUpdate } from '../appUpdates';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';

export function AppUpdateCard() {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [state, setState] = useState<'idle' | 'checking' | 'none' | 'ready'>('idle');

  async function check() {
    setState('checking');
    setState((await checkForAppUpdate(true)) ? 'ready' : 'none');
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Atualizações do app</Text>
      <Text style={styles.text}>
        O app se atualiza sozinho, sem instalar APK novo: ao abrir, ele procura uma versão nova e avisa quando estiver
        pronta. Rodando agora: {appVersionInfo()}.
      </Text>
      <View style={styles.row}>
        {state === 'ready' ? (
          <AnimatedButton variant="accent" onPress={() => void applyAppUpdate()} style={styles.button} accessibilityLabel="Reiniciar com a versão nova">
            {() => (
              <>
                <Feather name="refresh-cw" size={14} color={colors.onAccent} />
                <Text style={styles.buttonTextOn}>Reiniciar com a versão nova</Text>
              </>
            )}
          </AnimatedButton>
        ) : (
          <AnimatedButton variant="outline" onPress={check} disabled={state === 'checking'} style={styles.button} accessibilityLabel="Procurar atualização agora">
            {() =>
              state === 'checking' ? (
                <ActivityIndicator size="small" color={colors.muted} />
              ) : (
                <>
                  <Feather name="download" size={14} color={colors.ink} />
                  <Text style={styles.buttonText}>Procurar agora</Text>
                </>
              )
            }
          </AnimatedButton>
        )}
        {state === 'none' ? <Text style={styles.note}>Você já está na versão mais nova.</Text> : null}
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 8 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    text: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, lineHeight: 19 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    button: { height: 36, borderRadius: 10, paddingHorizontal: 12, gap: 6 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    buttonTextOn: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 13.5, fontWeight: '600' },
    note: { fontFamily: fonts.sans, color: c.muted, fontSize: 13 },
  });
