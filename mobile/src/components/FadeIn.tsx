// Entrada animada: aparece deslizando e ganhando opacidade (usado nas falas, chips e cartões).
import { useEffect, type ReactNode } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';

import { nativeDriver } from '../theme';
import { useAnimatedValue } from '../useAnimatedValue';

export function FadeIn({
  children,
  enabled = true,
  delay = 0,
  from = 'bottom',
  style,
}: {
  children: ReactNode;
  enabled?: boolean;
  delay?: number;
  from?: 'bottom' | 'left' | 'right' | 'scale';
  style?: StyleProp<ViewStyle>;
}) {
  const progress = useAnimatedValue(enabled ? 0 : 1);

  useEffect(() => {
    if (!enabled) return;
    Animated.spring(progress, {
      toValue: 1,
      delay,
      useNativeDriver: nativeDriver,
      speed: 14,
      bounciness: 6,
    }).start();
  }, [enabled, delay, progress]);

  const offset = progress.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  const transform =
    from === 'left'
      ? [{ translateX: Animated.multiply(offset, -1) }]
      : from === 'right'
        ? [{ translateX: offset }]
        : from === 'scale'
          ? [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }]
          : [{ translateY: offset }];

  return <Animated.View style={[style, { opacity: progress, transform }]}>{children}</Animated.View>;
}
