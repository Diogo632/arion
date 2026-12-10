// Tarefas com cobrança: o dia de hoje (marcar "feito" ou "não deu", com o motivo), as de ontem sem resposta, a
// lista de tarefas (incluir, mudar, pausar e apagar) e o histórico. Também dá para pedir na conversa:
// "me cobra academia às 5h de segunda a sexta", "fiz a academia", "hoje não deu o alemão, cheguei tarde".
import Feather from '@expo/vector-icons/Feather';
import { createElement, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type TaskCheck, type TaskDay, type TaskInput, type TaskView, type TaskWeek } from './api';
import { dayKey } from './brain/tasks';
import type { Brain } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { Robot } from './components/Robot';
import { robotLines, robotReact } from './robotBus';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';

const LETTERS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
type Draft = {
  id?: string;
  titulo: string;
  hora: string;
  repetir: boolean;
  dias: number[];
  data: string;
  notas: string;
  cobrar: boolean;
  ativa: boolean;
};
const emptyDraft = (): Draft => ({
  titulo: '',
  hora: '',
  repetir: true,
  dias: [1, 2, 3, 4, 5],
  data: dayKey(new Date()),
  notas: '',
  cobrar: true,
  ativa: true,
});

/** Pedido do app para abrir a tela já perguntando o motivo do "não deu" (vem do botão da notificação). */
export type AskReason = { tarefa_id: string; dia: string } | null;

export function DayChips({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.chips}>
      {LETTERS.map((l, i) => {
        const on = value.includes(i);
        return (
          <AnimatedButton
            key={i}
            variant={on ? 'accent' : 'outline'}
            onPress={() => onChange(on ? value.filter((d) => d !== i) : [...value, i].sort((a, b) => a - b))}
            style={styles.chip}
            accessibilityLabel={`${on ? 'Tirar' : 'Incluir'} ${DAY_NAMES[i]}`}
          >
            {() => <Text style={[styles.chipText, on && styles.chipTextOn]}>{l}</Text>}
          </AnimatedButton>
        );
      })}
    </View>
  );
}

function WebOrText({
  type,
  value,
  onChange,
  placeholder,
  label,
}: {
  type: 'time' | 'date';
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  if (Platform.OS === 'web') {
    return createElement('input', {
      type,
      value,
      onChange: (e: { target: { value: string } }) => onChange(e.target.value),
      'aria-label': label,
      style: {
        font: 'inherit',
        fontSize: 14,
        padding: '8px 10px',
        borderRadius: 10,
        border: `1px solid ${colors.line}`,
        background: colors.bg,
        color: colors.ink,
        colorScheme: 'light dark',
      },
    });
  }
  return (
    <TextInput
      style={[styles.input, styles.smallInput]}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.faint}
      keyboardType="numbers-and-punctuation"
      accessibilityLabel={label}
    />
  );
}

function DayRow({
  t,
  onCheck,
  onUndo,
  onFocus,
  askReason,
}: {
  t: TaskDay;
  onCheck: (status: 'feito' | 'nao_deu', motivo?: string) => void;
  onUndo: () => void;
  onFocus?: () => void; // abre o modo foco (cronômetro) desta tarefa
  askReason?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [reasonOpen, setReasonOpen] = useState(!!askReason);
  const [reason, setReason] = useState('');
  const done = t.status === 'feito';
  const failed = t.status === 'nao_deu';
  return (
    <View style={[styles.row, done && styles.rowDone, t.atrasada && styles.rowLate]}>
      <View style={styles.rowMain}>
        <Feather
          name={done ? 'check-circle' : failed ? 'x-circle' : t.atrasada ? 'alert-circle' : 'circle'}
          size={18}
          color={done ? colors.accent : failed || t.atrasada ? colors.danger : colors.muted}
        />
        <View style={styles.rowTexts}>
          <Text style={[styles.rowTitle, done && styles.rowTitleDone]}>{t.titulo}</Text>
          <Text style={[styles.rowWhen, t.atrasada && { color: colors.danger }]}>
            {t.hora ?? 'qualquer hora'}
            {t.atrasada ? ' · passou da hora, sem resposta' : ''}
            {failed ? ` · não deu${t.motivo ? `: ${t.motivo}` : ''}` : ''}
            {done ? ' · feito' : ''}
            {(t.sequencia ?? 0) >= 2 ? ` · 🔥 ${t.sequencia} seguidas` : ''}
          </Text>
        </View>
        {t.status === 'pendente' ? (
          <View style={styles.rowButtons}>
            {onFocus ? (
              <AnimatedButton variant="outline" onPress={onFocus} style={styles.small} accessibilityLabel={`Modo foco: ${t.titulo}`}>
                {() => (
                  <>
                    <Feather name="clock" size={14} color={colors.accentText} />
                    <Text style={styles.smallText}>Foco</Text>
                  </>
                )}
              </AnimatedButton>
            ) : null}
            <AnimatedButton
              variant="accent"
              onPress={() => onCheck('feito')}
              style={styles.small}
              accessibilityLabel={`Marcar ${t.titulo} como feito`}
            >
              {() => (
                <>
                  <Feather name="check" size={14} color={colors.onAccent} />
                  <Text style={styles.smallTextOn}>Feito</Text>
                </>
              )}
            </AnimatedButton>
            <AnimatedButton
              variant="outline"
              onPress={() => setReasonOpen((v) => !v)}
              style={styles.small}
              accessibilityLabel={`${t.titulo}: não deu`}
            >
              {() => <Text style={styles.smallText}>Não deu</Text>}
            </AnimatedButton>
          </View>
        ) : (
          <AnimatedButton variant="ghost" onPress={onUndo} style={styles.small} accessibilityLabel={`Desfazer resposta de ${t.titulo}`}>
            {(h) => <Text style={[styles.undo, h && { color: colors.ink }]}>Desfazer</Text>}
          </AnimatedButton>
        )}
      </View>
      {reasonOpen && t.status === 'pendente' ? (
        <View style={styles.reasonRow}>
          <TextInput
            style={[styles.input, styles.reasonInput]}
            value={reason}
            onChangeText={setReason}
            placeholder="O que aconteceu? (opcional)"
            placeholderTextColor={colors.faint}
            autoFocus
            maxLength={300}
            onSubmitEditing={() => onCheck('nao_deu', reason)}
          />
          <AnimatedButton
            variant="accent"
            onPress={() => onCheck('nao_deu', reason)}
            style={styles.small}
            accessibilityLabel="Confirmar que não deu"
          >
            {() => <Text style={styles.smallTextOn}>Salvar</Text>}
          </AnimatedButton>
        </View>
      ) : null}
    </View>
  );
}

export function TasksScreen({
  brain,
  sidebarVisible,
  onOpenSidebar,
  onChanged,
  askReason,
  onFocus,
}: {
  brain: Brain;
  sidebarVisible: boolean;
  onOpenSidebar: () => void;
  onChanged: () => void;
  askReason?: AskReason; // a tela é montada de novo a cada pedido (key no Shell)
  onFocus?: (t: TaskDay) => void; // modo foco (pomodoro)
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [today, setToday] = useState<TaskDay[] | null>(null);
  const [overdue, setOverdue] = useState<TaskDay[]>([]);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [history, setHistory] = useState<TaskCheck[]>([]);
  const [week, setWeek] = useState<TaskWeek | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    const todayKey = dayKey(new Date());
    brain
      .taskWeek?.()
      .then(setWeek)
      .catch(() => undefined);
    Promise.all([brain.taskDay?.() ?? [], brain.overdueTasks?.() ?? [], brain.tasks?.() ?? [], brain.taskHistory?.(14) ?? []])
      .then(([d, o, list, h]) => {
        setToday(d);
        setOverdue(o.filter((x) => x.dia !== todayKey));
        setTasks(list);
        setHistory(h);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui carregar as tarefas.'));
  }, [brain]);

  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui atualizar a tarefa.');
    }
  }

  async function save() {
    if (!draft || !draft.titulo.trim() || !brain.saveTask) return;
    if (draft.repetir && !draft.dias.length) {
      setError('Escolha pelo menos um dia da semana (ou marque "uma vez só").');
      return;
    }
    setSaving(true);
    const input: TaskInput = {
      titulo: draft.titulo.trim(),
      hora: draft.hora.trim() || null,
      dias: draft.repetir ? draft.dias : [],
      data: draft.repetir ? null : draft.data,
      notas: draft.notas.trim(),
      cobrar: draft.cobrar,
      ativa: draft.ativa,
    };
    try {
      await brain.saveTask(input, draft.id);
      setDraft(null);
      setError('');
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui salvar a tarefa.');
    } finally {
      setSaving(false);
    }
  }

  const edit = (t: TaskView) =>
    setDraft({
      id: t.id,
      titulo: t.titulo,
      hora: t.hora ?? '',
      repetir: !!t.dias?.length,
      dias: t.dias ?? [1, 2, 3, 4, 5],
      data: t.data ?? dayKey(new Date()),
      notas: t.notas,
      cobrar: t.cobrar,
      ativa: t.ativa,
    });

  const reasonFor = (t: TaskDay) => !!askReason && askReason.tarefa_id === t.tarefa_id && askReason.dia === t.dia;
  const doneCount = (today ?? []).filter((t) => t.status === 'feito').length;
  const pendingCount = (today ?? []).filter((t) => t.status === 'pendente').length;
  const robotPhrases = today?.length
    ? pendingCount
      ? [`Faltam ${pendingCount} hoje. Bora? 💪`, `${doneCount} de ${today.length} feitas!`, 'Marca aí quando terminar ✓']
      : ['Tudo feito hoje! 🏆', 'Dia completo, parabéns! 🎉']
    : ['Nenhuma tarefa hoje. Quer criar uma?', 'Toque em + Nova 😉']

  const dayRow = (t: TaskDay, i: number) => (
    <FadeIn key={`${t.tarefa_id}|${t.dia}`} delay={Math.min(i, 8) * 30}>
      <DayRow
        t={t}
        askReason={reasonFor(t)}
        onFocus={onFocus && t.dia === dayKey(new Date()) ? () => onFocus(t) : undefined}
        onCheck={(status, motivo) =>
          act(async () => {
            await brain.checkTask!(t.tarefa_id, status, motivo ?? '', t.dia);
            const left = (today ?? []).filter((x) => x.status === 'pendente' && x.tarefa_id !== t.tarefa_id).length;
            if (status === 'nao_deu') robotReact('cheer', robotLines.failed());
            else {
              const run = (t.sequencia ?? 0) + 1;
              const line = !left && t.dia === dayKey(new Date()) ? robotLines.allDone() : run >= 2 ? `🔥 ${run} seguidas! Bora manter` : robotLines.done();
              robotReact('party', line);
            }
          })
        }
        onUndo={() => act(() => brain.uncheckTask!(t.tarefa_id, t.dia))}
      />
    </FadeIn>
  );

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        {!sidebarVisible ? (
          <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.icon} accessibilityLabel="Abrir barra lateral">
            {(h) => <Feather name="sidebar" size={18} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Robot size={26} phrases={robotPhrases} accessibilityLabel="A.RION (toque nele)" />
        <Text style={styles.title}>Tarefas</Text>
        {brain.saveTask && !draft ? (
          <AnimatedButton variant="accent" onPress={() => setDraft(emptyDraft())} style={styles.small} accessibilityLabel="Nova tarefa">
            {() => (
              <>
                <Feather name="plus" size={14} color={colors.onAccent} />
                <Text style={styles.smallTextOn}>Nova</Text>
              </>
            )}
          </AnimatedButton>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          O A.RION avisa na hora de cada tarefa e cobra de novo umas horas depois se você não marcar. Você também pode falar na conversa:
          “me cobra academia às 5h de seg a sex”, “fiz a academia”, “hoje não deu o alemão”.
        </Text>

        {draft ? (
          <FadeIn style={styles.card}>
            <Text style={styles.cardTitle}>{draft.id ? 'Mudar tarefa' : 'Nova tarefa'}</Text>
            <TextInput
              style={styles.input}
              value={draft.titulo}
              onChangeText={(titulo) => setDraft({ ...draft, titulo })}
              placeholder="O que fazer? Ex.: Academia"
              placeholderTextColor={colors.faint}
              maxLength={120}
              autoFocus={!draft.id}
            />
            <View style={styles.line}>
              <Text style={styles.label}>Hora</Text>
              <WebOrText
                type="time"
                value={draft.hora}
                onChange={(hora) => setDraft({ ...draft, hora })}
                placeholder="HH:MM (vazio = qualquer hora)"
                label="Hora da tarefa"
              />
            </View>
            <View style={styles.line}>
              <AnimatedButton
                variant={draft.repetir ? 'accent' : 'outline'}
                onPress={() => setDraft({ ...draft, repetir: true })}
                style={styles.small}
                accessibilityLabel="Repetir"
              >
                {() => <Text style={draft.repetir ? styles.smallTextOn : styles.smallText}>Repetir</Text>}
              </AnimatedButton>
              <AnimatedButton
                variant={!draft.repetir ? 'accent' : 'outline'}
                onPress={() => setDraft({ ...draft, repetir: false })}
                style={styles.small}
                accessibilityLabel="Uma vez só"
              >
                {() => <Text style={!draft.repetir ? styles.smallTextOn : styles.smallText}>Uma vez só</Text>}
              </AnimatedButton>
            </View>
            {draft.repetir ? (
              <DayChips value={draft.dias} onChange={(dias) => setDraft({ ...draft, dias })} />
            ) : (
              <View style={styles.line}>
                <Text style={styles.label}>Dia</Text>
                <WebOrText
                  type="date"
                  value={draft.data}
                  onChange={(data) => setDraft({ ...draft, data })}
                  placeholder="AAAA-MM-DD"
                  label="Dia da tarefa"
                />
              </View>
            )}
            <TextInput
              style={styles.input}
              value={draft.notas}
              onChangeText={(notas) => setDraft({ ...draft, notas })}
              placeholder="Notas (opcional)"
              placeholderTextColor={colors.faint}
              maxLength={1000}
            />
            <View style={styles.line}>
              <AnimatedButton
                variant="ghost"
                onPress={() => setDraft({ ...draft, cobrar: !draft.cobrar })}
                style={styles.toggleRow}
                accessibilityLabel="Avisar e cobrar"
              >
                {() => (
                  <>
                    <Feather name={draft.cobrar ? 'check-square' : 'square'} size={16} color={colors.ink} />
                    <Text style={styles.smallText}>Avisar e cobrar</Text>
                  </>
                )}
              </AnimatedButton>
              {draft.id ? (
                <AnimatedButton
                  variant="ghost"
                  onPress={() => setDraft({ ...draft, ativa: !draft.ativa })}
                  style={styles.toggleRow}
                  accessibilityLabel="Tarefa ativa"
                >
                  {() => (
                    <>
                      <Feather name={draft.ativa ? 'check-square' : 'square'} size={16} color={colors.ink} />
                      <Text style={styles.smallText}>Ativa</Text>
                    </>
                  )}
                </AnimatedButton>
              ) : null}
            </View>
            <View style={styles.actions}>
              <AnimatedButton variant="outline" onPress={() => setDraft(null)} style={styles.small} accessibilityLabel="Cancelar">
                {() => <Text style={styles.smallText}>Cancelar</Text>}
              </AnimatedButton>
              <AnimatedButton
                variant="accent"
                onPress={save}
                disabled={!draft.titulo.trim() || saving}
                style={styles.small}
                accessibilityLabel="Salvar tarefa"
              >
                {() =>
                  saving ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Text style={styles.smallTextOn}>Salvar</Text>
                }
              </AnimatedButton>
            </View>
          </FadeIn>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {today === null && !error ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}

        {overdue.length ? (
          <>
            <Text style={styles.section}>Ontem, sem resposta</Text>
            {overdue.map(dayRow)}
          </>
        ) : null}

        {today !== null ? (
          <Text style={styles.section}>
            Hoje
            {today.length ? ` · ${doneCount} de ${today.length} feitas` : ''}
          </Text>
        ) : null}
        {today?.length ? (
          <View style={styles.progress}>
            <View style={[styles.progressFill, { width: `${Math.round((100 * doneCount) / today.length)}%` }]} />
          </View>
        ) : null}
        {today !== null && !today.length ? (
          <FadeIn style={styles.empty}>
            <Feather name="check-square" size={24} color={colors.faint} />
            <Text style={styles.emptyText}>Nenhuma tarefa para hoje.</Text>
          </FadeIn>
        ) : null}
        {(today ?? []).map(dayRow)}

        {week && week.vezes ? (
          <>
            <Text style={styles.section}>
              Esta semana · {week.feitas} de {week.vezes} feitas{week.percentual !== null ? ` (${week.percentual}%)` : ''}
            </Text>
            <View style={styles.weekCard}>
              {week.tarefas.map((i) => (
                <View key={i.tarefa_id} style={styles.weekRow}>
                  <Text style={styles.weekName} numberOfLines={1}>
                    {i.titulo}
                  </Text>
                  <View style={styles.weekBar}>
                    <View style={[styles.weekDone, { flex: i.feitas }]} />
                    <View style={[styles.weekFail, { flex: i.nao_deu }]} />
                    <View style={[styles.weekMissing, { flex: i.sem_resposta }]} />
                  </View>
                  <Text style={styles.weekCount}>
                    {i.feitas}/{i.vezes}
                    {i.sequencia >= 2 ? ` 🔥${i.sequencia}` : ''}
                  </Text>
                </View>
              ))}
              <Text style={styles.weekLegend}>
                <Text style={{ color: colors.accent }}>■</Text> feito <Text style={{ color: colors.danger }}>■</Text> não deu{' '}
                <Text style={{ color: colors.faint }}>■</Text> sem resposta · domingo à noite sai o resumo da semana no Obsidian
              </Text>
            </View>
          </>
        ) : null}

        {tasks.length ? <Text style={styles.section}>Todas as tarefas</Text> : null}
        {tasks.map((t) => (
          <View key={t.id} style={[styles.row, styles.rowMain, !t.ativa && styles.rowDone]}>
            <Feather name={t.repete ? 'repeat' : 'calendar'} size={15} color={colors.muted} />
            <View style={styles.rowTexts}>
              <Text style={styles.rowTitle}>{t.titulo}</Text>
              <Text style={styles.rowWhen}>
                {t.quando_texto}
                {t.ativa ? '' : ' · pausada'}
                {t.cobrar ? '' : ' · sem cobrança'}
              </Text>
            </View>
            {brain.saveTask ? (
              <AnimatedButton variant="ghost" onPress={() => edit(t)} style={styles.icon} accessibilityLabel={`Mudar ${t.titulo}`}>
                {(h) => <Feather name="edit-2" size={15} color={h ? colors.ink : colors.muted} />}
              </AnimatedButton>
            ) : null}
            {brain.deleteTask ? (
              <AnimatedButton
                variant="ghost"
                onPress={() => act(() => brain.deleteTask!(t.id))}
                style={styles.icon}
                accessibilityLabel={`Apagar ${t.titulo}`}
              >
                {(h) => <Feather name="trash-2" size={15} color={h ? colors.danger : colors.muted} />}
              </AnimatedButton>
            ) : null}
          </View>
        ))}

        {history.length ? (
          <AnimatedButton
            variant="ghost"
            onPress={() => setShowHistory((v) => !v)}
            style={styles.toggle}
            accessibilityLabel="Mostrar histórico"
          >
            {() => (
              <>
                <Feather name={showHistory ? 'chevron-down' : 'chevron-right'} size={15} color={colors.muted} />
                <Text style={styles.toggleText}>Histórico dos últimos 14 dias ({history.length})</Text>
              </>
            )}
          </AnimatedButton>
        ) : null}
        {showHistory
          ? history.map((c) => (
              <Text key={c.id} style={styles.historyLine}>
                {c.status === 'feito' ? '✓' : '✗'} {c.dia.slice(8, 10)}/{c.dia.slice(5, 7)} · {c.titulo}
                {c.status === 'nao_deu' ? ` — não deu${c.motivo ? `: ${c.motivo}` : ''}` : ''}
              </Text>
            ))
          : null}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    flex1: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 22, fontWeight: '700', letterSpacing: -0.3, paddingLeft: 6 },
    body: { padding: 16, paddingTop: 4, gap: 10, maxWidth: 720, width: '100%', alignSelf: 'center', paddingBottom: 40 },
    intro: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, lineHeight: 21 },
    section: {
      fontFamily: fonts.sans,
      color: c.muted,
      fontSize: 12.5,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
      marginTop: 8,
    },
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 18, padding: 14, gap: 10, boxShadow: c.cardShadow },
    cardTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      fontSize: 15,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    smallInput: { flex: 1, paddingVertical: 7, fontSize: 14 },
    line: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    label: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, width: 40 },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    chips: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
    chip: { width: 36, height: 34, borderRadius: 10 },
    chipText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    chipTextOn: { color: c.onAccent },
    toggleRow: { height: 32, borderRadius: 9, paddingHorizontal: 8, gap: 6 },
    row: {
      gap: 8,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 14,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      boxShadow: c.cardShadow,
    },
    rowMain: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
    rowButtons: { flexDirection: 'row', gap: 6, marginLeft: 'auto' },
    rowDone: { opacity: 0.65 },
    rowLate: { borderColor: c.danger },
    rowTexts: { flex: 1, minWidth: 150, gap: 2 },
    rowTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 15 },
    rowTitleDone: { textDecorationLine: 'line-through' },
    rowWhen: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    reasonRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    reasonInput: { flex: 1, minWidth: 0 },
    icon: { width: 34, height: 34, borderRadius: 9 },
    small: { height: 32, borderRadius: 9, paddingHorizontal: 10, gap: 5 },
    smallText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    smallTextOn: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 13, fontWeight: '600' },
    undo: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    toggle: { justifyContent: 'flex-start', gap: 6, height: 34, borderRadius: 9, paddingHorizontal: 8, marginTop: 6 },
    toggleText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, fontWeight: '600' },
    progress: { height: 6, borderRadius: 99, backgroundColor: c.line, overflow: 'hidden', marginTop: -4 },
    progressFill: { height: '100%', borderRadius: 99, backgroundColor: c.accent, backgroundImage: c.gradient },
    weekCard: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 18, padding: 14, gap: 9, boxShadow: c.cardShadow },
    weekRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    weekName: { width: 110, fontFamily: fonts.sans, color: c.ink, fontSize: 13.5 },
    weekBar: { flex: 1, flexDirection: 'row', height: 8, borderRadius: 99, overflow: 'hidden', backgroundColor: c.line },
    weekDone: { backgroundColor: c.accent, backgroundImage: c.gradient },
    weekFail: { backgroundColor: c.danger },
    weekMissing: { backgroundColor: c.faint },
    weekCount: { minWidth: 56, textAlign: 'right', fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    weekLegend: { fontFamily: fonts.sans, color: c.faint, fontSize: 11.5 },
    historyLine: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, paddingHorizontal: 8 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    loading: { marginTop: 20 },
    empty: { alignItems: 'center', gap: 8, paddingVertical: 20 },
    emptyText: { fontFamily: fonts.sans, color: c.muted, fontSize: 14 },
  });
