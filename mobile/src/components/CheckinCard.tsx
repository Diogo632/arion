// Check-in da noite: "Como foi o seu dia?" com 5 carinhas (de péssimo a ótimo), uma nota opcional e as tarefas de hoje
// que ficaram sem resposta, para marcar ali mesmo. Aparece às 22h (ou ao tocar no aviso do celular); "Agora não" só
// esconde até amanhã.
import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

import type { TaskDay } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

const FACES = [
  { humor: 1, emoji: '😫', label: 'Péssimo' },
  { humor: 2, emoji: '😕', label: 'Ruim' },
  { humor: 3, emoji: '😐', label: 'Normal' },
  { humor: 4, emoji: '🙂', label: 'Bom' },
  { humor: 5, emoji: '😄', label: 'Ótimo' },
];

export function CheckinCard({
  name,
  pending,
  onSave,
  onTask,
  onLater,
}: {
  name: string;
  pending: TaskDay[]; // tarefas de hoje sem resposta
  onSave: (humor: number, nota: string) => Promise<void>;
  onTask: (t: TaskDay, status: 'feito' | 'nao_deu') => Promise<void>;
  onLater: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [humor, setHumor] = useState<number | null>(null);
  const [nota, setNota] = useState('');
  const [saving, setSaving] = useState(false);
  const [answered, setAnswered] = useState<Record<string, 'feito' | 'nao_deu'>>({});

  async function save() {
    if (!humor) return;
    setSaving(true);
    try {
      await onSave(humor, nota.trim());
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.backdrop} pointerEvents="box-none">
      <FadeIn from="scale" style={styles.card}>
        <View style={styles.head}>
          <Feather name="moon" size={17} color={colors.accentText} />
          <Text style={styles.title}>Como foi o seu dia{name.trim() ? `, ${name.trim()}` : ''}?</Text>
        </View>
        <View style={styles.faces}>
          {FACES.map((f) => (
            <AnimatedButton
              key={f.humor}
              variant="outline"
              active={humor === f.humor}
              onPress={() => setHumor(f.humor)}
              style={styles.face}
              accessibilityLabel={`Dia ${f.label.toLowerCase()}`}
            >
              {() => (
                <View style={styles.faceInner}>
                  <Text style={styles.emoji}>{f.emoji}</Text>
                  <Text style={[styles.faceLabel, humor === f.humor && { color: colors.accentText }]}>{f.label}</Text>
                </View>
              )}
            </AnimatedButton>
          ))}
        </View>
        <TextInput
          style={styles.input}
          value={nota}
          onChangeText={setNota}
          placeholder="Quer contar algo do dia? (opcional)"
          placeholderTextColor={colors.faint}
          maxLength={500}
        />
        {pending.length ? (
          <View style={styles.tasks}>
            <Text style={styles.label}>Ficaram sem resposta hoje</Text>
            {pending.map((t) => {
              const done = answered[t.tarefa_id];
              return (
                <View key={t.tarefa_id} style={styles.taskRow}>
                  <Text style={[styles.taskText, done && styles.taskDone]} numberOfLines={1}>
                    {t.hora ? `${t.hora} ` : ''}
                    {t.titulo}
                    {done ? (done === 'feito' ? ' · feito ✓' : ' · não deu') : ''}
                  </Text>
                  {!done ? (
                    <>
                      <AnimatedButton
                        variant="ghost"
                        onPress={() => onTask(t, 'feito').then(() => setAnswered((a) => ({ ...a, [t.tarefa_id]: 'feito' })))}
                        style={styles.icon}
                        accessibilityLabel={`${t.titulo}: feito`}
                      >
                        {(h) => <Feather name="check" size={16} color={h ? colors.ok : colors.muted} />}
                      </AnimatedButton>
                      <AnimatedButton
                        variant="ghost"
                        onPress={() => onTask(t, 'nao_deu').then(() => setAnswered((a) => ({ ...a, [t.tarefa_id]: 'nao_deu' })))}
                        style={styles.icon}
                        accessibilityLabel={`${t.titulo}: não deu`}
                      >
                        {(h) => <Feather name="x" size={16} color={h ? colors.danger : colors.muted} />}
                      </AnimatedButton>
                    </>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
        <View style={styles.actions}>
          <AnimatedButton variant="ghost" onPress={onLater} style={styles.button} accessibilityLabel="Agora não">
            {(h) => <Text style={[styles.laterText, h && { color: colors.ink }]}>Agora não</Text>}
          </AnimatedButton>
          <AnimatedButton variant="accent" onPress={save} disabled={!humor || saving} style={styles.button} accessibilityLabel="Salvar check-in">
            {() => (saving ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Text style={styles.saveText}>Salvar</Text>)}
          </AnimatedButton>
        </View>
      </FadeIn>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: { position: 'absolute', left: 12, right: 12, bottom: 16, alignItems: 'center', zIndex: 53 },
    card: {
      width: '100%',
      maxWidth: 520,
      padding: 18,
      gap: 12,
      borderRadius: 22,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.lineStrong,
      boxShadow: c.cardShadow,
    },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 17, fontWeight: '700' },
    faces: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' },
    face: { width: 56, height: 62, borderRadius: 14 },
    faceInner: { alignItems: 'center', gap: 2 },
    emoji: { fontSize: 24 },
    faceLabel: { fontFamily: fonts.sans, color: c.muted, fontSize: 11 },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 14.5,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    tasks: { gap: 4 },
    label: { fontFamily: fonts.sans, color: c.faint, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
    taskRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    taskText: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14 },
    taskDone: { color: c.muted },
    icon: { width: 32, height: 32, borderRadius: 9 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    button: { height: 40, borderRadius: 12, paddingHorizontal: 16 },
    laterText: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, fontWeight: '600' },
    saveText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 14, fontWeight: '700' },
  });
