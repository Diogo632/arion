// Valor animado estável entre renderizações. O useAnimatedValue do React Native não existe no
// react-native-web (testado: tela em branco no navegador), então usamos esta versão em todas as plataformas.
import { useState } from 'react';
import { Animated } from 'react-native';

export function useAnimatedValue(initial: number): Animated.Value {
  const [value] = useState(() => new Animated.Value(initial));
  return value;
}
