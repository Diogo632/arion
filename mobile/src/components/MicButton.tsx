// Botão de microfone: parado é um contorno; ouvindo fica preto com um anel que pulsa (mais rápido quando
// percebe sua voz); transcrevendo mostra um indicador girando.
import Feather from '@expo/vector-icons/Feather';
import { useEffect } from 'react';
import { ActivityIndicator, Animated, Easing, StyleSheet, View } from 'react-native';

import { nativeDriver } from '../theme';
import { useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';
import { AnimatedButton } from './AnimatedButton';

export type MicState = 'idle' | 'starting' | 'listening' | 'hearing' | 'transcribing';

export function MicButton({ state, onPress, disabled }: { state: MicState; onPress: () => void; disabled?: boolean }) {
  const { colors } = useTheme();
  const pulse = useAnimatedValue(0);
  const live = state === 'listening' || state === 'hearing';
  const working = state === 'starting' || state === 'transcribing';

  useEffect(() => {
    if (!live) {
      pulse.setValue(0);
      return;
    }
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: state === 'hearing' ? 650 : 1300,
        easing: Easing.out(Easing.quad),
        useNativeDriver: nativeDriver,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [live, state, pulse]);

  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, state === 'hearing' ? 1.75 : 1.5] });
  const opacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });
  const label =
    state === 'transcribing'
      ? 'Transcrevendo'
      : live
        ? 'Parar de ouvir e enviar'
        : 'Falar com o A.RION';

  return (
    <View style={styles.wrap}>
      {live ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.ring, { backgroundColor: colors.accent, opacity, transform: [{ scale }] }]}
        />
      ) : null}
      <AnimatedButton
        variant={live ? 'accent' : 'outline'}
        onPress={onPress}
        disabled={disabled || working}
        style={styles.button}
        accessibilityLabel={label}
      >
        {(hovered) =>
          working ? (
            <ActivityIndicator size="small" color={colors.muted} />
          ) : (
            <Feather name="mic" size={17} color={live ? colors.onAccent : hovered ? colors.ink : colors.muted} />
          )
        }
      </AnimatedButton>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 34, height: 34, borderRadius: 10 },
  button: { width: 34, height: 34, borderRadius: 10 },
});
