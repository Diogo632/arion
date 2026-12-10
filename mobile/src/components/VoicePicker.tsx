// Escolha da voz do A.RION (Configurações): cada voz tem um ▶ para ouvir antes de escolher.
// As vozes da Microsoft (Edge) são as mais naturais e precisam de internet; a do Piper roda no PC.
// No celular a prévia toca pelo expo-audio (voice/player.native.ts).
import Feather from '@expo/vector-icons/Feather';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { ApiError, type VoiceInfo, type VoiceOption } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { playClip, type Clip } from '../voice/player';
import { AnimatedButton } from './AnimatedButton';

export type VoiceControl = {
  info: () => Promise<VoiceInfo>;
  choose: (id: string) => Promise<VoiceInfo>;
  preview: (id: string) => Promise<Blob>;
};

export const PREVIEW_TEXT = 'Olá! Eu sou o A.RION. É assim que eu vou conversar com você.';

export function VoicePicker({ control }: { control: VoiceControl }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [options, setOptions] = useState<VoiceOption[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const audioRef = useRef<Clip | null>(null);

  useEffect(() => {
    let alive = true;
    control
      .info()
      .then((info) => {
        if (!alive) return;
        setOptions(info.vozes ?? []);
        setCurrent(info.voz);
      })
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'Não consegui carregar as vozes.'));
    return () => {
      alive = false;
      audioRef.current?.stop();
    };
  }, [control]);

  function stopPreview() {
    audioRef.current?.stop();
    audioRef.current = null;
    setPlaying(null);
  }

  async function preview(id: string) {
    if (playing === id) {
      stopPreview();
      return;
    }
    stopPreview();
    setLoadingPreview(id);
    setError('');
    try {
      const blob = await control.preview(id);
      const clip = playClip(blob);
      audioRef.current = clip;
      setPlaying(id);
      setLoadingPreview(null);
      await clip.done;
      if (audioRef.current === clip) {
        audioRef.current = null;
        setPlaying(null);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui tocar essa voz.');
      setPlaying(null);
    } finally {
      setLoadingPreview(null);
    }
  }

  async function choose(id: string) {
    if (id === current) return;
    const before = current;
    setCurrent(id);
    setError('');
    try {
      const info = await control.choose(id);
      setCurrent(info.voz);
    } catch (e) {
      setCurrent(before);
      setError(e instanceof ApiError ? e.message : 'Não consegui trocar a voz.');
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Voz do A.RION</Text>
      {options === null && !error ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}
      {options?.map((o) => {
        const selected = o.id === current;
        return (
          <View key={o.id} style={styles.row}>
            <View style={styles.optionCell}>
              <AnimatedButton
                variant="outline"
                active={selected}
                onPress={() => choose(o.id)}
                style={styles.option}
                accessibilityLabel={`Usar a voz ${o.nome}`}
              >
                {() => (
                  <>
                    <View style={[styles.radio, selected && { borderColor: colors.accentText }]}>
                      {selected ? <View style={[styles.radioDot, { backgroundColor: colors.accentText }]} /> : null}
                    </View>
                    <View style={styles.optionTexts}>
                      <Text style={[styles.name, selected && styles.nameSelected]}>{o.nome}</Text>
                      <Text style={styles.desc} numberOfLines={1}>
                        {o.descricao}
                      </Text>
                    </View>
                  </>
                )}
              </AnimatedButton>
            </View>
            <AnimatedButton
              variant="outline"
              onPress={() => preview(o.id)}
              style={styles.play}
              accessibilityLabel={playing === o.id ? `Parar a prévia de ${o.nome}` : `Ouvir a voz ${o.nome}`}
            >
              {(hovered) =>
                loadingPreview === o.id ? (
                  <ActivityIndicator size="small" color={colors.muted} />
                ) : (
                  <Feather
                    name={playing === o.id ? 'square' : 'play'}
                    size={15}
                    color={playing === o.id || hovered ? colors.ink : colors.muted}
                  />
                )
              }
            </AnimatedButton>
          </View>
        );
      })}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.help}>
        As vozes da Microsoft são as mais naturais, mas precisam de internet e o texto das respostas passa pela
        Microsoft. Se elas falharem, o A.RION lê com a voz do Piper, que roda no seu PC.
      </Text>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 8 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600', marginBottom: 2 },
    loading: { alignSelf: 'flex-start', marginVertical: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    optionCell: { flex: 1, minWidth: 0 },
    option: { justifyContent: 'flex-start', gap: 12, borderRadius: 12, minHeight: 52, paddingHorizontal: 14 },
    radio: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 2,
      borderColor: c.lineStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    radioDot: { width: 8, height: 8, borderRadius: 4 },
    optionTexts: { flex: 1, minWidth: 0 },
    name: { fontFamily: fonts.sans, color: c.ink, fontSize: 15 },
    nameSelected: { fontWeight: '600', color: c.accentText },
    desc: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    play: { width: 44, height: 44, borderRadius: 12 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    help: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, lineHeight: 19 },
  });
