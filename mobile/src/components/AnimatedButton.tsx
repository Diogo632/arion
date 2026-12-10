// Botão animado: ao passar o mouse o fundo muda suavemente e o botão sobe um pouco; ao tocar, encolhe.
import { useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import type { Palette } from '../theme';
import { useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';

type Variant = 'outline' | 'accent' | 'ghost';

function palette(c: Palette, variant: Variant) {
  switch (variant) {
    case 'accent':
      return { bg: [c.accent, c.accentHover], border: [c.accentEdge, c.accentEdgeHover], activeBg: c.accentHover, activeBorder: c.accentEdgeHover };
    case 'ghost':
      return { bg: [c.hoverClear, c.hover], border: [c.hoverClear, c.hoverClear], activeBg: c.accentSoft, activeBorder: c.hoverClear };
    default:
      return { bg: [c.surface, c.hoverSolid], border: [c.line, c.lineStrong], activeBg: c.accentSoft, activeBorder: c.accentLine };
  }
}

export function AnimatedButton({
  onPress,
  onLongPress,
  disabled,
  variant = 'outline',
  active = false,
  lift = variant !== 'ghost',
  style,
  accessibilityLabel,
  children,
}: {
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  variant?: Variant;
  active?: boolean; // selecionado (opção escolhida, conversa aberta)
  lift?: boolean; // sobe um pouco ao passar o mouse
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  children: (hovered: boolean) => ReactNode;
}) {
  const { colors } = useTheme();
  const hover = useAnimatedValue(0);
  const scale = useAnimatedValue(1);
  const [hovered, setHovered] = useState(false);

  const animateHover = (to: number) =>
    Animated.timing(hover, { toValue: to, duration: 160, useNativeDriver: false }).start();
  const animateScale = (to: number) =>
    Animated.spring(scale, { toValue: to, useNativeDriver: false, speed: 40, bounciness: 8 }).start();

  const p = palette(colors, variant);
  const backgroundColor = active ? p.activeBg : hover.interpolate({ inputRange: [0, 1], outputRange: p.bg });
  const borderColor = active ? p.activeBorder : hover.interpolate({ inputRange: [0, 1], outputRange: p.border });
  const translateY = hover.interpolate({ inputRange: [0, 1], outputRange: [0, lift ? -2 : 0] });

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onHoverIn={() => {
        setHovered(true);
        animateHover(1);
        if (lift) animateScale(1.03);
      }}
      onHoverOut={() => {
        setHovered(false);
        animateHover(0);
        animateScale(1);
      }}
      onPressIn={() => animateScale(0.95)}
      onPressOut={() => animateScale(hovered && lift ? 1.03 : 1)}
      style={styles.pressable}
    >
      <Animated.View
        style={[
          styles.base,
          { backgroundColor, borderColor, transform: [{ translateY }, { scale }] },
          // destaque: gradiente turquesa com um brilho embaixo (mais forte ao passar o mouse)
          variant === 'accent' && !active && { backgroundImage: colors.gradient, boxShadow: hovered && !disabled ? colors.accentGlow : 'none' },
          disabled && styles.disabled,
          style,
        ]}
      >
        {children(hovered && !disabled)}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressable: { cursor: 'pointer' },
  base: { borderWidth: 1, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  disabled: { opacity: 0.4 },
});
