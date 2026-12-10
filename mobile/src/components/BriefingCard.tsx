// Cartão "Hoje" na tela inicial: as tarefas de hoje (para marcar "feito" ali mesmo), o que as rotinas fizeram e dois
// botões: "Resumo do dia" (saudação, clima, lembretes e tarefas, escrito pela IA) e "Notícias de hoje". Os dois só
// são montados quando você toca neles (não gastam cota da IA à toa), com o 🔊 para ouvir e o ↻ para refazer.
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { ApiError, type Briefing, type RoutineRun, type TaskDay } from '../api';
import { dayKey } from '../brain/tasks';
import { openLink } from '../RichText';
import { robotLines, robotReact } from '../robotBus';
import { routineSummary } from '../routineSeen';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

type SpeakKey = 'resumo-do-dia' | 'noticias-de-hoje';

export function BriefingCard({
  load,
  loadNews,
  onSpeak,
  speaking,
  speakingNews,
  loadRoutines,
  onOpenRoutine,
  loadTasks,
  onTaskDone,
  onOpenTasks,
}: {
  load: (refresh?: boolean) => Promise<Briefing>;
  loadNews?: (refresh?: boolean) => Promise<Briefing>;
  onSpeak?: (text: string, key: SpeakKey) => void;
  speaking?: boolean;
  speakingNews?: boolean;
  loadRoutines?: () => Promise<RoutineRun[]>; // o que as rotinas fizeram hoje
  onOpenRoutine?: (routineId: string) => void;
  loadTasks?: () => Promise<TaskDay[]>; // tarefas de hoje (e as de ontem sem resposta)
  onTaskDone?: (taskId: string, day: string) => Promise<void>;
  onOpenTasks?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [news, setNews] = useState<Briefing | null>(null);
  const [newsOpen, setNewsOpen] = useState(false);
  const [newsBusy, setNewsBusy] = useState(false);
  const [newsError, setNewsError] = useState('');
  const [routineRuns, setRoutineRuns] = useState<RoutineRun[]>([]);
  const [tasks, setTasks] = useState<TaskDay[]>([]);

  const reloadTasks = useCallback(() => {
    loadTasks?.()
      .then(setTasks)
      .catch(() => undefined);
  }, [loadTasks]);
  useEffect(reloadTasks, [reloadTasks]);

  useEffect(() => {
    if (!loadRoutines) return;
    let alive = true;
    loadRoutines()
      .then((runs) => alive && setRoutineRuns(runs))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [loadRoutines]);

  const fetch = useCallback(
    (refresh: boolean) => {
      setBusy(true);
      load(refresh)
        .then((b) => {
          setBriefing(b);
          setError('');
        })
        .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui montar o resumo do dia.'))
        .finally(() => setBusy(false));
    },
    [load],
  );

  function toggleBriefing() {
    if (briefingOpen) setBriefingOpen(false);
    else {
      setBriefingOpen(true);
      if (!briefing && !busy) fetch(false);
    }
  }

  function fetchNews(refresh: boolean) {
    if (!loadNews) return;
    setNewsOpen(true);
    setNewsBusy(true);
    setNewsError('');
    loadNews(refresh)
      .then(setNews)
      .catch((e) => setNewsError(e instanceof ApiError ? e.message : 'Não consegui buscar as notícias agora.'))
      .finally(() => setNewsBusy(false));
  }

  function toggleNews() {
    if (newsOpen) setNewsOpen(false);
    else if (news) setNewsOpen(true);
    else fetchNews(false);
  }

  return (
    <FadeIn delay={320} style={styles.card}>
      {tasks.length ? (
        <View style={styles.routines}>
          <Text style={styles.newsTitle} onPress={onOpenTasks} accessibilityRole={onOpenTasks ? 'button' : undefined}>
            Tarefas de hoje · {tasks.filter((t) => t.status === 'feito').length} de {tasks.length}
          </Text>
          {tasks.map((t) => (
            <View key={`${t.tarefa_id}|${t.dia}`} style={styles.taskLine}>
              <Text
                style={[styles.routineLine, styles.flex1, t.atrasada && { color: colors.danger }]}
                numberOfLines={1}
                onPress={onOpenTasks}
              >
                {t.status === 'feito' ? '✓' : t.status === 'nao_deu' ? '✗' : t.atrasada ? '!' : '○'} {t.hora ? `${t.hora} ` : ''}
                {t.titulo}
                {t.dia !== dayKey(new Date()) ? ' (ontem)' : ''}
                {t.status === 'nao_deu' ? ' — não deu' : ''}
              </Text>
              {t.status === 'pendente' && onTaskDone ? (
                <AnimatedButton
                  variant="ghost"
                  onPress={() =>
                    onTaskDone(t.tarefa_id, t.dia)
                      .then(() => {
                        const left = tasks.filter((x) => x.status === 'pendente' && x !== t).length;
                        robotReact('party', left ? robotLines.done() : robotLines.allDone());
                        reloadTasks();
                      })
                      .catch(() => undefined)
                  }
                  style={styles.icon}
                  accessibilityLabel={`Marcar ${t.titulo} como feito`}
                >
                  {(h) => <Feather name="check" size={15} color={h ? colors.ink : colors.muted} />}
                </AnimatedButton>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {routineRuns.length ? (
        <View style={styles.routines}>
          <Text style={styles.newsTitle}>Rotinas de hoje</Text>
          {routineRuns.map((r) => (
            <Text
              key={r.id}
              style={styles.routineLine}
              numberOfLines={2}
              onPress={onOpenRoutine ? () => onOpenRoutine(r.rotina_id) : undefined}
              accessibilityRole={onOpenRoutine ? 'button' : undefined}
            >
              <Text style={styles.routineName}>
                {r.status === 'ok' ? '✓' : '⚠'} {r.rotina_nome} ({r.fim.slice(11, 16)}):{' '}
              </Text>
              {r.status === 'ok' ? routineSummary(r.resultado) : 'não terminou'}
            </Text>
          ))}
        </View>
      ) : null}

      <View style={styles.buttons}>
        <AnimatedButton
          variant="outline"
          active={briefingOpen}
          onPress={toggleBriefing}
          style={styles.newsButton}
          accessibilityLabel={briefingOpen ? 'Esconder o resumo do dia' : 'Ver o resumo do dia'}
        >
          {() => (
            <>
              <Feather name="sunrise" size={14} color={briefingOpen ? colors.accentText : colors.muted} />
              <Text style={[styles.newsButtonText, briefingOpen && styles.newsButtonTextActive]}>Resumo do dia</Text>
              <Feather name={briefingOpen ? 'chevron-up' : 'chevron-down'} size={14} color={briefingOpen ? colors.accentText : colors.muted} />
            </>
          )}
        </AnimatedButton>
        {loadNews ? (
          <AnimatedButton
            variant="outline"
            active={newsOpen}
            onPress={toggleNews}
            style={styles.newsButton}
            accessibilityLabel={newsOpen ? 'Esconder as notícias de hoje' : 'Ver as notícias de hoje'}
          >
            {() => (
              <>
                <Feather name="globe" size={14} color={newsOpen ? colors.accentText : colors.muted} />
                <Text style={[styles.newsButtonText, newsOpen && styles.newsButtonTextActive]}>Notícias de hoje</Text>
                <Feather name={newsOpen ? 'chevron-up' : 'chevron-down'} size={14} color={newsOpen ? colors.accentText : colors.muted} />
              </>
            )}
          </AnimatedButton>
        ) : null}
      </View>

      {briefingOpen ? (
        <FadeIn style={styles.news}>
          {busy && !briefing ? (
            <View style={styles.loading}>
              <ActivityIndicator size="small" color={colors.muted} />
              <Text style={styles.muted}>Preparando o resumo do dia…</Text>
            </View>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {briefing ? (
            <>
              <View style={styles.newsHead}>
                <Text style={styles.newsTitle}>Resumo do dia</Text>
                {onSpeak ? (
                  <AnimatedButton
                    variant="ghost"
                    onPress={() => onSpeak(briefing.texto, 'resumo-do-dia')}
                    style={styles.icon}
                    accessibilityLabel={speaking ? 'Parar leitura do resumo' : 'Ouvir o resumo do dia'}
                  >
                    {(h) => <Feather name={speaking ? 'square' : 'volume-2'} size={15} color={h || speaking ? colors.ink : colors.muted} />}
                  </AnimatedButton>
                ) : null}
                <AnimatedButton variant="ghost" onPress={() => fetch(true)} disabled={busy} style={styles.icon} accessibilityLabel="Atualizar o resumo do dia">
                  {(h) => <Feather name="refresh-cw" size={14} color={h ? colors.ink : colors.muted} />}
                </AnimatedButton>
              </View>
              <Text style={[styles.text, busy && styles.dim]}>{briefing.texto}</Text>
            </>
          ) : null}
        </FadeIn>
      ) : null}

      {newsOpen ? (
        <FadeIn style={styles.news}>
          {newsBusy && !news ? (
            <View style={styles.loading}>
              <ActivityIndicator size="small" color={colors.muted} />
              <Text style={styles.muted}>Buscando as notícias de hoje…</Text>
            </View>
          ) : null}
          {newsError ? <Text style={styles.error}>{newsError}</Text> : null}
          {news ? (
            <>
              <View style={styles.newsHead}>
                <Text style={styles.newsTitle}>Notícias de hoje</Text>
                {onSpeak ? (
                  <AnimatedButton
                    variant="ghost"
                    onPress={() => onSpeak(news.texto, 'noticias-de-hoje')}
                    style={styles.icon}
                    accessibilityLabel={speakingNews ? 'Parar leitura das notícias' : 'Ouvir as notícias de hoje'}
                  >
                    {(h) => (
                      <Feather
                        name={speakingNews ? 'square' : 'volume-2'}
                        size={15}
                        color={h || speakingNews ? colors.ink : colors.muted}
                      />
                    )}
                  </AnimatedButton>
                ) : null}
                <AnimatedButton
                  variant="ghost"
                  onPress={() => fetchNews(true)}
                  disabled={newsBusy}
                  style={styles.icon}
                  accessibilityLabel="Atualizar as notícias"
                >
                  {(h) => <Feather name="refresh-cw" size={14} color={h ? colors.ink : colors.muted} />}
                </AnimatedButton>
              </View>
              <Text style={[styles.text, newsBusy && styles.dim]}>{news.texto}</Text>
              {news.fontes?.length ? (
                <View style={styles.sources}>
                  {news.fontes.map((f) => (
                    <Text key={f.url} style={styles.source} numberOfLines={1} onPress={() => openLink(f.url)}>
                      ↗ {f.title}
                    </Text>
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
        </FadeIn>
      ) : null}
    </FadeIn>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: { marginTop: 22, padding: 18, borderRadius: 20, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, gap: 8, boxShadow: c.cardShadow },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, fontWeight: '600' },
    icon: { width: 30, height: 30, borderRadius: 8 },
    loading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5 },
    text: { fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, lineHeight: 22 },
    dim: { opacity: 0.5 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    newsButton: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      gap: 6,
      height: 34,
      paddingHorizontal: 12,
      borderRadius: 17,
      marginTop: 4,
    },
    newsButtonText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5 },
    newsButtonTextActive: { color: c.accentText, fontWeight: '600' },
    news: { gap: 6, borderTopWidth: 1, borderTopColor: c.line, paddingTop: 10, marginTop: 2 },
    newsHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    newsTitle: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    sources: { gap: 2, marginTop: 2 },
    routines: { gap: 4 },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    routineLine: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, lineHeight: 20 },
    taskLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    flex1: { flex: 1 },
    routineName: { fontWeight: '600' },
    source: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, textDecorationLine: 'underline' },
  });
