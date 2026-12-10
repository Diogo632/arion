// Criar ou editar um projeto: nome e instruções que o A.RION segue em todas as conversas dele.
import { useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type Project } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export function ProjectDialog({
  project,
  onSave,
  onClose,
}: {
  project: Project | null; // null = projeto novo
  onSave: (name: string, instructions: string) => Promise<void>;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [name, setName] = useState(project?.nome ?? '');
  const [instructions, setInstructions] = useState(project?.instrucoes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState<'name' | 'text' | null>(null);

  async function save() {
    if (!name.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave(name.trim(), instructions.trim());
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui salvar o projeto.');
      setSaving(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <FadeIn from="scale" style={styles.card}>
          <Text style={styles.title}>{project ? 'Projeto' : 'Novo projeto'}</Text>
          <Text style={styles.hint}>
            Um projeto agrupa conversas sobre o mesmo assunto. As instruções valem para todas as conversas dele.
          </Text>
          <Text style={styles.label}>Nome</Text>
          <TextInput
            style={[styles.input, focused === 'name' && styles.focused]}
            onFocus={() => setFocused('name')}
            onBlur={() => setFocused(null)}
            value={name}
            onChangeText={setName}
            placeholder="Ex.: Reforma do apartamento"
            placeholderTextColor={colors.faint}
            maxLength={60}
            autoFocus
          />
          <Text style={styles.label}>Instruções (opcional)</Text>
          <TextInput
            style={[styles.input, styles.textArea, focused === 'text' && styles.focused]}
            onFocus={() => setFocused('text')}
            onBlur={() => setFocused(null)}
            value={instructions}
            onChangeText={setInstructions}
            placeholder="Ex.: Os preços são em reais. O apartamento tem 68 m². Compare sempre pelo menos 3 lojas."
            placeholderTextColor={colors.faint}
            multiline
            maxLength={4000}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.buttons}>
            <AnimatedButton variant="ghost" onPress={onClose} style={styles.button} accessibilityLabel="Cancelar">
              {() => <Text style={styles.buttonText}>Cancelar</Text>}
            </AnimatedButton>
            <AnimatedButton variant="accent" onPress={save} disabled={!name.trim() || saving} style={styles.button} accessibilityLabel="Salvar projeto">
              {() => (saving ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Text style={[styles.buttonText, { color: colors.onAccent }]}>Salvar</Text>)}
            </AnimatedButton>
          </View>
        </FadeIn>
      </View>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: c.backdrop, alignItems: 'center', justifyContent: 'center', padding: 20 },
    card: { width: '100%', maxWidth: 480, backgroundColor: c.surface, borderRadius: 18, padding: 20, gap: 8, borderWidth: 1, borderColor: c.line },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 17, fontWeight: '600' },
    hint: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, lineHeight: 20, marginBottom: 4 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 4 },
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
    textArea: { minHeight: 120, textAlignVertical: 'top', lineHeight: 21 },
    focused: { borderColor: c.accentLine },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
    button: { height: 38, borderRadius: 10, paddingHorizontal: 18, minWidth: 92 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600' },
  });
