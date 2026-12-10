// Modo conversa: no lugar da caixa de mensagem aparece um painel com o orbe do A.RION.
// O orbe mostra o que está acontecendo: ondas lentas (pode falar), ondas rápidas (ouvindo você),
// um anel girando (entendendo/pensando) e a marca "falando" no ritmo da voz.
// Tocar no orbe faz a ação do momento: enviar agora, parar a resposta ou interromper a fala.
import Feather from '@expo/vector-icons/Feather';
import { useEffect } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { fonts, nativeDriver, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';
import { Mark } from './Mark';

export type ConvoPhase = 'starting' | 'listening' | 'hearing' | 'transcribing' | 'thinking' | 'speaking';

const ORB = 76;

function useLoop(active: boolean, duration: number, easing = Easing.out(Easing.quad)) {
  const t = useAnimatedValue(0);
  useEffect(() => {
    t.setValue(0);
    if (!active) return;
    const loop = Animated.loop(Animated.timing(t, { toValue: 1, duration, easing, useNativeDriver: nativeDriver }));
    loop.start();
    return () => loop.stop();
  }, [active, duration, easing, t]);
  return t;
}

function Orb({ phase }: { phase: ConvoPhase }) {
  const { colors } = useTheme();
  const waves = phase === 'listening' || phase === 'hearing' || phase === 'speaking';
  const busy = phase === 'transcribing' || phase === 'thinking' || phase === 'starting';
  const waveSpeed = phase === 'hearing' ? 700 : phase === 'speaking' ? 1000 : 1700;
  const wave1 = useLoop(waves, waveSpeed);
  const wave2 = useLoop(waves, waveSpeed * 1.35);
  const spin = useLoop(busy, 1100, Easing.linear);
  const talk = useLoop(phase === 'speaking', 420, Easing.inOut(Easing.sin));

  const reach = phase === 'hearing' ? 1.9 : phase === 'speaking' ? 1.6 : 1.45;
  const ring = (t: Animated.Value) => ({
    opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] }),
    transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [1, reach] }) }],
  });
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const bounce = talk.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.1, 1] });

  return (
    <View style={styles.orb}>
      {waves ? (
        <>
          <Animated.View pointerEvents="none" style={[styles.wave, { borderColor: colors.ink }, ring(wave1)]} />
          <Animated.View pointerEvents="none" style={[styles.wave, { borderColor: colors.ink }, ring(wave2)]} />
        </>
      ) : null}
      {busy ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.spinner, { borderTopColor: colors.ink, borderRightColor: colors.ink, transform: [{ rotate }] }]}
        />
      ) : null}
      <Animated.View style={{ transform: [{ scale: bounce }] }}>
        <Mark size={44} breathe={phase === 'listening'} />
      </Animated.View>
    </View>
  );
}

const LABELS: Record<ConvoPhase, string> = {
  starting: 'Abrindo o microfone…',
  listening: 'Pode falar…',
  hearing: 'Ouvindo você…',
  transcribing: 'Entendendo…',
  thinking: 'Pensando…',
  speaking: 'Falando…',
};

const ORB_ACTIONS: Partial<Record<ConvoPhase, string>> = {
  hearing: 'Enviar agora',
  thinking: 'Parar a resposta',
  speaking: 'Interromper e falar',
};

export function ConversationPanel({
  phase,
  status,
  heard,
  onOrb,
  onEnd,
}: {
  phase: ConvoPhase;
  status?: string; // o que o A.RION está fazendo (pesquisando, lendo…)
  heard?: string; // o que ele entendeu da sua última fala
  onOrb: () => void;
  onEnd: () => void;
}) {
  const { colors } = useTheme();
  const styles2 = useStyles(makeStyles);
  const { width } = useWindowDimensions();
  const compact = width < 560; // celular ou janela estreita: botão Encerrar só com o X
  const label = phase === 'thinking' && status ? status : LABELS[phase];
  const action = ORB_ACTIONS[phase];

  return (
    <FadeIn from="scale" style={styles2.card}>
      <Pressable
        onPress={onOrb}
        disabled={!action}
        accessibilityRole="button"
        accessibilityLabel={action ?? LABELS[phase]}
        style={[styles2.orbPress, action ? styles2.clickable : null]}
      >
        <Orb phase={phase} />
      </Pressable>
      <View style={styles2.texts}>
        <FadeIn key={label} from="left">
          <Text style={styles2.label} numberOfLines={2}>
            {label}
          </Text>
        </FadeIn>
        {heard ? (
          <Text style={styles2.heard} numberOfLines={2}>
            Você: “{heard}”
          </Text>
        ) : null}
        <Text style={styles2.tip} numberOfLines={2}>
          {phase === 'speaking'
            ? 'Fale por cima ou toque no A para interromper. '
            : action
              ? `Toque no A para ${action.toLowerCase()}. `
              : ''}
          Diga “tchau” ou aperte Esc para encerrar.
        </Text>
      </View>
      <AnimatedButton
        variant="outline"
        onPress={onEnd}
        style={[styles2.end, compact && styles2.endCompact]}
        accessibilityLabel="Encerrar modo conversa"
      >
        {(hovered) => (
          <>
            <Feather name="x" size={16} color={hovered ? colors.ink : colors.muted} />
            {compact ? null : <Text style={styles2.endText}>Encerrar</Text>}
          </>
        )}
      </AnimatedButton>
    </FadeIn>
  );
}

const styles = StyleSheet.create({
  orb: { width: ORB, height: ORB, alignItems: 'center', justifyContent: 'center' },
  wave: { position: 'absolute', width: 52, height: 52, borderRadius: 18, borderWidth: 2 },
  spinner: {
    position: 'absolute',
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 2.5,
    borderColor: 'transparent',
  },
});

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.lineStrong,
      borderRadius: 22,
      paddingVertical: 14,
      paddingLeft: 12,
      paddingRight: 14,
      shadowColor: c.shadow,
      shadowOpacity: 0.12,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 4 },
      elevation: 2,
    },
    orbPress: { borderRadius: ORB / 2 },
    clickable: { cursor: 'pointer' },
    texts: { flex: 1, minWidth: 0, gap: 3 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 16.5, fontWeight: '600' },
    heard: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, fontStyle: 'italic' },
    tip: { fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    end: { height: 36, borderRadius: 10, paddingHorizontal: 12, gap: 6 },
    endCompact: { width: 36, paddingHorizontal: 0, alignSelf: 'flex-start' },
    endText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
  });
