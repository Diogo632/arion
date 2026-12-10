// Lembretes: os pendentes (com data e hora), os concluídos e um jeito rápido de criar um (que pode repetir em
// dias da semana). Dá para mudar um lembrete (lápis) e apagar vários de uma vez (Selecionar).
// Também dá para pedir ao A.RION: "me lembra de pagar a luz sexta às 9h".
import Feather from '@expo/vector-icons/Feather';
import { createElement, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type Reminder } from './api';
import type { Brain } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { DayChips } from './TasksScreen';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';

type BrowserNotification = { permission: string; requestPermission: () => Promise<string> };
const notifications = (): BrowserNotification | null =>
  Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'Notification' in globalThis
    ? ((globalThis as unknown as { Notification: BrowserNotification }).Notification ?? null)
    : null;

function inOneHour(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ReminderRow({
  r,
  onDone,
  onDelete,
  onEdit,
  selecting,
  selected,
  onToggle,
}: {
  r: Reminder;
  onDone?: () => void;
  onDelete: () => void;
  onEdit?: () => void;
  selecting?: boolean;
  selected?: boolean;
  onToggle?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  if (selecting) {
    return (
      <AnimatedButton
        variant="ghost"
        onPress={onToggle}
        style={[styles.row, styles.selectRow]}
        accessibilityLabel={`${selected ? 'Desmarcar' : 'Marcar'} ${r.texto}`}
      >
        {() => (
          <>
            <Feather name={selected ? 'check-square' : 'square'} size={17} color={selected ? colors.accent : colors.muted} />
            <View style={styles.rowTexts}>
              <Text style={styles.rowTitle}>{r.texto}</Text>
              <Text style={styles.rowWhen}>{r.quando_texto}</Text>
            </View>
          </>
        )}
      </AnimatedButton>
    );
  }
  return (
    <View style={[styles.row, r.concluido && styles.rowDone]}>
      <Feather
        name={r.concluido ? 'check-circle' : r.repetir?.length ? 'repeat' : 'bell'}
        size={16}
        color={r.atrasado ? colors.danger : colors.muted}
      />
      <View style={styles.rowTexts}>
        <Text style={[styles.rowTitle, r.concluido && styles.rowTitleDone]}>{r.texto}</Text>
        <Text style={[styles.rowWhen, r.atrasado && { color: colors.danger }]}>
          {r.quando_texto}
          {r.atrasado ? ' · atrasado' : ''}
        </Text>
      </View>
      {onEdit ? (
        <AnimatedButton variant="ghost" onPress={onEdit} style={styles.icon} accessibilityLabel={`Mudar ${r.texto}`}>
          {(h) => <Feather name="edit-2" size={15} color={h ? colors.ink : colors.muted} />}
        </AnimatedButton>
      ) : null}
      {onDone ? (
        <AnimatedButton variant="ghost" onPress={onDone} style={styles.icon} accessibilityLabel={`Concluir ${r.texto}`}>
          {(h) => <Feather name="check" size={17} color={h ? colors.ink : colors.muted} />}
        </AnimatedButton>
      ) : null}
      <AnimatedButton variant="ghost" onPress={onDelete} style={styles.icon} accessibilityLabel={`Apagar ${r.texto}`}>
        {(h) => <Feather name="trash-2" size={15} color={h ? colors.danger : colors.muted} />}
      </AnimatedButton>
    </View>
  );
}

export function RemindersScreen({
  brain,
  sidebarVisible,
  onOpenSidebar,
  onChanged,
}: {
  brain: Brain;
  sidebarVisible: boolean;
  onOpenSidebar: () => void;
  onChanged: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [when, setWhen] = useState(inOneHour);
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [repeat, setRepeat] = useState<number[]>([]); // vazio = uma vez só
  const [editing, setEditing] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [permission, setPermission] = useState(() => notifications()?.permission ?? 'unsupported');

  const load = useCallback(() => {
    brain
      .listReminders?.(true)
      .then((list) => {
        setItems(list);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui carregar os lembretes.'));
  }, [brain]);

  useEffect(load, [load]);

  async function add() {
    if (!text.trim() || !brain.addReminder) return;
    setAdding(true);
    try {
      if (editing && brain.updateReminder) await brain.updateReminder(editing, { texto: text.trim(), quando: when, repetir: repeat });
      else await brain.addReminder(text.trim(), when, repeat.length ? repeat : null);
      setText('');
      setWhen(inOneHour());
      setRepeat([]);
      setEditing(null);
      setError('');
      load();
      onChanged();
      if (permission === 'default') await askPermission();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui criar o lembrete.');
    } finally {
      setAdding(false);
    }
  }

  async function askPermission() {
    const n = notifications();
    if (!n) return;
    setPermission(await n.requestPermission());
  }

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui atualizar o lembrete.');
    }
  }

  function startEdit(r: Reminder) {
    setEditing(r.id);
    setText(r.texto);
    setWhen(r.quando.slice(0, 16));
    setRepeat(r.repetir ?? []);
    setSelecting(false);
  }

  function cancelEdit() {
    setEditing(null);
    setText('');
    setWhen(inOneHour());
    setRepeat([]);
  }

  async function deleteSelected() {
    if (!selected.length) return;
    await act(() =>
      brain.deleteReminders ? brain.deleteReminders(selected) : Promise.all(selected.map((id) => brain.deleteReminder!(id))),
    );
    setSelected([]);
    setSelecting(false);
  }

  const pending = (items ?? []).filter((r) => !r.concluido);
  const done = (items ?? []).filter((r) => r.concluido);

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        {!sidebarVisible ? (
          <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.icon} accessibilityLabel="Abrir barra lateral">
            {(h) => <Feather name="sidebar" size={18} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Text style={styles.title}>Lembretes</Text>
        {selecting ? (
          <>
            <AnimatedButton
              variant="outline"
              onPress={() => {
                setSelecting(false);
                setSelected([]);
              }}
              style={styles.small}
              accessibilityLabel="Cancelar seleção"
            >
              {() => <Text style={styles.smallText}>Cancelar</Text>}
            </AnimatedButton>
            <AnimatedButton
              variant="accent"
              onPress={deleteSelected}
              disabled={!selected.length}
              style={styles.small}
              accessibilityLabel="Apagar selecionados"
            >
              {() => <Text style={styles.addText}>Apagar ({selected.length})</Text>}
            </AnimatedButton>
          </>
        ) : pending.length > 1 ? (
          <AnimatedButton
            variant="ghost"
            onPress={() => setSelecting(true)}
            style={styles.small}
            accessibilityLabel="Selecionar lembretes para apagar"
          >
            {(h) => <Text style={[styles.smallText, !h && { color: colors.muted }]}>Selecionar</Text>}
          </AnimatedButton>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          Na hora certa, o A.RION avisa aqui na tela, com uma notificação e falando (se a voz estiver ligada). Você também pode pedir na
          conversa: “me lembra de pagar a luz sexta às 9h”.
        </Text>

        {permission === 'default' || permission === 'denied' ? (
          <View style={styles.notice}>
            <Feather name="bell-off" size={16} color={colors.muted} />
            <Text style={styles.noticeText}>
              {permission === 'denied'
                ? 'O navegador está bloqueando as notificações. Libere no cadeado ao lado do endereço.'
                : 'Ative as notificações para ser avisado mesmo com a janela minimizada.'}
            </Text>
            {permission === 'default' ? (
              <AnimatedButton variant="outline" onPress={askPermission} style={styles.small} accessibilityLabel="Ativar notificações">
                {() => <Text style={styles.smallText}>Ativar</Text>}
              </AnimatedButton>
            ) : null}
          </View>
        ) : null}

        <View style={styles.card}>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={setText}
            placeholder="O que lembrar? Ex.: Pagar a conta de luz"
            placeholderTextColor={colors.faint}
            onSubmitEditing={add}
            maxLength={300}
          />
          <View style={styles.addRow}>
            <Text style={styles.repeatLabel}>Repetir</Text>
            <DayChips value={repeat} onChange={setRepeat} />
          </View>
          <Text style={styles.repeatHint}>
            {repeat.length ? 'Repete nesses dias, na hora escolhida abaixo.' : 'Nenhum dia marcado: avisa uma vez só.'}
          </Text>
          <View style={styles.addRow}>
            {Platform.OS === 'web' ? (
              createElement('input', {
                type: 'datetime-local',
                value: when,
                onChange: (e: { target: { value: string } }) => setWhen(e.target.value),
                'aria-label': 'Data e hora do lembrete',
                style: {
                  flex: 1,
                  font: 'inherit',
                  fontSize: 14,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: `1px solid ${colors.line}`,
                  background: colors.bg,
                  color: colors.ink,
                  colorScheme: 'light dark',
                },
              })
            ) : (
              <TextInput style={[styles.input, styles.flex1]} value={when} onChangeText={setWhen} placeholder="AAAA-MM-DDTHH:MM" />
            )}
            <AnimatedButton
              variant="accent"
              onPress={add}
              disabled={!text.trim() || adding}
              style={styles.addButton}
              accessibilityLabel="Criar lembrete"
            >
              {() =>
                adding ? (
                  <ActivityIndicator size="small" color={colors.onAccent} />
                ) : (
                  <>
                    <Feather name={editing ? 'check' : 'plus'} size={15} color={colors.onAccent} />
                    <Text style={styles.addText}>{editing ? 'Salvar' : 'Lembrar'}</Text>
                  </>
                )
              }
            </AnimatedButton>
            {editing ? (
              <AnimatedButton variant="outline" onPress={cancelEdit} style={styles.addButton} accessibilityLabel="Cancelar edição">
                {() => <Text style={styles.smallText}>Cancelar</Text>}
              </AnimatedButton>
            ) : null}
          </View>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {items === null && !error ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}
        {items !== null && pending.length === 0 ? (
          <FadeIn style={styles.empty}>
            <Feather name="bell" size={24} color={colors.faint} />
            <Text style={styles.emptyText}>Nenhum lembrete pendente.</Text>
          </FadeIn>
        ) : null}
        {pending.map((r, i) => (
          <FadeIn key={r.id} delay={Math.min(i, 8) * 30}>
            <ReminderRow
              r={r}
              onDone={() => act(() => brain.completeReminder!(r.id))}
              onDelete={() => act(() => brain.deleteReminder!(r.id))}
              onEdit={brain.updateReminder ? () => startEdit(r) : undefined}
              selecting={selecting}
              selected={selected.includes(r.id)}
              onToggle={() => setSelected((list) => (list.includes(r.id) ? list.filter((x) => x !== r.id) : [...list, r.id]))}
            />
          </FadeIn>
        ))}

        {done.length ? (
          <AnimatedButton
            variant="ghost"
            onPress={() => setShowDone((v) => !v)}
            style={styles.toggle}
            accessibilityLabel="Mostrar concluídos"
          >
            {() => (
              <>
                <Feather name={showDone ? 'chevron-down' : 'chevron-right'} size={15} color={colors.muted} />
                <Text style={styles.toggleText}>Concluídos ({done.length})</Text>
              </>
            )}
          </AnimatedButton>
        ) : null}
        {showDone ? done.map((r) => <ReminderRow key={r.id} r={r} onDelete={() => act(() => brain.deleteReminder!(r.id))} />) : null}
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
    notice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 12,
      borderRadius: 14,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      boxShadow: c.cardShadow,
    },
    noticeText: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, lineHeight: 19 },
    small: { height: 32, borderRadius: 9, paddingHorizontal: 12 },
    smallText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 18, padding: 14, gap: 10, boxShadow: c.cardShadow },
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
    addRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    repeatLabel: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5 },
    repeatHint: { fontFamily: fonts.sans, color: c.faint, fontSize: 12.5, marginTop: -4 },
    selectRow: { flexDirection: 'row', justifyContent: 'flex-start', height: undefined },
    addButton: { height: 38, borderRadius: 10, paddingHorizontal: 14, gap: 6 },
    addText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 14, fontWeight: '600' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
    },
    rowDone: { opacity: 0.6 },
    rowTexts: { flex: 1, gap: 2 },
    rowTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 15 },
    rowTitleDone: { textDecorationLine: 'line-through' },
    rowWhen: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    icon: { width: 34, height: 34, borderRadius: 9 },
    toggle: { justifyContent: 'flex-start', gap: 6, height: 34, borderRadius: 9, paddingHorizontal: 8, marginTop: 6 },
    toggleText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, fontWeight: '600' },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    loading: { marginTop: 20 },
    empty: { alignItems: 'center', gap: 8, paddingVertical: 28 },
    emptyText: { fontFamily: fonts.sans, color: c.muted, fontSize: 14 },
  });
