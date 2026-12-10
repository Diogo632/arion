// Uma rotina: o que ela faz, quando roda, ligar/desligar, "Rodar agora", editar e o histórico das execuções (cada
// resultado com a data, quem rodou — PC ou celular —, as fontes e o caminho no navegador, quando houver).
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { ApiError, type RoutineInput, type RoutineRun, type RoutineView } from './api';
import type { Brain } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { ImageTile, useImageUrl } from './components/ImagePreview';
import { RichText, openLink } from './RichText';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';

function when(iso: string): string {
  const d = new Date(iso.length <= 16 ? `${iso}:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === today.toDateString()) return `hoje às ${hm}`;
  if (d.toDateString() === yesterday.toDateString()) return `ontem às ${hm}`;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} às ${hm}`;
}

function Shot({ name, load }: { name: string; load: (n: string) => Promise<string> }) {
  const uri = useImageUrl(undefined, name, load);
  return uri ? <ImageTile uri={uri} name="Tela do navegador do A.RION" size={80} /> : null;
}

function RunCard({ run, loadScreenshot }: { run: RoutineRun; loadScreenshot?: (n: string) => Promise<string> }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const ok = run.status === 'ok';
  return (
    <FadeIn style={styles.run}>
      <View style={styles.runHead}>
        <Feather name={ok ? 'check-circle' : 'alert-circle'} size={15} color={ok ? '#3fb68b' : colors.danger} />
        <Text style={styles.runWhen}>{when(run.fim)}</Text>
        <View style={styles.badge}>
          <Feather name={run.executor === 'celular' ? 'smartphone' : 'monitor'} size={11} color={colors.muted} />
          <Text style={styles.badgeText}>{run.executor === 'celular' ? 'celular' : 'PC'}</Text>
        </View>
      </View>
      <RichText text={run.resultado} />
      {run.telas?.length && loadScreenshot ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shots}>
          {run.telas.map((t) => (
            <Shot key={t} name={t} load={loadScreenshot} />
          ))}
        </ScrollView>
      ) : null}
      {run.fontes?.length ? (
        <View style={styles.sources}>
          {run.fontes.map((f) => (
            <Text key={f.url} style={styles.source} numberOfLines={1} onPress={() => openLink(f.url)}>
              ↗ {f.title || f.url}
            </Text>
          ))}
        </View>
      ) : null}
    </FadeIn>
  );
}

export function RoutineScreen({
  brain,
  routineId,
  sidebarVisible,
  onOpenSidebar,
  onEdit,
  onChanged,
}: {
  brain: Brain;
  routineId: string;
  sidebarVisible: boolean;
  onOpenSidebar: () => void;
  onEdit: (r: RoutineView) => void;
  onChanged: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [routine, setRoutine] = useState<RoutineView | null>(null);
  const [runs, setRuns] = useState<RoutineRun[] | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState<number | null>(null); // quantas execuções havia ao apertar "Rodar agora"
  const loadScreenshot = brain.screenshotUrl ? (n: string) => brain.screenshotUrl!(n) : undefined;

  const load = useCallback(async () => {
    try {
      const list = (await brain.routines?.()) ?? [];
      const found = list.find((r) => r.id === routineId) ?? null;
      setRoutine(found);
      const history = (await brain.routineRuns?.(routineId)) ?? [];
      setRuns(history);
      setError(found ? '' : 'Esta rotina não existe mais.');
      setRunning((n) => (n !== null && history.length > n ? null : n));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui carregar a rotina.');
    }
  }, [brain, routineId]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), 10000); // resultado novo aparece sozinho
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  async function toggle(on: boolean) {
    if (!routine || !brain.saveRoutine) return;
    const input: RoutineInput = { nome: routine.nome, instrucoes: routine.instrucoes, agenda: routine.agenda, projeto: routine.projeto, ativa: on };
    setRoutine({ ...routine, ativa: on });
    try {
      await brain.saveRoutine(input, routine.id);
      onChanged();
    } catch (e) {
      setRoutine(routine);
      setError(e instanceof ApiError ? e.message : 'Não consegui mudar a rotina.');
    }
  }

  async function runNow() {
    if (!brain.runRoutineNow || running !== null) return;
    setRunning(runs?.length ?? 0);
    try {
      await brain.runRoutineNow(routineId);
    } catch (e) {
      setRunning(null);
      setError(e instanceof ApiError ? e.message : 'Não consegui rodar a rotina.');
    }
  }

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        {!sidebarVisible ? (
          <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.icon} accessibilityLabel="Abrir barra lateral">
            {(h) => <Feather name="sidebar" size={18} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Feather name="repeat" size={17} color={colors.muted} />
        <Text style={styles.title} numberOfLines={1}>
          {routine?.nome ?? 'Rotina'}
        </Text>
        {routine ? (
          <AnimatedButton variant="ghost" onPress={() => onEdit(routine)} style={styles.icon} accessibilityLabel="Editar rotina">
            {(h) => <Feather name="edit-2" size={16} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!routine && !error ? <ActivityIndicator color={colors.muted} /> : null}
        {routine ? (
          <View style={styles.card}>
            <View style={styles.cardRow}>
              <Feather name="clock" size={15} color={colors.muted} />
              <Text style={styles.whenText}>{routine.ativa ? routine.agenda_texto : `Desligada (${routine.agenda_texto})`}</Text>
              <Switch value={routine.ativa} onValueChange={toggle} trackColor={{ true: colors.accentLine, false: colors.line }} thumbColor={routine.ativa ? colors.accentText : colors.faint} />
            </View>
            {routine.ativa && routine.proxima ? <Text style={styles.muted}>Próxima: {when(routine.proxima)}</Text> : null}
            {routine.projeto ? <Text style={styles.muted}>Projeto: {routine.projeto}</Text> : null}
            <Text style={styles.instructions}>{routine.instrucoes}</Text>
            <Text style={styles.muted}>Resultados também na nota do Obsidian: Rotinas/{routine.nome}.md</Text>
            <AnimatedButton variant="accent" onPress={runNow} disabled={running !== null || !brain.runRoutineNow} style={styles.runButton} accessibilityLabel="Rodar a rotina agora">
              {() =>
                running !== null ? (
                  <>
                    <ActivityIndicator size="small" color={colors.onAccent} />
                    <Text style={[styles.runButtonText, { color: colors.onAccent }]}>Rodando… o resultado aparece aqui</Text>
                  </>
                ) : (
                  <>
                    <Feather name="play" size={15} color={colors.onAccent} />
                    <Text style={[styles.runButtonText, { color: colors.onAccent }]}>Rodar agora</Text>
                  </>
                )
              }
            </AnimatedButton>
          </View>
        ) : null}
        <Text style={styles.section}>Histórico</Text>
        {runs && runs.length === 0 ? <Text style={styles.muted}>Ainda não rodou. Use “Rodar agora” para testar.</Text> : null}
        {(runs ?? []).map((r) => (
          <RunCard key={r.id} run={r} loadScreenshot={loadScreenshot} />
        ))}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 20, fontWeight: '600' },
    icon: { width: 36, height: 36, borderRadius: 9 },
    body: { padding: 16, paddingTop: 4, gap: 10, maxWidth: 720, width: '100%', alignSelf: 'center', paddingBottom: 40 },
    card: { padding: 14, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, gap: 8 },
    cardRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    whenText: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, fontWeight: '600' },
    instructions: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, lineHeight: 21 },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 13 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    runButton: { height: 40, borderRadius: 10, gap: 8, marginTop: 4, flexDirection: 'row' },
    runButtonText: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600' },
    section: { fontFamily: fonts.sans, color: c.faint, fontSize: 12, fontWeight: '600', marginTop: 8 },
    run: { padding: 14, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, gap: 8 },
    runHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    runWhen: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    badge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: c.bg },
    badgeText: { fontFamily: fonts.sans, color: c.muted, fontSize: 11.5 },
    shots: { gap: 8 },
    sources: { gap: 2 },
    source: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, textDecorationLine: 'underline' },
  });
