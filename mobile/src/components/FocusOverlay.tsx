// Modo foco (pomodoro): tela cheia com o cronômetro da tarefa (15, 25 ou 50 min) e o robozinho concentrado. Pausar,
// retomar e parar; no fim toca um bipe, o robô comemora e dá para marcar a tarefa como feita (ou ganhar mais 5 min).
// O estado fica guardado no aparelho: fechar e abrir o app no meio continua de onde estava. No celular, uma
// notificação marcada para o fim avisa mesmo com o app fechado (com os botões Feito / Não deu / Adiar).
import Feather from '@expo/vector-icons/Feather';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { cancelReminder, scheduleNotice } from '../brain/notify';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { earcon } from '../voice/earcon';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';
import { Robot } from './Robot';

export type FocusTask = { tarefa_id: string; dia: string; titulo: string };
type Saved = { task: FocusTask; minutes: number; startedAt: number; pausedAt: number | null; pausedMs: number; notice: string | null };

const KEY = 'arion.foco';
const DURATIONS = [15, 25, 50];

export async function loadFocus(): Promise<FocusTask | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Saved).task : null;
  } catch {
    return null;
  }
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** Começa um foco: guarda a hora de início e marca a notificação do fim (no celular). */
async function beginFocus(task: FocusTask, minutes: number): Promise<Saved> {
  const startedAt = Date.now();
  const notice = await scheduleNotice({
    title: 'A.RION · foco terminado',
    body: `${minutes} min de "${task.titulo}". Marcar como feito?`,
    when: new Date(startedAt + minutes * 60000),
    channel: 'tarefas',
    task: { tarefa_id: task.tarefa_id, dia: task.dia, titulo: task.titulo },
  }).catch(() => null);
  return { task, minutes, startedAt, pausedAt: null, pausedMs: 0, notice };
}

export function FocusOverlay({ task, onDone, onClose }: { task: FocusTask; onDone: (t: FocusTask) => Promise<void>; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [state, setState] = useState<Saved | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [restored, setRestored] = useState(false);
  const finished = useRef(false);

  // continua um foco que estava rodando (mesma tarefa)
  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (!alive) return;
        const saved = raw ? (JSON.parse(raw) as Saved) : null;
        if (saved && saved.task.tarefa_id === task.tarefa_id && saved.task.dia === task.dia) setState(saved);
        setRestored(true);
      })
      .catch(() => alive && setRestored(true));
    return () => {
      alive = false;
    };
  }, [task]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const save = (next: Saved | null) => {
    setState(next);
    if (next) AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => undefined);
    else AsyncStorage.removeItem(KEY).catch(() => undefined);
  };

  const total = state ? state.minutes * 60000 : 0;
  const elapsed = state ? (state.pausedAt ?? now) - state.startedAt - state.pausedMs : 0;
  const left = total - elapsed;
  const over = !!state && left <= 0;

  useEffect(() => {
    if (over && !finished.current) {
      finished.current = true;
      earcon('listen');
    }
  }, [over]);

  async function start(minutes: number) {
    finished.current = false;
    save(await beginFocus(task, minutes));
  }

  async function togglePause() {
    if (!state) return;
    if (state.pausedAt) {
      // retoma: o fim anda para frente o tempo que ficou pausado
      const pausedMs = state.pausedMs + (Date.now() - state.pausedAt);
      const end = new Date(state.startedAt + pausedMs + state.minutes * 60000);
      const notice = await scheduleNotice({
        title: 'A.RION · foco terminado',
        body: `${state.minutes} min de "${task.titulo}". Marcar como feito?`,
        when: end,
        channel: 'tarefas',
        task: { tarefa_id: task.tarefa_id, dia: task.dia, titulo: task.titulo },
      }).catch(() => null);
      save({ ...state, pausedAt: null, pausedMs, notice });
    } else {
      await cancelReminder(state.notice);
      save({ ...state, pausedAt: Date.now(), notice: null });
    }
  }

  async function stop() {
    await cancelReminder(state?.notice);
    save(null);
    onClose();
  }

  async function extend() {
    if (!state) return;
    finished.current = false;
    await start(5);
  }

  async function finish() {
    await cancelReminder(state?.notice);
    save(null);
    await onDone(task);
  }

  return (
    <View style={styles.backdrop}>
      <FadeIn from="scale" style={styles.panel}>
        <Robot size={70} body mood={over ? 'happy' : state && !state.pausedAt ? 'typing' : 'idle'} celebrate={over ? 1 : 0} interactive={false} />
        <Text style={styles.kicker}>{over ? 'Foco terminado! 🎉' : state ? (state.pausedAt ? 'Pausado' : 'Concentrado em') : 'Modo foco'}</Text>
        <Text style={styles.task} numberOfLines={2}>
          {task.titulo}
        </Text>

        {!state && restored ? (
          <>
            <Text style={styles.muted}>Quanto tempo de foco?</Text>
            <View style={styles.row}>
              {DURATIONS.map((m) => (
                <AnimatedButton key={m} variant={m === 25 ? 'accent' : 'outline'} onPress={() => void start(m)} style={styles.duration} accessibilityLabel={`Focar ${m} minutos`}>
                  {() => <Text style={m === 25 ? styles.primaryText : styles.secondaryText}>{m} min</Text>}
                </AnimatedButton>
              ))}
            </View>
            <AnimatedButton variant="ghost" onPress={onClose} style={styles.link} accessibilityLabel="Cancelar">
              {(h) => <Text style={[styles.muted, h && { color: colors.ink }]}>Cancelar</Text>}
            </AnimatedButton>
          </>
        ) : null}

        {state && !over ? (
          <>
            <Text style={styles.clock}>{mmss(left)}</Text>
            <View style={styles.progress}>
              <View style={[styles.progressFill, { width: `${Math.min(100, Math.max(0, (100 * elapsed) / total))}%` }]} />
            </View>
            <View style={styles.row}>
              <AnimatedButton variant="outline" onPress={() => void togglePause()} style={styles.duration} accessibilityLabel={state.pausedAt ? 'Retomar' : 'Pausar'}>
                {() => (
                  <>
                    <Feather name={state.pausedAt ? 'play' : 'pause'} size={15} color={colors.ink} />
                    <Text style={styles.secondaryText}>{state.pausedAt ? 'Retomar' : 'Pausar'}</Text>
                  </>
                )}
              </AnimatedButton>
              <AnimatedButton variant="outline" onPress={() => void stop()} style={styles.duration} accessibilityLabel="Parar o foco">
                {() => (
                  <>
                    <Feather name="square" size={14} color={colors.danger} />
                    <Text style={[styles.secondaryText, { color: colors.danger }]}>Parar</Text>
                  </>
                )}
              </AnimatedButton>
            </View>
            <Text style={styles.muted}>Pode fechar o app: o foco continua e o A.RION avisa quando terminar.</Text>
          </>
        ) : null}

        {over ? (
          <View style={styles.row}>
            <AnimatedButton variant="accent" onPress={() => void finish()} style={styles.wide} accessibilityLabel="Marcar como feita">
              {() => (
                <>
                  <Feather name="check" size={16} color={colors.onAccent} />
                  <Text style={styles.primaryText}>Marcar como feita</Text>
                </>
              )}
            </AnimatedButton>
            <AnimatedButton variant="outline" onPress={() => void extend()} style={styles.duration} accessibilityLabel="Mais 5 minutos">
              {() => <Text style={styles.secondaryText}>+5 min</Text>}
            </AnimatedButton>
            <AnimatedButton variant="ghost" onPress={() => void stop()} style={styles.duration} accessibilityLabel="Fechar">
              {(h) => <Text style={[styles.muted, h && { color: colors.ink }]}>Fechar</Text>}
            </AnimatedButton>
          </View>
        ) : null}
      </FadeIn>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.bg, backgroundImage: c.heroGlow, alignItems: 'center', justifyContent: 'center', padding: 20, zIndex: 60 },
    panel: { width: '100%', maxWidth: 460, alignItems: 'center', gap: 14 },
    kicker: { fontFamily: fonts.sans, color: c.accentText, fontSize: 13, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
    task: { fontFamily: fonts.sans, color: c.ink, fontSize: 24, fontWeight: '700', textAlign: 'center', letterSpacing: -0.3 },
    clock: { fontFamily: fonts.sans, color: c.ink, fontSize: 72, fontWeight: '800', letterSpacing: -2, fontVariant: ['tabular-nums'] },
    progress: { width: '100%', height: 8, borderRadius: 99, backgroundColor: c.line, overflow: 'hidden' },
    progressFill: { height: '100%', borderRadius: 99, backgroundColor: c.accent, backgroundImage: c.gradient },
    row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
    duration: { height: 46, minWidth: 96, borderRadius: 14, paddingHorizontal: 16, gap: 6 },
    wide: { height: 46, borderRadius: 14, paddingHorizontal: 20, gap: 8 },
    link: { height: 36, borderRadius: 10, paddingHorizontal: 12 },
    primaryText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 15, fontWeight: '700' },
    secondaryText: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, textAlign: 'center' },
  });
