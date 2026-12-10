// Botões de opção que o A.RION oferece (como no Claude): aparecem um depois do outro, mudam de fundo ao
// passar o mouse e, depois de escolhidos, a escolha fica destacada (borda preta no claro, clara no escuro) e as outras se apagam.
import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export type OptionSet = { pergunta: string; opcoes: string[]; multipla: boolean };

export function OptionChips({
  options,
  answered,
  disabled,
  onChoose,
  centered = false,
}: {
  options: OptionSet;
  answered?: string[];
  disabled?: boolean;
  onChoose: (choices: string[]) => void;
  centered?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [selected, setSelected] = useState<string[]>([]);
  const done = answered !== undefined;

  function press(option: string) {
    if (done || disabled) return;
    if (!options.multipla) {
      onChoose([option]);
      return;
    }
    setSelected((s) => (s.includes(option) ? s.filter((o) => o !== option) : [...s, option]));
  }

  return (
    <View style={[styles.wrap, centered && styles.centered]}>
      {options.pergunta ? (
        <FadeIn>
          <Text style={styles.question}>{options.pergunta}</Text>
        </FadeIn>
      ) : null}
      <View style={[styles.chips, centered && styles.chipsCentered]}>
        {options.opcoes.map((option, i) => {
          const chosen = done ? answered.includes(option) : selected.includes(option);
          return (
            <FadeIn key={option} delay={70 * i} style={done && !chosen ? styles.faded : undefined}>
              <AnimatedButton
                onPress={() => press(option)}
                disabled={(done && !chosen) || disabled}
                active={chosen}
                style={styles.chip}
                accessibilityLabel={option}
              >
                {(hovered) => (
                  <>
                    <Feather
                      name={options.multipla ? (chosen ? 'check-square' : 'square') : chosen ? 'check' : 'corner-down-right'}
                      size={14}
                      color={chosen || hovered ? colors.accentText : colors.faint}
                    />
                    <Text style={[styles.chipText, chosen && styles.chipTextChosen]}>{option}</Text>
                  </>
                )}
              </AnimatedButton>
            </FadeIn>
          );
        })}
      </View>
      {options.multipla && !done && selected.length > 0 ? (
        <FadeIn from="scale" style={styles.confirmWrap}>
          <AnimatedButton variant="accent" onPress={() => onChoose(selected)} style={styles.confirm} disabled={disabled}>
            {() => (
              <>
                <Text style={styles.confirmText}>Enviar {selected.length === 1 ? 'escolha' : `${selected.length} escolhas`}</Text>
                <Feather name="arrow-right" size={15} color={colors.onAccent} />
              </>
            )}
          </AnimatedButton>
        </FadeIn>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 8 },
    centered: { alignItems: 'center' },
    question: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, fontWeight: '600' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chipsCentered: { justifyContent: 'center' },
    chip: { borderRadius: 99, paddingHorizontal: 14, paddingVertical: 9, gap: 8 },
    chipText: { fontFamily: fonts.sans, fontSize: 14, color: c.ink },
    chipTextChosen: { color: c.accentText, fontWeight: '600' },
    faded: { opacity: 0.4 },
    confirmWrap: { alignSelf: 'flex-start' },
    confirm: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, gap: 8 },
    confirmText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 14, fontWeight: '600' },
  });
