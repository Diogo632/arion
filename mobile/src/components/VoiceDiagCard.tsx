// Configurações (só no celular): o resumo das últimas escutas do microfone e transcrições. Serve para ajustar o
// detector de fala ao microfone deste aparelho (o Android dele não guarda o registro do app).
import { useCallback, useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles } from '../ThemeContext';
import { clearVoiceDiag, loadVoiceDiag } from '../voice/diag';
import { AnimatedButton } from './AnimatedButton';

export function VoiceDiagCard() {
  const styles = useStyles(makeStyles);
  const [lines, setLines] = useState<string[]>([]);
  const refresh = useCallback(() => {
    loadVoiceDiag().then(setLines);
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Diagnóstico do microfone</Text>
      <Text style={styles.help}>
        As últimas vezes que o A.RION ouviu: o ruído do ambiente, o pico da sua voz, se ele percebeu a fala e o que o
        Whisper entendeu. Fica só neste celular.
      </Text>
      {lines.length ? (
        lines.map((l, i) => (
          <Text key={`${i}-${l}`} style={styles.line} selectable>
            {l}
          </Text>
        ))
      ) : (
        <Text style={styles.help}>Nada ainda: use o 🎤 ou o modo conversa e volte aqui.</Text>
      )}
      <View style={styles.row}>
        <AnimatedButton variant="outline" onPress={refresh} style={styles.button}>
          {() => <Text style={styles.buttonText}>Atualizar</Text>}
        </AnimatedButton>
        <AnimatedButton
          variant="outline"
          onPress={() => {
            void clearVoiceDiag().then(refresh);
          }}
          style={styles.button}
        >
          {() => <Text style={styles.buttonText}>Limpar</Text>}
        </AnimatedButton>
      </View>
    </View>
  );
}

function makeStyles(c: Palette) {
  return StyleSheet.create({
    wrap: { gap: 8 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600' },
    help: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, lineHeight: 18 },
    line: {
      fontFamily: Platform.select({ android: 'monospace', default: 'monospace' }),
      color: c.ink,
      fontSize: 11.5,
      lineHeight: 16,
    },
    row: { flexDirection: 'row', gap: 8, marginTop: 4 },
    button: { borderRadius: 10, height: 40, paddingHorizontal: 14 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14 },
  });
}
