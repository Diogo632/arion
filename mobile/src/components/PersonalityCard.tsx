// Personalidade do A.RION (Configurações): como chamar você, tom, tamanho das respostas, sua cidade e instruções.
import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type Profile, type Size, type Tone } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';

export type PersonalityControl = { load: () => Promise<Profile>; save: (p: Partial<Profile>) => Promise<Profile> };

const TONES: { id: Tone; label: string; icon: keyof typeof Feather.glyphMap }[] = [
  { id: 'amigavel', label: 'Amigável', icon: 'smile' },
  { id: 'direto', label: 'Direto', icon: 'zap' },
  { id: 'divertido', label: 'Divertido', icon: 'sun' },
  { id: 'formal', label: 'Formal', icon: 'briefcase' },
];
const SIZES: { id: Size; label: string }[] = [
  { id: 'auto', label: 'Automático' },
  { id: 'curta', label: 'Curtas' },
  { id: 'media', label: 'Médias' },
  { id: 'longa', label: 'Detalhadas' },
];

export function PersonalityCard({ control }: { control: PersonalityControl }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    control
      .load()
      .then((p) => alive && setProfile(p))
      .catch((e) => alive && setStatus({ text: e instanceof ApiError ? e.message : 'Não consegui carregar.', ok: false }));
    return () => {
      alive = false;
    };
  }, [control]);

  const set = (changes: Partial<Profile>) => {
    setProfile((p) => (p ? { ...p, ...changes } : p));
    setStatus(null);
  };

  async function save() {
    if (!profile) return;
    setSaving(true);
    try {
      setProfile(await control.save(profile));
      setStatus({ text: 'Salvo! Vale a partir da próxima mensagem.', ok: true });
    } catch (e) {
      setStatus({ text: e instanceof ApiError ? e.message : 'Não consegui salvar.', ok: false });
    } finally {
      setSaving(false);
    }
  }

  const input = (name: string) => [styles.input, focused === name && styles.inputFocused];
  const focus = (name: string) => ({ onFocus: () => setFocused(name), onBlur: () => setFocused(null) });

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Personalidade do A.RION</Text>
      {!profile && !status ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}
      {profile ? (
        <>
          <Text style={styles.label}>Como ele te chama</Text>
          <TextInput
            style={input('nome')}
            {...focus('nome')}
            value={profile.como_chamar}
            onChangeText={(v) => set({ como_chamar: v })}
            placeholder="Seu nome ou apelido"
            placeholderTextColor={colors.faint}
          />

          <Text style={styles.label}>Tom</Text>
          <View style={styles.chips}>
            {TONES.map((t) => (
              <AnimatedButton
                key={t.id}
                variant="outline"
                active={profile.tom === t.id}
                onPress={() => set({ tom: t.id })}
                style={styles.chip}
                accessibilityLabel={`Tom ${t.label}`}
              >
                {() => (
                  <>
                    <Feather name={t.icon} size={14} color={profile.tom === t.id ? colors.accentText : colors.muted} />
                    <Text style={[styles.chipText, profile.tom === t.id && styles.chipTextActive]}>{t.label}</Text>
                  </>
                )}
              </AnimatedButton>
            ))}
          </View>

          <Text style={styles.label}>Tamanho das respostas</Text>
          <View style={styles.chips}>
            {SIZES.map((s) => (
              <AnimatedButton
                key={s.id}
                variant="outline"
                active={profile.tamanho === s.id}
                onPress={() => set({ tamanho: s.id })}
                style={styles.chip}
                accessibilityLabel={`Respostas ${s.label}`}
              >
                {() => <Text style={[styles.chipText, profile.tamanho === s.id && styles.chipTextActive]}>{s.label}</Text>}
              </AnimatedButton>
            ))}
          </View>
          <Text style={styles.help}>Automático segue o que ele aprendeu com o seu 👍/👎.</Text>

          <Text style={styles.label}>Sua cidade</Text>
          <TextInput
            style={input('cidade')}
            {...focus('cidade')}
            value={profile.cidade}
            onChangeText={(v) => set({ cidade: v })}
            placeholder="Ex.: Porto Alegre, RS"
            placeholderTextColor={colors.faint}
          />
          <Text style={styles.help}>Usada no clima (“vai chover amanhã?”) e no resumo do dia.</Text>

          <Text style={styles.label}>Instruções para ele seguir sempre</Text>
          <TextInput
            style={[...input('instrucoes'), styles.textArea]}
            {...focus('instrucoes')}
            value={profile.instrucoes}
            onChangeText={(v) => set({ instrucoes: v })}
            placeholder="Ex.: Me explique as coisas com exemplos práticos. Use reais (R$) nos preços."
            placeholderTextColor={colors.faint}
            multiline
            maxLength={2000}
          />

          <AnimatedButton variant="accent" onPress={save} disabled={saving} style={styles.button} accessibilityLabel="Salvar personalidade">
            {() => (saving ? <ActivityIndicator color={colors.onAccent} /> : <Text style={styles.buttonText}>Salvar</Text>)}
          </AnimatedButton>
        </>
      ) : null}
      {status ? <Text style={[styles.status, !status.ok && { color: colors.danger }]}>{status.text}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 8 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600', marginBottom: 2 },
    loading: { alignSelf: 'flex-start', marginVertical: 6 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 4 },
    help: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, lineHeight: 18 },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      fontSize: 15,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    inputFocused: { borderColor: c.accentLine },
    textArea: { minHeight: 90, textAlignVertical: 'top', lineHeight: 21 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { height: 34, borderRadius: 17, paddingHorizontal: 14, gap: 6 },
    chipText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5 },
    chipTextActive: { color: c.accentText, fontWeight: '600' },
    button: { borderRadius: 10, height: 42, marginTop: 6 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 15, fontWeight: '600' },
    status: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5 },
  });
