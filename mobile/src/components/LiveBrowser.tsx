// Janelinha "A.RION está navegando": a tela do navegador dele, atualizada a cada passo (abriu, clicou, rolou),
// enquanto a resposta está sendo preparada. Tocar abre em tamanho grande. A imagem anterior fica na tela até a nova
// chegar, para não piscar.
import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { Animated, Easing, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { fonts, nativeDriver, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';
import { FadeIn } from './FadeIn';

export type LiveScreen = { nome: string; url: string; titulo: string };

function host(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
}

export function LiveBrowser({ screen, load, steps }: { screen: LiveScreen; load: (name: string) => Promise<string>; steps: number }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [uri, setUri] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const pulse = useAnimatedValue(0);

  useEffect(() => {
    let alive = true;
    load(screen.nome)
      .then((u) => alive && setUri(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [screen.nome, load]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
        Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: nativeDriver }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const where = screen.url ? host(screen.url) : screen.titulo;
  return (
    <FadeIn from="scale" style={styles.card}>
      <View style={styles.head}>
        <Animated.View style={[styles.dot, { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) }]} />
        <Text style={styles.title} numberOfLines={1}>
          A.RION está navegando{where ? ` · ${where}` : ''}
        </Text>
        <Text style={styles.steps}>{steps === 1 ? '1 passo' : `${steps} passos`}</Text>
      </View>
      <Pressable onPress={() => uri && setOpen(true)} accessibilityLabel="Ver a tela do navegador em tamanho grande" style={styles.frame}>
        {uri ? (
          <Image source={{ uri }} style={styles.image} resizeMode="cover" accessibilityLabel={`Tela de ${where}`} />
        ) : (
          <View style={styles.placeholder}>
            <Feather name="globe" size={22} color={colors.faint} />
          </View>
        )}
      </Pressable>
      {screen.titulo && screen.url ? (
        <Text style={styles.caption} numberOfLines={1}>
          {screen.titulo}
        </Text>
      ) : null}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={[styles.backdrop, { backgroundColor: colors.backdrop }]} onPress={() => setOpen(false)}>
          {uri ? <Image source={{ uri }} style={styles.big} resizeMode="contain" accessibilityLabel={`Tela de ${where}`} /> : null}
          <View style={[styles.close, { backgroundColor: colors.surface }]}>
            <Feather name="x" size={18} color={colors.ink} />
          </View>
        </Pressable>
      </Modal>
    </FadeIn>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: { marginTop: 10, width: '100%', maxWidth: 460, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, overflow: 'hidden' },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
    dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#5ef2d0' },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    steps: { fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    frame: { width: '100%', aspectRatio: 1280 / 900, backgroundColor: c.bg, cursor: 'zoom-in' as 'pointer' },
    image: { width: '100%', height: '100%' },
    placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    caption: { fontFamily: fonts.sans, color: c.muted, fontSize: 12, paddingHorizontal: 12, paddingVertical: 6 },
    backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
    big: { width: '100%', height: '100%' },
    close: { position: 'absolute', top: 20, right: 20, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  });
