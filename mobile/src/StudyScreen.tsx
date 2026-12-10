// Estudo: treino diário de alemão e inglês com cartões e revisão espaçada. Cada cartão mostra a palavra em português;
// você escreve (ou só pensa) a tradução, vê a resposta, ouve a pronúncia (voz nativa do idioma) e diz se acertou.
// Os errados voltam no fim da sessão. No fim, dá para marcar a tarefa "Estudar alemão" / "Inglês" de hoje como feita.
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type TaskDay } from './api';
import { gradeAnswer, type StudyCard, type StudyLang, type StudySession } from './brain/study';
import type { Brain } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { Robot } from './components/Robot';
import { robotReact } from './robotBus';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';
import { playClip, type Clip } from './voice/player';

const LANG_LABEL: Record<StudyLang, { nome: string; flag: string; pergunta: string; task: RegExp }> = {
  de: { nome: 'Alemão', flag: '🇩🇪', pergunta: 'Como se diz em alemão?', task: /alem/i },
  en: { nome: 'Inglês', flag: '🇬🇧', pergunta: 'Como se diz em inglês?', task: /ingl/i },
};

type Phase = 'home' | 'card' | 'done';

export function StudyScreen({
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
  const [lang, setLang] = useState<StudyLang>('de');
  const [session, setSession] = useState<StudySession | null>(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<Phase>('home');
  const [queue, setQueue] = useState<StudyCard[]>([]);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState({ ok: 0, total: 0 });
  const [retried, setRetried] = useState<Set<string>>(new Set());
  const [task, setTask] = useState<TaskDay | null>(null);
  const [generating, setGenerating] = useState(false);
  const [theme, setTheme] = useState('');
  const [showCards, setShowCards] = useState(false);
  const [cards, setCards] = useState<StudyCard[]>([]);
  const [newFront, setNewFront] = useState('');
  const [newBack, setNewBack] = useState('');
  const clip = useRef<Clip | null>(null);

  const load = useCallback(() => {
    if (!brain.studySession) return;
    brain
      .studySession(lang)
      .then((s) => {
        setSession(s);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui carregar o treino.'));
    brain
      .taskDay?.()
      .then((day) => setTask(day.find((t) => LANG_LABEL[lang].task.test(t.titulo) && t.status === 'pendente') ?? null))
      .catch(() => setTask(null));
    if (showCards) brain.studyCards?.(lang).then(setCards).catch(() => undefined);
  }, [brain, lang, showCards]);

  useEffect(load, [load]);
  useEffect(() => () => clip.current?.stop(), []);

  const card = queue[index];

  function start() {
    if (!session?.cartoes.length) return;
    setQueue(session.cartoes);
    setIndex(0);
    setResult({ ok: 0, total: 0 });
    setRetried(new Set());
    setAnswer('');
    setRevealed(false);
    setPhase('card');
  }

  async function listen(text: string) {
    if (!brain.speak || !session) return;
    try {
      clip.current?.stop();
      const blob = await brain.speak(text, undefined, session.voz);
      clip.current = playClip(blob, 1);
    } catch {
      // sem voz agora: segue sem áudio
    }
  }

  function reveal() {
    setRevealed(true);
    if (card) void listen(card.verso);
  }

  async function judge(correct: boolean) {
    if (!card || !brain.studyAnswer) return;
    brain.studyAnswer(lang, card.id, correct).catch(() => undefined);
    setResult((r) => ({ ok: r.ok + (correct ? 1 : 0), total: r.total + 1 }));
    let next = queue;
    if (!correct && !retried.has(card.id)) {
      next = [...queue, card]; // errou: volta no fim desta sessão (uma vez)
      setQueue(next);
      setRetried(new Set(retried).add(card.id));
    }
    setAnswer('');
    setRevealed(false);
    if (index + 1 < next.length) setIndex(index + 1);
    else {
      setPhase('done');
      robotReact('party', 'Treino feito! 🎉');
      onChanged();
      load();
    }
  }

  async function markTask() {
    if (!task || !brain.checkTask) return;
    await brain.checkTask(task.tarefa_id, 'feito', '', task.dia).catch(() => undefined);
    robotReact('party', `"${task.titulo}" feito ✓`);
    setTask(null);
    onChanged();
  }

  async function generate() {
    if (!brain.studyGenerate) return;
    setGenerating(true);
    try {
      const added = await brain.studyGenerate(lang, theme.trim());
      setTheme('');
      robotReact('happy', added.length ? `${added.length} palavras novas!` : 'Não veio nada novo agora.');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui criar cartões agora.');
    } finally {
      setGenerating(false);
    }
  }

  async function addCard() {
    if (!newFront.trim() || !newBack.trim() || !brain.studyAdd) return;
    await brain.studyAdd(lang, [{ frente: newFront.trim(), verso: newBack.trim() }]).catch(() => undefined);
    setNewFront('');
    setNewBack('');
    load();
  }

  const verdict = revealed && card && answer.trim() ? gradeAnswer(answer, card.verso) : null;
  const label = LANG_LABEL[lang];

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        {!sidebarVisible ? (
          <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.icon} accessibilityLabel="Abrir barra lateral">
            {(h) => <Feather name="sidebar" size={18} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Robot size={26} phrases={['Bora treinar? 💪', 'Um pouquinho todo dia faz milagre', 'Wie geht’s? 😄']} accessibilityLabel="A.RION (toque nele)" />
        <Text style={styles.title}>Estudo</Text>
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.tabs}>
          {(['de', 'en'] as StudyLang[]).map((l) => (
            <AnimatedButton
              key={l}
              variant="outline"
              active={lang === l}
              onPress={() => {
                setLang(l);
                setPhase('home');
              }}
              style={styles.tab}
              accessibilityLabel={`Estudar ${LANG_LABEL[l].nome}`}
            >
              {() => (
                <Text style={[styles.tabText, lang === l && styles.tabTextActive]}>{LANG_LABEL[l].nome}</Text>
              )}
            </AnimatedButton>
          ))}
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!session && !error ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}

        {phase === 'home' && session ? (
          <FadeIn style={styles.card}>
            <View style={styles.stats}>
              <Stat value={`🔥 ${session.sequencia}`} label={session.sequencia === 1 ? 'dia seguido' : 'dias seguidos'} />
              <Stat value={String(session.cartoes.length)} label="para hoje" />
              <Stat value={`${session.aprendidos}/${session.total}`} label="aprendidas" />
            </View>
            {session.hoje.revisados ? (
              <Text style={styles.muted}>
                Hoje: {session.hoje.revisados} revisões, {session.hoje.acertos} acertos.
              </Text>
            ) : null}
            <AnimatedButton
              variant="accent"
              onPress={start}
              disabled={!session.cartoes.length}
              style={styles.bigButton}
              accessibilityLabel="Começar o treino"
            >
              {() => (
                <>
                  <Feather name="play" size={16} color={colors.onAccent} />
                  <Text style={styles.bigButtonText}>
                    {session.cartoes.length ? `Começar treino · ${session.cartoes.length} cartões` : 'Tudo revisado por hoje ✓'}
                  </Text>
                </>
              )}
            </AnimatedButton>
            <View style={styles.genRow}>
              <TextInput
                style={[styles.input, styles.flex1]}
                value={theme}
                onChangeText={setTheme}
                placeholder="Tema das próximas palavras (opcional): viagem, trabalho…"
                placeholderTextColor={colors.faint}
                maxLength={120}
              />
              <AnimatedButton variant="outline" onPress={generate} disabled={generating} style={styles.small} accessibilityLabel="Criar mais 10 palavras">
                {() => (generating ? <ActivityIndicator size="small" color={colors.muted} /> : <Text style={styles.smallText}>+10 palavras</Text>)}
              </AnimatedButton>
            </View>
          </FadeIn>
        ) : null}

        {phase === 'card' && card ? (
          <FadeIn key={`${card.id}-${index}`} style={styles.card}>
            <View style={styles.progress}>
              <View style={[styles.progressFill, { width: `${Math.round((100 * index) / queue.length)}%` }]} />
            </View>
            <Text style={styles.counter}>
              {index + 1} de {queue.length}
              {card.nova ? ' · palavra nova' : ''}
            </Text>
            <Text style={styles.ask}>{label.pergunta}</Text>
            <Text style={styles.front}>{card.frente}</Text>
            {!revealed ? (
              <>
                <TextInput
                  style={styles.input}
                  value={answer}
                  onChangeText={setAnswer}
                  placeholder="Sua resposta (opcional)"
                  placeholderTextColor={colors.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={reveal}
                  autoFocus
                />
                <AnimatedButton variant="accent" onPress={reveal} style={styles.bigButton} accessibilityLabel="Mostrar a resposta">
                  {() => <Text style={styles.bigButtonText}>Mostrar resposta</Text>}
                </AnimatedButton>
              </>
            ) : (
              <>
                <View style={styles.answerRow}>
                  <Text style={styles.back}>{card.verso}</Text>
                  <AnimatedButton variant="ghost" onPress={() => void listen(card.verso)} style={styles.icon} accessibilityLabel="Ouvir a pronúncia">
                    {(h) => <Feather name="volume-2" size={18} color={h ? colors.ink : colors.accentText} />}
                  </AnimatedButton>
                </View>
                {verdict ? (
                  <Text style={[styles.verdict, verdict === 'certo' ? { color: colors.ok } : verdict === 'quase' ? { color: colors.warn } : { color: colors.danger }]}>
                    {verdict === 'certo' ? 'Você acertou! ✓' : verdict === 'quase' ? `Quase! Você escreveu "${answer.trim()}"` : `Você escreveu "${answer.trim()}"`}
                  </Text>
                ) : null}
                {card.dica ? (
                  <Text style={styles.hint} onPress={() => void listen(card.dica.replace(/\s*\([^)]*\)\s*$/, ''))}>
                    {card.dica}
                  </Text>
                ) : null}
                <View style={styles.judge}>
                  <AnimatedButton variant="outline" onPress={() => void judge(false)} style={[styles.judgeButton, verdict === 'errado' && { borderColor: colors.danger }]} accessibilityLabel="Errei">
                    {() => <Text style={[styles.smallText, { color: colors.danger }]}>Errei</Text>}
                  </AnimatedButton>
                  <AnimatedButton variant="accent" onPress={() => void judge(true)} style={styles.judgeButton} accessibilityLabel="Acertei">
                    {() => <Text style={styles.bigButtonText}>Acertei</Text>}
                  </AnimatedButton>
                </View>
              </>
            )}
          </FadeIn>
        ) : null}

        {phase === 'done' ? (
          <FadeIn style={styles.card}>
            <Text style={styles.doneTitle}>Treino de {label.nome.toLowerCase()} feito! 🎉</Text>
            <Text style={styles.muted}>
              {result.ok} de {result.total} acertos. Os que você errou voltam nos próximos dias até grudar.
            </Text>
            {task ? (
              <AnimatedButton variant="accent" onPress={markTask} style={styles.bigButton} accessibilityLabel={`Marcar ${task.titulo} como feita`}>
                {() => (
                  <>
                    <Feather name="check" size={16} color={colors.onAccent} />
                    <Text style={styles.bigButtonText}>Marcar &quot;{task.titulo}&quot; como feita</Text>
                  </>
                )}
              </AnimatedButton>
            ) : null}
            <AnimatedButton variant="outline" onPress={() => setPhase('home')} style={styles.bigButtonOutline} accessibilityLabel="Voltar">
              {() => <Text style={styles.smallText}>Voltar</Text>}
            </AnimatedButton>
          </FadeIn>
        ) : null}

        {phase === 'home' ? (
          <>
            <AnimatedButton
              variant="ghost"
              onPress={() => {
                const open = !showCards;
                setShowCards(open);
                if (open) brain.studyCards?.(lang).then(setCards).catch(() => undefined);
              }}
              style={styles.toggle}
              accessibilityLabel="Mostrar meus cartões"
            >
              {() => (
                <>
                  <Feather name={showCards ? 'chevron-down' : 'chevron-right'} size={15} color={colors.muted} />
                  <Text style={styles.toggleText}>Meus cartões de {label.nome.toLowerCase()} ({session?.total ?? 0})</Text>
                </>
              )}
            </AnimatedButton>
            {showCards ? (
              <View style={styles.card}>
                <View style={styles.genRow}>
                  <TextInput style={[styles.input, styles.flex1]} value={newBack} onChangeText={setNewBack} placeholder={`Em ${label.nome.toLowerCase()}`} placeholderTextColor={colors.faint} autoCapitalize="none" />
                  <TextInput style={[styles.input, styles.flex1]} value={newFront} onChangeText={setNewFront} placeholder="Em português" placeholderTextColor={colors.faint} onSubmitEditing={addCard} />
                  <AnimatedButton variant="accent" onPress={addCard} disabled={!newFront.trim() || !newBack.trim()} style={styles.small} accessibilityLabel="Adicionar cartão">
                    {() => <Feather name="plus" size={16} color={colors.onAccent} />}
                  </AnimatedButton>
                </View>
                {cards
                  .slice()
                  .sort((a, b) => b.criada_em.localeCompare(a.criada_em))
                  .map((c) => (
                    <View key={c.id} style={styles.cardLine}>
                      <Text style={styles.cardText} numberOfLines={1}>
                        <Text style={styles.cardVerso}>{c.verso}</Text> · {c.frente}
                      </Text>
                      <Text style={styles.boxText}>{c.nova ? 'nova' : `caixa ${c.caixa}`}</Text>
                      <AnimatedButton
                        variant="ghost"
                        onPress={() => brain.studyDelete?.(c.id).then(load).catch(() => undefined)}
                        style={styles.iconSmall}
                        accessibilityLabel={`Apagar ${c.verso}`}
                      >
                        {(h) => <Feather name="trash-2" size={14} color={h ? colors.danger : colors.faint} />}
                      </AnimatedButton>
                    </View>
                  ))}
              </View>
            ) : null}
            <Text style={styles.tipText}>
              Dica: na conversa, peça &quot;anota Fahrrad = bicicleta pra eu estudar&quot; e o cartão entra aqui.
            </Text>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    flex1: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 22, fontWeight: '700', letterSpacing: -0.3, paddingLeft: 6 },
    icon: { width: 34, height: 34, borderRadius: 9 },
    iconSmall: { width: 28, height: 28, borderRadius: 8 },
    body: { padding: 16, paddingTop: 4, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center', paddingBottom: 40 },
    tabs: { flexDirection: 'row', gap: 8 },
    tab: { height: 42, borderRadius: 14, paddingHorizontal: 20, gap: 8 },
    tabText: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    tabTextActive: { color: c.accentText },
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 20, padding: 18, gap: 12, boxShadow: c.cardShadow },
    stats: { flexDirection: 'row', gap: 10 },
    stat: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 10, borderRadius: 14, backgroundColor: c.accentSoft },
    statValue: { fontFamily: fonts.sans, color: c.ink, fontSize: 20, fontWeight: '700' },
    statLabel: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    bigButton: { height: 46, borderRadius: 14, gap: 8, paddingHorizontal: 16 },
    bigButtonOutline: { height: 42, borderRadius: 14, paddingHorizontal: 16 },
    bigButtonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 15, fontWeight: '700' },
    genRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      borderWidth: 1,
      borderColor: c.line,
      minWidth: 120,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    small: { height: 40, borderRadius: 12, paddingHorizontal: 12 },
    smallText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600' },
    progress: { height: 6, borderRadius: 99, backgroundColor: c.line, overflow: 'hidden' },
    progressFill: { height: '100%', borderRadius: 99, backgroundColor: c.accent, backgroundImage: c.gradient },
    counter: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5 },
    ask: { fontFamily: fonts.sans, color: c.muted, fontSize: 14 },
    front: { fontFamily: fonts.sans, color: c.ink, fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
    answerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    back: { flex: 1, fontFamily: fonts.sans, color: c.accentText, fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
    verdict: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600' },
    hint: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, lineHeight: 20, fontStyle: 'italic' },
    judge: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
    judgeButton: { height: 46, borderRadius: 14, minWidth: 128, paddingHorizontal: 22 },
    doneTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 20, fontWeight: '700' },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, lineHeight: 20 },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13.5 },
    loading: { marginTop: 20 },
    toggle: { justifyContent: 'flex-start', gap: 6, height: 34, borderRadius: 9, paddingHorizontal: 8 },
    toggleText: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, fontWeight: '600' },
    cardLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    cardText: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14 },
    cardVerso: { fontWeight: '700' },
    boxText: { fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    tipText: { fontFamily: fonts.sans, color: c.faint, fontSize: 12.5, paddingHorizontal: 8 },
  });
