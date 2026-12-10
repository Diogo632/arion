// Estrutura do app no estilo do Claude: barra lateral com o histórico (fixa no PC, gaveta deslizante no
// celular) e, ao lado, a conversa ou as configurações. Aqui também se escolhe o cérebro (no aparelho ou
// no PC) e se cuida da sincronização com o PC (botão e automática depois das 3h).
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Animated, AppState, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import {
  ApiError,
  type Conversation,
  type Project,
  type Reminder,
  type RoutineRun,
  type RoutineView,
  type TaskAlert,
  type TaskDay,
} from './api';
import { ProjectDialog } from './components/ProjectDialog';
import { ShortcutsHelp } from './components/ShortcutsHelp';
import { registerDailySync } from './brain/backgroundSync';
import { makePhoneBrain } from './brain/makePhoneBrain';
import { onTaskResponse, scheduleNotice } from './brain/notify';
import type { PhoneBrain } from './brain/phoneBrain';
import { RemoteBrain } from './brain/remote';
import type { Brain, SyncStatus, SyncView } from './brain/types';
import { ChatScreen } from './ChatScreen';
import { ConfigScreen } from './ConfigScreen';
import { Sidebar } from './components/Sidebar';
import type { HealthControl } from './components/HealthCard';
import { PREVIEW_TEXT, type VoiceControl } from './components/VoicePicker';
import { canSpeak } from './voice/speech';
import { MemoryScreen } from './MemoryScreen';
import { RemindersScreen } from './RemindersScreen';
import { TasksScreen, type AskReason } from './TasksScreen';
import { StudyScreen } from './StudyScreen';
import { TaskToasts } from './components/TaskToasts';
import { UpdateToast } from './components/UpdateToast';
import { pushTasksWidget } from './widgets/snapshot';
import { CheckinCard } from './components/CheckinCard';
import { FocusOverlay, loadFocus, type FocusTask } from './components/FocusOverlay';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { applyAppUpdate, checkForAppUpdate } from './appUpdates';
import { robotLines, robotReact } from './robotBus';
import { RoutineScreen } from './RoutineScreen';
import { RoutineDialog } from './components/RoutineDialog';
import { RoutineToasts } from './components/RoutineToasts';
import { markRoutinesSeen, routineSummary, routinesSeenUntil } from './routineSeen';
import { ReminderToasts } from './components/ReminderToasts';
import type { PersonalityControl } from './components/PersonalityCard';
import { earcon } from './voice/earcon';
import { downloadText, notify } from './dialogs';
import { type AppSettings, loadPrefs, loadSavedSettings, saveCurrent, usable } from './storage';
import { layout, nativeDriver, type Palette } from './theme';
import { useStyles } from './ThemeContext';
import { useAnimatedValue } from './useAnimatedValue';

function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const styles = useStyles(makeStyles);
  const t = useAnimatedValue(0);
  useEffect(() => {
    Animated.spring(t, { toValue: open ? 1 : 0, useNativeDriver: nativeDriver, speed: 18, bounciness: 4 }).start();
  }, [open, t]);
  const translateX = t.interpolate({ inputRange: [0, 1], outputRange: [-layout.sidebar - 20, 0] });
  const opacity = t.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: open ? 'auto' : 'none' }]}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Fechar barra lateral" />
      </Animated.View>
      <Animated.View style={[styles.drawer, { transform: [{ translateX }] }]}>{children}</Animated.View>
    </View>
  );
}

export function Shell() {
  const styles = useStyles(makeStyles);
  const { width } = useWindowDimensions();
  const wide = width >= layout.wideBreakpoint;
  const [saved, setSaved] = useState<AppSettings | null>(null); // o que está salvo (pode estar incompleto)
  const [name, setName] = useState('');
  const [screen, setScreen] = useState<'chat' | 'config' | 'memories' | 'reminders' | 'routine' | 'tasks' | 'study'>('chat');
  const [taskCount, setTaskCount] = useState(0); // tarefas de hoje (e de ontem) ainda sem resposta
  const [taskToasts, setTaskToasts] = useState<TaskAlert[]>([]);
  const [askReason, setAskReason] = useState<AskReason>(null); // abrir Tarefas perguntando o motivo do "não deu"
  const [tasksKey, setTasksKey] = useState(0);
  const [updateReady, setUpdateReady] = useState(false); // versão nova do app baixada (EAS Update)
  const [checkin, setCheckin] = useState<null | { pending: TaskDay[] }>(null); // check-in da noite aberto
  const [focus, setFocus] = useState<FocusTask | null>(null); // modo foco (pomodoro) aberto
  useEffect(() => {
    loadFocus()
      .then((t) => t && setFocus(t)) // um foco que estava rodando continua ao abrir o app
      .catch(() => undefined);
  }, []);
  const [routines, setRoutines] = useState<RoutineView[]>([]);
  const [routineId, setRoutineId] = useState<string | null>(null); // rotina aberta na tela
  const [routineDialog, setRoutineDialog] = useState<RoutineView | 'new' | null>(null);
  const [routineToasts, setRoutineToasts] = useState<RoutineRun[]>([]); // rotinas que terminaram
  const [reminderCount, setReminderCount] = useState(0);
  const [toasts, setToasts] = useState<Reminder[]>([]); // lembretes chegando na hora
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [query, setQuery] = useState(''); // busca na barra lateral
  const [results, setResults] = useState<Conversation[] | null>(null);
  const [currentId, setCurrentId] = useState<string | undefined>();
  const [chatKey, setChatKey] = useState(0); // muda só quando você troca de conversa: recria a tela
  const [sidebarChoice, setSidebarChoice] = useState<boolean | null>(null); // null = padrão da tela
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const syncingRef = useRef(false);
  const sidebarOpen = sidebarChoice ?? wide;
  const [projects, setProjects] = useState<Project[]>([]);
  const [newProject, setNewProject] = useState<string | undefined>(); // conversa nova começando num projeto
  const [projectDialog, setProjectDialog] = useState<Project | 'new' | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const searchRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    Promise.all([loadSavedSettings(), loadPrefs()]).then(([s, prefs]) => {
      setSaved(s);
      setName(prefs.name);
      setCurrentId(prefs.current);
      setScreen(usable(s) ? 'chat' : 'config');
    });
  }, []);

  const settings = saved && usable(saved) ? saved : null;
  const brainMode = settings?.mode;
  const pcUrl = settings?.url ?? '';
  const pcToken = settings?.token ?? '';
  const remote = useMemo<Brain | null>(
    () => (brainMode === 'pc' ? new RemoteBrain({ url: pcUrl, token: pcToken }) : null),
    [brainMode, pcUrl, pcToken],
  );
  // o cérebro do celular abre o banco do aparelho (assíncrono)
  const phoneKey = settings?.mode === 'local' ? [settings.geminiKey, settings.url, settings.token, name].join('|') : null;
  const [phone, setPhone] = useState<{ key: string; brain: PhoneBrain | null } | null>(null);
  useEffect(() => {
    if (!phoneKey || !settings) return;
    let alive = true;
    makePhoneBrain(settings, name)
      .then((b) => alive && setPhone({ key: phoneKey, brain: b }))
      .catch(() => alive && setPhone({ key: phoneKey, brain: null }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phoneKey]);
  const local = phone && phone.key === phoneKey ? phone.brain : null;
  const opening = !!phoneKey && phone?.key !== phoneKey;
  const brain: Brain | null = remote ?? local;
  // escolha da voz nas Configurações (servidor do PC + navegador)
  const voiceControl = useMemo<VoiceControl | undefined>(() => {
    if (!brain?.voiceInfo || !brain.chooseVoice || !brain.speak || !canSpeak()) return undefined;
    return {
      info: () => brain.voiceInfo!(),
      choose: (id) => brain.chooseVoice!(id),
      preview: (id) => brain.speak!(PREVIEW_TEXT, undefined, id),
    };
  }, [brain]);
  const healthControl = useMemo<HealthControl | undefined>(() => {
    if (!brain?.health || !brain.backupNow) return undefined;
    return { load: () => brain.health!(), backupNow: () => brain.backupNow!() };
  }, [brain]);

  const personalityControl = useMemo<PersonalityControl | undefined>(() => {
    if (!brain?.getProfile || !brain.saveProfile) return undefined;
    return { load: () => brain.getProfile!(), save: (p) => brain.saveProfile!(p) };
  }, [brain]);

  const refresh = useCallback(() => {
    brain
      ?.conversations()
      .then(setConversations)
      .catch(() => undefined);
    brain
      ?.projects?.()
      .then(setProjects)
      .catch(() => undefined);
    local
      ?.syncStatus()
      .then(setSyncStatus)
      .catch(() => undefined);
    brain
      ?.routines?.()
      .then(setRoutines)
      .catch(() => undefined);
    brain
      ?.listReminders?.()
      .then((list) => setReminderCount(list.length))
      .catch(() => undefined);
    if (brain) void pushTasksWidget(brain); // widget da tela inicial (celular)
    Promise.all([brain?.taskDay?.() ?? [], brain?.overdueTasks?.() ?? []])
      .then(([day, late]) => {
        const keys = new Set([...day.filter((t) => t.status === 'pendente'), ...late].map((t) => `${t.tarefa_id}|${t.dia}`));
        setTaskCount(keys.size);
      })
      .catch(() => undefined);
  }, [brain, local]);

  // "Adiar 30 min": o aviso na tela volta depois e, no celular, uma notificação nova é marcada para daqui a 30 min
  const snoozeTask = useCallback(
    (id: string, dia: string, titulo: string) => {
      brain
        ?.snoozeTask?.(id, dia, 30)
        .then(() => robotReact('cheer', 'Combinado, te lembro em 30 min ⏰'))
        .catch(() => undefined);
      void scheduleNotice({
        title: 'A.RION · cobrança',
        body: `E aí, deu para fazer "${titulo}"?`,
        when: new Date(Date.now() + 30 * 60000),
        channel: 'tarefas',
        task: { tarefa_id: id, dia, titulo },
      }).catch(() => null);
    },
    [brain],
  );

  const openTasks = useCallback((reason: AskReason = null) => {
    setAskReason(reason);
    setTasksKey((k) => k + 1);
    setScreen('tasks');
  }, []);

  // Check-in da noite: a partir das 22h, se ainda não respondeu hoje (e não tocou em "Agora não" hoje)
  const openCheckin = useCallback(
    async (force = false) => {
      if (!brain?.checkinToday) return;
      const day = new Date();
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      if (!force) {
        if (day.getHours() < 22) return;
        if ((await AsyncStorage.getItem('arion.checkinAdiado').catch(() => null)) === key) return;
      }
      const today = await brain.checkinToday().catch(() => null);
      if (!today || today.checkin) return;
      const pending = ((await brain.taskDay?.().catch(() => [])) ?? []).filter((t) => t.status === 'pendente');
      setCheckin((current) => current ?? { pending });
    },
    [brain],
  );
  useEffect(() => {
    const first = setTimeout(() => void openCheckin(), 1500); // depois que a tela inicial aparece
    const timer = setInterval(() => void openCheckin(), 60000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void openCheckin();
    });
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      sub.remove();
    };
  }, [openCheckin]);

  // Tarefas: avisos na hora e as cobranças (o app confere a cada 30 s); no celular, o Android também avisa sozinho
  useEffect(() => {
    if (!brain?.taskAlerts) return;
    let alive = true;
    const check = () => {
      brain.taskAlerts!()
        .then((alerts) => {
          if (!alive || !alerts.length) return;
          setTaskToasts((current) =>
            [...current.filter((c) => !alerts.some((a) => a.tarefa_id === c.tarefa_id && a.dia === c.dia)), ...alerts].slice(-4),
          );
          for (const a of alerts) announceTask(brain, a);
          robotReact('alert', alerts[0].tipo === 'hora' ? `Hora de: ${alerts[0].titulo}` : `E aí, fez "${alerts[0].titulo}"?`);
          refresh();
        })
        .catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 30000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      alive = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [brain, refresh]);

  // Versão nova do app (sem APK): procura ao abrir e ao voltar para o app (no máximo a cada 30 min)
  useEffect(() => {
    let alive = true;
    const check = () => {
      checkForAppUpdate()
        .then((ready) => alive && ready && setUpdateReady(true))
        .catch(() => undefined);
    };
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);

  // Botões "Feito" / "Não deu" das notificações de tarefa (celular)
  useEffect(() => {
    if (!brain?.checkTask) return;
    return onTaskResponse((r) => {
      if (r.acao === 'feito') {
        brain.checkTask!(r.tarefa_id, 'feito', '', r.dia)
          .then(() => {
            robotReact('party', robotLines.done());
            refresh();
          })
          .catch(() => undefined);
      } else if (r.acao === 'adiar') snoozeTask(r.tarefa_id, r.dia, r.titulo || 'a tarefa');
      else if (r.acao === 'checkin') void openCheckin(true);
      else openTasks(r.acao === 'nao_deu' ? { tarefa_id: r.tarefa_id, dia: r.dia } : null);
    });
  }, [brain, refresh, openTasks, snoozeTask, openCheckin]);

  // Rotinas: no celular (cérebro do aparelho), roda as que o PC deixou passar; e avisa quando qualquer uma terminar
  useEffect(() => {
    if (!brain?.routineRunsSince) return;
    let alive = true;
    const check = async () => {
      try {
        if (local) await local.runDueRoutines().catch(() => []);
        const since = await routinesSeenUntil();
        const fresh = (await brain.routineRunsSince!(since)).filter((r) => r.fim > since);
        if (!alive || !fresh.length) return;
        await markRoutinesSeen(fresh.reduce((m, r) => (r.fim > m ? r.fim : m), since));
        setRoutineToasts((list) => [...list, ...fresh.filter((r) => !list.some((x) => x.id === r.id))].slice(-4));
        robotReact('happy', fresh.length === 1 ? `Rotina pronta: ${fresh[0].rotina_nome}` : 'Rotinas prontas!');
        for (const r of fresh) announceRoutine(r);
        refresh();
      } catch {
        // PC fora do ar: tenta de novo depois
      }
    };
    void check();
    const timer = setInterval(() => void check(), 30000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => {
      alive = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [brain, local, refresh]);

  // Lembretes que chegaram na hora: aviso no topo, notificação do navegador e a voz do A.RION
  useEffect(() => {
    if (!brain?.dueReminders) return;
    let alive = true;
    const check = () => {
      brain.dueReminders!()
        .then((due) => {
          if (!alive || !due.length) return;
          setToasts((current) => [...current, ...due.filter((d) => !current.some((c) => c.id === d.id))]);
          robotReact('alert', due.length === 1 ? `Lembrete: ${due[0].texto}` : `${due.length} lembretes!`);
          for (const r of due) announceReminder(brain, r);
        })
        .catch(() => undefined);
      // agenda do Google: compromisso começando em 15 min vira um aviso igual ao do lembrete
      brain
        .agendaAlerts?.()
        .then((events) => {
          if (!alive || !events.length) return;
          const asReminders: Reminder[] = events.map((e) => ({
            id: `agenda:${e.id}`,
            texto: `${e.titulo}${e.local ? ` · ${e.local}` : ''}`,
            quando: e.inicio,
            quando_texto: `agenda · às ${e.inicio.slice(11, 16)}`,
            concluido: false,
            avisado: true,
            atrasado: false,
          }));
          setToasts((current) => [...current, ...asReminders.filter((d) => !current.some((c) => c.id === d.id))]);
          robotReact('alert', `Daqui a 15 min: ${events[0].titulo}`);
          for (const r of asReminders) announceReminder(brain, r);
        })
        .catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [brain]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // busca nas conversas (título e texto das mensagens), esperando você parar de digitar
  const runSearch = useCallback(
    (q: string) => {
      const term = q.trim();
      if (!term || !brain?.searchConversations) {
        setResults(null);
        return;
      }
      brain
        .searchConversations(term)
        .then(setResults)
        .catch(() => setResults([]));
    },
    [brain],
  );

  useEffect(() => {
    const timer = setTimeout(() => runSearch(query), query.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  // manual = botão "Sincronizar agora"; senão só se a de hoje (depois das 3h) ainda não deu certo
  const runSync = useCallback(
    async (manual: boolean) => {
      if (!local || !local.pc || syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      try {
        const r = manual ? await local.sync() : await local.syncIfDue();
        if (manual && r) {
          if (r.ok) {
            notify(
              'Sincronizado com o PC',
              `Enviados: ${r.enviadas} itens${r.anexos ? ` (${r.anexos} arquivos)` : ''}. Recebidos do PC: ${r.recebidas}.`,
            );
          } else {
            notify('Não consegui sincronizar', r.erro ?? 'Erro desconhecido.');
          }
        }
      } catch (e) {
        if (manual) notify('Não consegui sincronizar', e instanceof ApiError ? e.message : 'Erro desconhecido.');
      } finally {
        syncingRef.current = false;
        setSyncing(false);
        refresh();
      }
    },
    [local, refresh],
  );

  // sincronização automática: ao abrir o app, ao voltar para ele e pela tarefa em segundo plano (Android).
  // Na primeira vez também copia as chaves das IAs do PC.
  useEffect(() => {
    if (brain) registerDailySync(); // segundo plano: sincronização das 3h, rotinas e avisos
  }, [brain]);

  useEffect(() => {
    if (!local || !local.pc) return;
    const check = () => {
      runSync(false).catch(() => undefined);
    };
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [local, runSync]);

  function closeIfNarrow() {
    if (!wide) setSidebarChoice(false);
  }

  function openConversation(id: string) {
    setCurrentId(id);
    saveCurrent(id);
    setChatKey((k) => k + 1);
    setScreen('chat');
    closeIfNarrow();
  }

  function newConversation(project?: string) {
    if (brain && currentId) brain.reflect(currentId).catch(() => undefined); // guarda o que importa da anterior
    setNewProject(project);
    setCurrentId(undefined);
    saveCurrent(undefined);
    setChatKey((k) => k + 1);
    setScreen('chat');
    closeIfNarrow();
  }

  // fixar, mudar de projeto: mostra na hora; se o servidor recusar, a lista volta ao que era
  async function organize(id: string, changes: { fixada?: boolean; projeto?: string }) {
    if (!brain?.organizeConversation) return;
    const apply = (list: Conversation[]) =>
      list.map((c) =>
        c.id === id
          ? {
              ...c,
              ...(changes.fixada !== undefined ? { fixada: changes.fixada } : {}),
              ...(changes.projeto !== undefined ? { projeto: changes.projeto || null } : {}),
            }
          : c,
      );
    setConversations(apply);
    setResults((r) => (r ? apply(r) : r));
    try {
      await brain.organizeConversation(id, changes);
    } catch (e) {
      notify('Não consegui organizar a conversa', e instanceof ApiError ? e.message : 'Erro desconhecido.');
    }
    refresh();
  }

  async function exportConversation(id: string) {
    if (!brain?.exportConversation) return;
    try {
      const { filename, text } = await brain.exportConversation(id);
      if (!downloadText(filename, text)) {
        await Clipboard.setStringAsync(text); // no celular: vai para a área de transferência
        notify('Conversa copiada', 'O texto da conversa (em Markdown) foi copiado. Cole onde quiser.');
      }
    } catch (e) {
      notify('Não consegui exportar', e instanceof ApiError ? e.message : 'Erro desconhecido.');
    }
  }

  async function saveProject(name: string, instructions: string) {
    if (!brain?.saveProject) return;
    const current = projectDialog && projectDialog !== 'new' ? projectDialog : null;
    if (current) {
      await brain.saveProject(current.nome, { instrucoes: instructions, novo_nome: name !== current.nome ? name : undefined });
      if (newProject === current.nome) setNewProject(name);
    } else {
      await brain.saveProject(name, { instrucoes: instructions });
    }
    refresh();
  }

  async function deleteProject(name: string) {
    if (!brain?.deleteProject) return;
    try {
      await brain.deleteProject(name);
    } catch (e) {
      notify('Não consegui apagar o projeto', e instanceof ApiError ? e.message : 'Erro desconhecido.');
    }
    if (newProject === name) setNewProject(undefined);
    refresh();
  }

  // Atalhos gerais (no PC): Ctrl+Shift+O nova conversa, Ctrl+K buscar, Ctrl+B barra lateral, Ctrl+/ atalhos
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    shortcutRef.current = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey && key === 'o') {
        e.preventDefault();
        newConversation();
      } else if (!e.shiftKey && key === 'k') {
        e.preventDefault();
        setSidebarChoice(true);
        setTimeout(() => searchRef.current?.focus(), 60);
      } else if (!e.shiftKey && key === 'b') {
        e.preventDefault();
        setSidebarChoice((v) => !(v ?? wide));
      } else if (key === '/' || key === ';') {
        e.preventDefault();
        setShowShortcuts((s) => !s);
      }
    };
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function renameConversation(id: string, title: string) {
    if (!brain?.renameConversation) return;
    // mostra o nome novo na hora; se o servidor recusar, a lista volta ao que era
    const apply = (list: Conversation[]) => list.map((c) => (c.id === id ? { ...c, titulo: title } : c));
    setConversations(apply);
    setResults((r) => (r ? apply(r) : r));
    try {
      await brain.renameConversation(id, title);
    } catch (e) {
      notify('Não consegui renomear', e instanceof ApiError ? e.message : 'Erro desconhecido.');
    }
    refresh();
  }

  async function deleteConversation(id: string) {
    if (!brain?.deleteConversation) return;
    try {
      await brain.deleteConversation(id);
    } catch (e) {
      notify('Não consegui apagar', e instanceof ApiError ? e.message : 'Erro desconhecido.');
      return;
    }
    setConversations((list) => list.filter((c) => c.id !== id));
    setResults((r) => (r ? r.filter((c) => c.id !== id) : r));
    if (id === currentId) {
      setCurrentId(undefined);
      saveCurrent(undefined);
      setChatKey((k) => k + 1);
    }
    refresh();
  }

  if (!saved || opening) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={styles.spinner.color} />
      </View>
    );
  }

  const sync: SyncView | undefined = local?.pc ? { syncing, status: syncStatus, run: () => runSync(true) } : undefined;

  const sidebar = (
    <Sidebar
      conversations={results ?? conversations}
      currentId={currentId}
      name={name}
      sync={sync}
      query={query}
      onQuery={setQuery}
      onNew={() => newConversation()}
      onOpen={openConversation}
      onRename={brain?.renameConversation ? renameConversation : undefined}
      onDelete={brain?.deleteConversation ? deleteConversation : undefined}
      onPin={brain?.organizeConversation ? (id, fixada) => organize(id, { fixada }) : undefined}
      onMove={brain?.organizeConversation ? (id, projeto) => organize(id, { projeto }) : undefined}
      onExport={brain?.exportConversation ? exportConversation : undefined}
      projects={projects}
      newProject={newProject}
      onNewInProject={brain?.organizeConversation ? (p) => newConversation(p) : undefined}
      onNewProject={brain?.saveProject ? () => setProjectDialog('new') : undefined}
      onEditProject={brain?.saveProject ? (p) => setProjectDialog(p) : undefined}
      onDeleteProject={brain?.deleteProject ? deleteProject : undefined}
      routines={routines}
      onNewRoutine={brain?.saveRoutine ? () => setRoutineDialog('new') : undefined}
      onOpenRoutine={(id) => {
        setRoutineId(id);
        setScreen('routine');
        closeIfNarrow();
      }}
      activeRoutine={screen === 'routine' ? (routineId ?? undefined) : undefined}
      searchRef={searchRef}
      onMemories={
        brain?.listMemories
          ? () => {
              setScreen('memories');
              closeIfNarrow();
            }
          : undefined
      }
      memoriesActive={screen === 'memories'}
      onReminders={
        brain?.listReminders
          ? () => {
              setScreen('reminders');
              closeIfNarrow();
            }
          : undefined
      }
      remindersActive={screen === 'reminders'}
      reminderCount={reminderCount}
      onTasks={
        brain?.tasks
          ? () => {
              openTasks();
              closeIfNarrow();
            }
          : undefined
      }
      tasksActive={screen === 'tasks'}
      taskCount={taskCount}
      onStudy={
        brain?.studySession
          ? () => {
              setScreen('study');
              closeIfNarrow();
            }
          : undefined
      }
      studyActive={screen === 'study'}
      onSettings={() => {
        setScreen('config');
        closeIfNarrow();
      }}
      onCollapse={() => setSidebarChoice(false)}
    />
  );

  const main =
    screen === 'config' || !brain ? (
      <ConfigScreen
        initial={saved}
        initialName={name}
        sync={sync}
        loadStats={brain ? () => brain.stats() : undefined}
        voice={voiceControl}
        health={healthControl}
        personality={personalityControl}
        agenda={
          brain?.agendaStatus && brain.setAgendaUrl
            ? {
                status: () => brain.agendaStatus!(),
                connect: (url) => brain.setAgendaUrl!(url),
                disconnect: brain.clearAgenda ? () => brain.clearAgenda!() : undefined,
              }
            : undefined
        }
        onSaved={(s, n) => {
          const modeChanged = s.mode !== saved.mode;
          setSaved(s);
          setName(n);
          if (modeChanged) {
            // conversas de um cérebro não existem no outro
            setCurrentId(undefined);
            saveCurrent(undefined);
            setChatKey((k) => k + 1);
          }
          setScreen('chat');
        }}
        onBack={brain ? () => setScreen('chat') : undefined}
      />
    ) : screen === 'memories' ? (
      <MemoryScreen brain={brain} sidebarVisible={wide && sidebarOpen} onOpenSidebar={() => setSidebarChoice(true)} />
    ) : screen === 'routine' && routineId ? (
      <RoutineScreen
        key={routineId}
        brain={brain}
        routineId={routineId}
        sidebarVisible={wide && sidebarOpen}
        onOpenSidebar={() => setSidebarChoice(true)}
        onEdit={(r) => setRoutineDialog(r)}
        onChanged={refresh}
      />
    ) : screen === 'study' ? (
      <StudyScreen brain={brain} sidebarVisible={wide && sidebarOpen} onOpenSidebar={() => setSidebarChoice(true)} onChanged={refresh} />
    ) : screen === 'tasks' ? (
      <TasksScreen
        key={tasksKey}
        brain={brain}
        sidebarVisible={wide && sidebarOpen}
        onOpenSidebar={() => setSidebarChoice(true)}
        onChanged={refresh}
        askReason={askReason}
        onFocus={(t) => setFocus({ tarefa_id: t.tarefa_id, dia: t.dia, titulo: t.titulo })}
      />
    ) : screen === 'reminders' ? (
      <RemindersScreen
        brain={brain}
        sidebarVisible={wide && sidebarOpen}
        onOpenSidebar={() => setSidebarChoice(true)}
        onChanged={refresh}
      />
    ) : (
      <ChatScreen
        key={`${brain.kind}-${chatKey}`}
        brain={brain}
        initialConversationId={currentId}
        title={conversations.find((c) => c.id === currentId)?.titulo}
        name={name}
        sidebarVisible={wide && sidebarOpen}
        onOpenSidebar={() => setSidebarChoice(true)}
        onNewChat={() => newConversation()}
        project={newProject}
        onConversationStarted={(id) => {
          setCurrentId(id);
          saveCurrent(id);
          if (id) refresh(); // a conversa nova já aparece na barra lateral
        }}
        onActivity={refresh}
        onOpenRoutine={(id) => {
          setRoutineId(id);
          setScreen('routine');
        }}
        onOpenTasks={brain.tasks ? () => openTasks() : undefined}
        onTasksChanged={refresh}
        onOpenMemory={(m) => {
          if (m.origem === 'conversa' && m.ref) openConversation(m.ref);
          else if (m.origem === 'memoria' && brain.listMemories) setScreen('memories');
        }}
      />
    );

  return (
    <View style={styles.root}>
      {wide && sidebarOpen ? sidebar : null}
      <View style={styles.main}>{main}</View>
      {!wide && brain ? (
        <Drawer open={sidebarOpen} onClose={() => setSidebarChoice(false)}>
          {sidebar}
        </Drawer>
      ) : null}
      <ReminderToasts
        items={toasts}
        onDone={(r) => {
          setToasts((list) => list.filter((x) => x.id !== r.id));
          if (!r.id.startsWith('agenda:'))
            brain
              ?.completeReminder?.(r.id)
              .then(refresh)
              .catch(() => undefined);
        }}
        onClose={(r) => setToasts((list) => list.filter((x) => x.id !== r.id))}
      />
      <TaskToasts
        items={taskToasts}
        onDone={(t) => {
          setTaskToasts((list) => list.filter((x) => !(x.tarefa_id === t.tarefa_id && x.dia === t.dia)));
          brain
            ?.checkTask?.(t.tarefa_id, 'feito', '', t.dia)
            .then(() => {
              robotReact('party', robotLines.done());
              refresh();
            })
            .catch(() => undefined);
        }}
        onFailed={(t) => {
          setTaskToasts((list) => list.filter((x) => !(x.tarefa_id === t.tarefa_id && x.dia === t.dia)));
          openTasks({ tarefa_id: t.tarefa_id, dia: t.dia });
          closeIfNarrow();
        }}
        onSnooze={(t) => {
          setTaskToasts((list) => list.filter((x) => !(x.tarefa_id === t.tarefa_id && x.dia === t.dia)));
          snoozeTask(t.tarefa_id, t.dia, t.titulo);
        }}
        onClose={(t) => setTaskToasts((list) => list.filter((x) => x !== t))}
      />
      <RoutineToasts
        items={routineToasts}
        onOpen={(r) => {
          setRoutineToasts((list) => list.filter((x) => x.id !== r.id));
          setRoutineId(r.rotina_id);
          setScreen('routine');
          closeIfNarrow();
        }}
        onClose={(r) => setRoutineToasts((list) => list.filter((x) => x.id !== r.id))}
      />
      {routineDialog && brain?.saveRoutine ? (
        <RoutineDialog
          routine={routineDialog === 'new' ? null : routineDialog}
          projects={projects}
          onSave={async (input, id) => {
            const saved = await brain.saveRoutine!(input, id);
            refresh();
            setRoutineId(saved.id);
            setScreen('routine');
          }}
          onDelete={
            brain.deleteRoutine
              ? async (id) => {
                  await brain.deleteRoutine!(id);
                  if (routineId === id) {
                    setRoutineId(null);
                    setScreen('chat');
                  }
                  refresh();
                }
              : undefined
          }
          onClose={() => setRoutineDialog(null)}
        />
      ) : null}
      {projectDialog ? (
        <ProjectDialog
          project={projectDialog === 'new' ? null : projectDialog}
          onSave={saveProject}
          onClose={() => setProjectDialog(null)}
        />
      ) : null}
      {showShortcuts ? <ShortcutsHelp onClose={() => setShowShortcuts(false)} /> : null}
      {focus ? (
        <FocusOverlay
          task={focus}
          onClose={() => setFocus(null)}
          onDone={async (t) => {
            await brain?.checkTask?.(t.tarefa_id, 'feito', '', t.dia).catch(() => undefined);
            setFocus(null);
            robotReact('party', 'Foco concluído! 🎯');
            refresh();
            setTasksKey((k) => k + 1);
          }}
        />
      ) : null}
      {checkin && brain?.saveCheckin ? (
        <CheckinCard
          name={name}
          pending={checkin.pending}
          onSave={async (humor, nota) => {
            await brain.saveCheckin!(humor, nota);
            setCheckin(null);
            robotReact(
              humor >= 4 ? 'love' : humor <= 2 ? 'cheer' : 'happy',
              humor >= 4 ? 'Que bom! 💚' : humor <= 2 ? 'Amanhã é outro dia 💪' : 'Anotado. Boa noite! 🌙',
            );
            refresh();
          }}
          onTask={async (t, status) => {
            await brain.checkTask?.(t.tarefa_id, status, '', t.dia);
            refresh();
          }}
          onLater={() => {
            const d = new Date();
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            AsyncStorage.setItem('arion.checkinAdiado', key).catch(() => undefined);
            setCheckin(null);
          }}
        />
      ) : null}
      {updateReady ? <UpdateToast onRestart={() => void applyAppUpdate()} onLater={() => setUpdateReady(false)} /> : null}
    </View>
  );
}

// Uma rotina terminou: notificação do navegador (se você permitiu) e um bipe. No celular, o Android avisa pela
// tarefa em segundo plano (e aqui, com o app aberto, aparece o aviso no topo).
function announceRoutine(r: RoutineRun) {
  if (Platform.OS !== 'web') return;
  const N = (globalThis as unknown as { Notification?: { permission: string; new (title: string, o?: object): unknown } }).Notification;
  try {
    if (N && N.permission === 'granted') {
      new N(`A.RION · rotina: ${r.rotina_nome}`, { body: routineSummary(r.resultado), icon: '/icons/icon-192.png', tag: r.id });
    }
  } catch {
    // sem notificação: o aviso na tela continua
  }
  earcon('listen');
}

// Tarefa na hora (ou a cobrança): notificação do navegador (se você permitiu), um bipe e a voz do A.RION.
function announceTask(brain: Brain, a: TaskAlert) {
  if (Platform.OS !== 'web') return;
  const text = a.tipo === 'hora' ? `Hora de: ${a.titulo}` : `Você fez ${a.titulo}?`;
  const N = (globalThis as unknown as { Notification?: { permission: string; new (title: string, o?: object): unknown } }).Notification;
  try {
    if (N && N.permission === 'granted')
      new N(a.tipo === 'hora' ? 'A.RION · tarefa' : 'A.RION · cobrança', {
        body: text,
        icon: '/icons/icon-192.png',
        tag: `${a.tarefa_id}|${a.dia}|${a.tipo}`,
      });
  } catch {
    // sem notificação: o aviso na tela continua
  }
  earcon('listen');
  brain
    .speak?.(text)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      return audio.play();
    })
    .catch(() => undefined);
}

// Na hora do lembrete: notificação do navegador (se você permitiu), um bipe e a voz do A.RION lendo o lembrete.
function announceReminder(brain: Brain, r: Reminder) {
  if (Platform.OS !== 'web') return;
  const N = (globalThis as unknown as { Notification?: { permission: string; new (title: string, o?: object): unknown } }).Notification;
  try {
    if (N && N.permission === 'granted') new N('A.RION · lembrete', { body: r.texto, icon: '/icons/icon-192.png', tag: r.id });
  } catch {
    // sem notificação: o aviso na tela continua
  }
  earcon('listen');
  brain
    .speak?.(`Lembrete: ${r.texto}`)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      return audio.play();
    })
    .catch(() => undefined);
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    root: { flex: 1, flexDirection: 'row', backgroundColor: colors.bg },
    spinner: { color: colors.accentText },
    main: { flex: 1 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
    backdrop: { backgroundColor: colors.backdrop },
    drawer: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 0,
      shadowColor: colors.shadow,
      shadowOpacity: 0.2,
      shadowRadius: 20,
      elevation: 8,
    },
  });
