// "A.RION está pensando": a marca do A.RION pulsa e três pontos ondulam ao lado.
import { useEffect } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import { fonts, nativeDriver } from '../theme';
import { useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';
import { FadeIn } from './FadeIn';
import { Mark } from './Mark';

function Dot({ delay, color }: { delay: number; color: string }) {
  const y = useAnimatedValue(0);
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(y, { toValue: -4, duration: 240, useNativeDriver: nativeDriver }),
        Animated.timing(y, { toValue: 0, duration: 240, useNativeDriver: nativeDriver }),
        Animated.delay(420 - delay),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [delay, y]);
  return <Animated.View style={[styles.dot, { backgroundColor: color, transform: [{ translateY: y }] }]} />;
}

export function Dots() {
  const { colors } = useTheme();
  return (
    <View style={styles.dots}>
      <Dot delay={0} color={colors.accentText} />
      <Dot delay={140} color={colors.accentText} />
      <Dot delay={280} color={colors.accentText} />
    </View>
  );
}

export function ThinkingDots({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <FadeIn style={styles.row}>
      <Mark size={26} pulse />
      <Text style={[styles.label, { color: colors.muted }]} numberOfLines={1}>
        {label}
      </Text>
      <View style={styles.dots}>
        <Dot delay={0} color={colors.accentText} />
        <Dot delay={140} color={colors.accentText} />
        <Dot delay={280} color={colors.accentText} />
      </View>
    </FadeIn>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  label: { fontFamily: fonts.sans, fontSize: 14 },
  dots: { flexDirection: 'row', gap: 4, paddingTop: 4 },
  dot: { width: 5, height: 5, borderRadius: 3 },
});
