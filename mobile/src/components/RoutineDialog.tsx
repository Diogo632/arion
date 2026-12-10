// Criar ou editar uma rotina: nome, o que fazer (com detalhes), quando (dias e horário, ou a cada N horas),
// projeto (opcional) e ligada/desligada.
import { useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { ApiError, type Project, type RoutineInput, type RoutineView } from '../api';
import { describeAgenda, type Agenda } from '../brain/routines';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

const DAYS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const ALL = [0, 1, 2, 3, 4, 5, 6];

function preview(agenda: Partial<Agenda>): string {
  try {
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(agenda.hora ?? '')) return '';
    if (!agenda.dias?.length) return '';
    if (agenda.tipo === 'intervalo' && !(Number(agenda.horas) >= 1 && Number(agenda.horas) <= 12)) return '';
    return describeAgenda({ tipo: agenda.tipo ?? 'dias', hora: agenda.hora!, dias: agenda.dias, horas: Number(agenda.horas) || undefined });
  } catch {
    return '';
  }
}

export function RoutineDialog({
  routine,
  projects,
  onSave,
  onDelete,
  onClose,
}: {
  routine: RoutineView | null; // null = rotina nova
  projects: Project[];
  onSave: (r: RoutineInput, id?: string) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [nome, setNome] = useState(routine?.nome ?? '');
  const [instrucoes, setInstrucoes] = useState(routine?.instrucoes ?? '');
  const [tipo, setTipo] = useState<Agenda['tipo']>(routine?.agenda.tipo ?? 'dias');
  const [hora, setHora] = useState(routine?.agenda.hora ?? '16:00');
  const [dias, setDias] = useState<number[]>(routine?.agenda.dias ?? ALL);
  const [horas, setHoras] = useState(String(routine?.agenda.horas ?? 2));
  const [projeto, setProjeto] = useState<string | null>(routine?.projeto ?? null);
  const [ativa, setAtiva] = useState(routine?.ativa ?? true);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState<string | null>(null);

  const agenda: Agenda = { tipo, hora: hora.trim(), dias, ...(tipo === 'intervalo' ? { horas: Number(horas) } : {}) };
  const when = preview(agenda);
  const ready = !!nome.trim() && instrucoes.trim().length >= 5 && !!when && !saving;

  async function save() {
    if (!ready) return;
    setSaving(true);
    setError('');
    try {
      await onSave({ nome: nome.trim(), instrucoes: instrucoes.trim(), agenda, projeto, ativa }, routine?.id);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui salvar a rotina.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!routine || !onDelete) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    try {
      await onDelete(routine.id);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui apagar a rotina.');
      setSaving(false);
    }
  }

  const input = (key: string) => [styles.input, focused === key && styles.focused];
  const focus = (key: string) => ({ onFocus: () => setFocused(key), onBlur: () => setFocused(null) });
  const chip = (label: string, active: boolean, onPress: () => void, a11y: string, key?: string) => (
    <AnimatedButton key={key ?? label} variant="outline" active={active} onPress={onPress} style={styles.chip} accessibilityLabel={a11y}>
      {() => <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>}
    </AnimatedButton>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <FadeIn from="scale" style={styles.card}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Text style={styles.title}>{routine ? 'Rotina' : 'Nova rotina'}</Text>
            <Text style={styles.hint}>
              O A.RION faz isto sozinho nos horários marcados: no PC (com o navegador) se ele estiver ligado; se não, no celular. O
              resultado vai para uma nota no Obsidian, para o resumo do dia e chega como aviso.
            </Text>

            <Text style={styles.label}>Nome</Text>
            <TextInput style={input('nome')} {...focus('nome')} value={nome} onChangeText={setNome} placeholder="Ex.: Preço do notebook" placeholderTextColor={colors.faint} maxLength={80} />

            <Text style={styles.label}>O que fazer</Text>
            <TextInput
              style={[input('instr'), styles.textArea]}
              {...focus('instr')}
              value={instrucoes}
              onChangeText={setInstrucoes}
              placeholder="Ex.: Entre em kabum.com.br, pesquise o notebook X e me diga o menor preço e se baixou desde a última vez."
              placeholderTextColor={colors.faint}
              multiline
              maxLength={4000}
            />

            <Text style={styles.label}>Quando</Text>
            <View style={styles.row}>
              {chip('Num horário', tipo === 'dias', () => setTipo('dias'), 'Rodar num horário')}
              {chip('A cada N horas', tipo === 'intervalo', () => setTipo('intervalo'), 'Rodar a cada algumas horas')}
            </View>
            <View style={styles.row}>
              <View style={styles.field}>
                <Text style={styles.small}>{tipo === 'intervalo' ? 'A partir das' : 'Horário'}</Text>
                <TextInput style={[input('hora'), styles.short]} {...focus('hora')} value={hora} onChangeText={setHora} placeholder="16:00" placeholderTextColor={colors.faint} maxLength={5} keyboardType="numbers-and-punctuation" />
              </View>
              {tipo === 'intervalo' ? (
                <View style={styles.field}>
                  <Text style={styles.small}>A cada (horas)</Text>
                  <TextInput style={[input('horas'), styles.short]} {...focus('horas')} value={horas} onChangeText={setHoras} placeholder="2" placeholderTextColor={colors.faint} maxLength={2} keyboardType="number-pad" />
                </View>
              ) : null}
            </View>
            <Text style={styles.small}>Dias</Text>
            <View style={styles.row}>
              {DAYS.map((d, i) =>
                chip(d, dias.includes(i), () => setDias((list) => (list.includes(i) ? list.filter((x) => x !== i) : [...list, i].sort())), `${dias.includes(i) ? 'Tirar' : 'Incluir'} ${DAY_NAMES[i]}`, `d${i}`),
              )}
            </View>
            <View style={styles.row}>
              {chip('Todo dia', dias.length === 7, () => setDias(ALL), 'Todos os dias')}
              {chip('Seg a sex', dias.join() === '1,2,3,4,5', () => setDias([1, 2, 3, 4, 5]), 'Segunda a sexta')}
            </View>
            <Text style={[styles.preview, !when && styles.previewBad]}>{when ? `Vai rodar ${when}.` : 'Confira o horário (HH:MM), os dias e o intervalo (1 a 12 h).'}</Text>

            {projects.length ? (
              <>
                <Text style={styles.label}>Projeto (opcional)</Text>
                <View style={styles.row}>
                  {chip('Nenhum', !projeto, () => setProjeto(null), 'Sem projeto')}
                  {projects.map((p) => chip(p.nome, projeto === p.nome, () => setProjeto(p.nome), `Projeto ${p.nome}`, `p-${p.nome}`))}
                </View>
              </>
            ) : null}

            <View style={styles.switchRow}>
              <Text style={styles.label}>Ligada</Text>
              <Switch value={ativa} onValueChange={setAtiva} trackColor={{ true: colors.accentLine, false: colors.line }} thumbColor={ativa ? colors.accentText : colors.faint} />
            </View>

            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.buttons}>
              {routine && onDelete ? (
                <AnimatedButton variant="ghost" onPress={remove} disabled={saving} style={[styles.button, styles.deleteButton]} accessibilityLabel="Apagar rotina">
                  {() => <Text style={[styles.buttonText, { color: colors.danger }]}>{confirmDelete ? 'Confirmar' : 'Apagar'}</Text>}
                </AnimatedButton>
              ) : null}
              <View style={styles.flex} />
              <AnimatedButton variant="ghost" onPress={onClose} style={styles.button} accessibilityLabel="Cancelar">
                {() => <Text style={styles.buttonText}>Cancelar</Text>}
              </AnimatedButton>
              <AnimatedButton variant="accent" onPress={save} disabled={!ready} style={styles.button} accessibilityLabel="Salvar rotina">
                {() => (saving ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Text style={[styles.buttonText, { color: colors.onAccent }]}>Salvar</Text>)}
              </AnimatedButton>
            </View>
          </ScrollView>
        </FadeIn>
      </View>
    </Modal>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: c.backdrop, alignItems: 'center', justifyContent: 'center', padding: 16 },
    card: { width: '100%', maxWidth: 520, maxHeight: '92%', backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.line, overflow: 'hidden' },
    content: { padding: 20, gap: 8 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 17, fontWeight: '600' },
    hint: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, lineHeight: 19, marginBottom: 4 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 6 },
    small: { fontFamily: fonts.sans, color: c.muted, fontSize: 12, marginBottom: 4 },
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
    textArea: { minHeight: 110, textAlignVertical: 'top', lineHeight: 21 },
    short: { width: 96, textAlign: 'center' },
    focused: { borderColor: c.accentLine },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'flex-end' },
    field: { gap: 0 },
    chip: { height: 34, borderRadius: 17, paddingHorizontal: 12, minWidth: 34 },
    chipText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5 },
    chipTextActive: { color: c.accentText, fontWeight: '600' },
    preview: { fontFamily: fonts.sans, color: c.accentText, fontSize: 13, marginTop: 2 },
    previewBad: { color: c.danger },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    buttons: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
    flex: { flex: 1 },
    button: { height: 38, borderRadius: 10, paddingHorizontal: 16, minWidth: 84 },
    deleteButton: { paddingHorizontal: 10, minWidth: 0 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600' },
  });
