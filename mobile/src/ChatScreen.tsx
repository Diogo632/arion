// Tela da conversa no estilo do Claude: saudação e caixa de mensagem no centro quando a conversa está vazia;
// depois, coluna central de leitura com a caixa de mensagem presa embaixo.
// No PC (navegador): a resposta chega em tempo real, dá para parar, e arquivos podem ser arrastados ou colados.
import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { ApiError, INTERRUPTED, type ChatResponse, type ServerMessage, type UsedMemory, type VoiceInfo } from './api';
import type { Brain, PickedFile } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { Composer, type MicControl, type Pending, type ThinkMode } from './components/Composer';
import { BriefingCard } from './components/BriefingCard';
import { ConversationPanel, type ConvoPhase } from './components/ConversationPanel';
import { FadeIn } from './components/FadeIn';
import { LiveBrowser, type LiveScreen } from './components/LiveBrowser';
import { Robot, type RobotMood } from './components/Robot';
import { MessageBubble } from './components/MessageBubble';
import type { MicState } from './components/MicButton';
import { OptionChips } from './components/OptionChips';
import { Dots } from './components/ThinkingDots';
import { notify } from './dialogs';
import { loadReadAloud, loadStickyThink, saveReadAloud, saveStickyThink, type ChatMessage } from './storage';
import { fonts, layout, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';
import { earcon } from './voice/earcon';
import { isEcho, isStopRequest } from './voice/echo';
import { isGoodbye } from './voice/goodbye';
import { canListen, startListening, type Listening } from './voice/listen';
import { canSpeak, SentenceSplitter, SpeechQueue, splitSentences } from './voice/speech';

// agradecimento no começo da mensagem (o robozinho responde com um coração)
const THANKS = /^(obrigad|valeu|vlw|perfeito|[oó]timo|show|top|massa|excelente|maravilha|muito bom|ajudou)/i;

const MAX_ATTACHMENTS = 10;
const STARTERS = {
  pergunta: '',
  opcoes: ['O que você lembra sobre mim?', 'Pesquise as notícias de hoje', 'Me ajude a organizar minha semana'],
  multipla: false,
};

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// celular (app ou navegador de tela pequena) ou PC: entra no aprendizado do estilo das respostas
function deviceKind(): 'celular' | 'pc' {
  if (Platform.OS !== 'web') return 'celular';
  return typeof window !== 'undefined' && window.innerWidth < 700 ? 'celular' : 'pc';
}

function errorText(e: unknown) {
  return e instanceof ApiError ? e.message : 'Algo deu errado. Tente de novo.';
}

function greetingFor(hour: number, name: string) {
  const g = hour < 5 ? 'Boa noite' : hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
  return name.trim() ? `${g}, ${name.trim()}` : g;
}

function assistantFrom(r: ChatResponse): ChatMessage {
  return {
    id: newId(),
    role: 'assistant',
    text: r.reply,
    messageId: r.message_id,
    sources: r.sources,
    saved: r.saved,
    options: r.options,
    model: r.model,
    seconds: r.seconds,
    pensou: r.pensou,
    memories: r.memorias_usadas,
    telas: r.telas,
    fresh: true,
  };
}

// Converte o histórico do servidor; opções antigas aparecem como respondidas pelo que você disse em seguida.
function fromServer(list: ServerMessage[]): ChatMessage[] {
  return list.map((m, i) => {
    if (m.role === 'user') return { id: m.id, role: 'user', text: m.text, attachments: m.attachments, serverId: m.id };
    const next = list.slice(i + 1).find((x) => x.role === 'user');
    const answered = m.options && next ? m.options.opcoes.filter((o) => next.text.includes(o)) : undefined;
    return {
      id: m.id,
      role: 'assistant',
      text: m.text,
      messageId: m.id,
      sources: m.sources,
      saved: m.saved,
      options: m.options,
      rating: m.rating ?? undefined,
      model: m.model,
      seconds: m.seconds,
      pensou: m.pensou,
      memories: m.memories,
      telas: m.telas,
      answered,
    };
  });
}

// Arquivo do navegador (arrastado ou colado) no formato que o envio de anexos espera.
function fromBrowserFile(file: File): PickedFile {
  return { uri: URL.createObjectURL(file), name: file.name || 'arquivo', mimeType: file.type || null, size: file.size, file };
}

// Imagens coladas chegam como "image.png": ganham um nome com o horário.
function renamePasted(file: File): File {
  if (!/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) return file;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const ext = file.name.split('.').pop();
  return new File([file], `imagem-colada-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${ext}`, {
    type: file.type,
  });
}

type CommentTarget = { message: ChatMessage; rating: 1 | -1 } | null;
type ReplyRequest = {
  message: string;
  attachmentIds: string[];
  retryOf?: string;
  speak?: boolean;
  viaVoice?: boolean;
  editOf?: string; // id no servidor da mensagem sua que está sendo editada
  userLocalId?: string; // a sua mensagem na tela, para guardar o id que o servidor der a ela
};
type Hint = { text: string; error?: boolean } | null;

export function ChatScreen({
  brain,
  initialConversationId,
  title,
  name,
  sidebarVisible,
  onOpenSidebar,
  onNewChat,
  onConversationStarted,
  onActivity,
  onOpenMemory,
  onOpenRoutine,
  onOpenTasks,
  onTasksChanged,
  project,
}: {
  project?: string; // conversa nova começando dentro deste projeto
  brain: Brain;
  initialConversationId?: string;
  title?: string;
  name: string;
  sidebarVisible: boolean;
  onOpenSidebar: () => void;
  onNewChat: () => void;
  onConversationStarted: (id: string | undefined) => void;
  onActivity: () => void;
  onOpenMemory?: (m: UsedMemory) => void; // tocar numa memória consultada: conversa antiga ou tela de Memórias
  onOpenRoutine?: (routineId: string) => void; // tocar numa rotina do resumo do dia
  onOpenTasks?: () => void; // tocar em "Tarefas de hoje" no resumo do dia
  onTasksChanged?: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [loading, setLoading] = useState(!!initialConversationId);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState(''); // o que o A.RION está fazendo agora (pesquisando, lendo…)
  const [live, setLive] = useState<{ screen: LiveScreen; steps: number } | null>(null); // janelinha do navegador
  const [pending, setPending] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const [commentTarget, setCommentTarget] = useState<CommentTarget>(null);
  const [comment, setComment] = useState('');
  const [hour] = useState(() => new Date().getHours());
  const [pendingTasks, setPendingTasks] = useState<number | null>(null); // para o robozinho comentar
  useEffect(() => {
    let alive = true;
    brain
      .taskDay?.()
      .then((day) => alive && setPendingTasks(day.filter((t) => t.status === 'pendente').length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [brain]);
  const robotGreet = useMemo(() => {
    if (pendingTasks) return pendingTasks === 1 ? 'Falta 1 tarefa hoje!' : `Faltam ${pendingTasks} tarefas hoje!`;
    if (hour >= 23 || hour < 5) return 'Tá tarde, hein? 🌙';
    return hour < 12 ? 'Bom dia! ☀️' : hour < 18 ? 'Boa tarde! 👋' : 'Boa noite! 🌙';
  }, [hour, pendingTasks]);
  const robotPhrases = useMemo(() => {
    const who = name.trim();
    const list = [
      who ? `Oi, ${who}! 👋` : 'Oi! 👋',
      'Tô aqui!',
      'Bora conversar?',
      'Me pergunta qualquer coisa',
      'Segura em mim para um carinho 😉',
      'Dois toques rápidos... 🤭',
    ];
    if (hour >= 23 || hour < 5) list.push('Já tá na hora de dormir? 😴');
    else if (hour < 9) list.push('Já tomou café? ☕');
    if (pendingTasks) list.push(pendingTasks === 1 ? 'Falta 1 tarefa hoje 💪' : `Faltam ${pendingTasks} tarefas hoje 💪`);
    else if (pendingTasks === 0) list.push('Tarefas de hoje em dia! ✓');
    return list;
  }, [hour, name, pendingTasks]);
  const [editingId, setEditingId] = useState<string | null>(null); // sua mensagem sendo editada
  const [celebrate, setCelebrate] = useState(0); // o robozinho comemora (resposta pronta, 👍)
  const [oops, setOops] = useState(0); // e fica triste (erro)
  const [love, setLove] = useState(0); // coração: 👍 ou "valeu"
  const [confused, setConfused] = useState(0); // não entendeu o que você falou
  const [surprised, setSurprised] = useState(0); // chegou um arquivo
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);
  // Rolagem "grudada" no fim: segue a resposta enquanto você está lá embaixo; se você sobe para reler, para de puxar.
  // (Antes só rolava a cada mudança de tamanho, com animação, e no teste de 28/11 parava 188 px antes do fim.)
  const stickRef = useRef(true);
  const lastOffsetRef = useRef(0);
  const scrollToBottom = () => {
    if (!stickRef.current) return;
    const go = () => {
      const list = listRef.current;
      if (!list) return;
      if (Platform.OS === 'web') {
        // no navegador a conta de "fim" da lista fica velha quando o último balão cresce: rola o elemento de verdade
        const node = list.getScrollableNode() as unknown as HTMLElement | null;
        if (node && typeof node.scrollHeight === 'number') {
          node.scrollTop = node.scrollHeight;
          return;
        }
      }
      list.scrollToEnd({ animated: false });
    };
    go();
    requestAnimationFrame(go); // o fim muda de novo quando o último balão termina de medir
    setTimeout(go, 150);
  };
  useEffect(() => {
    stickRef.current = true; // outra conversa: começa pelo fim
  }, [conversationId]);
  const abortRef = useRef<AbortController | null>(null);
  const addFilesRef = useRef<(files: PickedFile[]) => void>(() => undefined);
  // voz: o que o servidor oferece, a preferência de ler em voz alta, a frase tocando e o microfone
  const [voice, setVoice] = useState<VoiceInfo | null>(null);
  const [readAloud, setReadAloud] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [mic, setMic] = useState<MicState>('idle');
  const [hint, setHint] = useState<Hint>(null);
  const speechRef = useRef<SpeechQueue | null>(null);
  const listeningRef = useRef<Listening | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendRef = useRef<(text: string, viaVoice: boolean) => Promise<void>>(async () => undefined);
  const [thinkNext, setThinkNext] = useState<ThinkMode>(false); // botão 🧠: a próxima mensagem vai com "Pensar mais" ou com o Claude
  const thinkRef = useRef<ThinkMode>(false);
  const [thinkSticky, setThinkSticky] = useState(false); // 📌 o modo fica ligado até você desligar (guardado no aparelho)
  const stickyRef = useRef(false);
  const [claudeAvailable, setClaudeAvailable] = useState(false); // o PC tem o Claude Code (só com o cérebro do PC)
  useEffect(() => {
    let alive = true;
    // modo fixo salvo: volta ligado; Claude só se este cérebro tiver o Claude (senão vira "Pensar mais")
    Promise.all([loadStickyThink(), brain.claudeStatus?.().catch(() => null) ?? Promise.resolve(null)]).then(([saved, status]) => {
      if (!alive) return;
      const hasClaude = !!status?.disponivel;
      setClaudeAvailable(hasClaude);
      if (saved && !thinkRef.current) {
        const mode: ThinkMode = saved === 'claude' && !hasClaude ? 'gemini' : saved;
        thinkRef.current = mode;
        stickyRef.current = true;
        setThinkNext(mode);
        setThinkSticky(true);
      }
    });
    return () => {
      alive = false;
    };
  }, [brain]);
  const speakTokenRef = useRef(0); // muda quando você manda calar: frases que ainda chegarem não tocam
  // modo conversa: fase atual (null = desligado), o que ele entendeu por último e avisos da fila de voz
  const [convo, setConvo] = useState<ConvoPhase | null>(null);
  const [heard, setHeard] = useState('');
  const convoRef = useRef<ConvoPhase | null>(null);
  const speechIdleRef = useRef<() => void>(() => undefined);
  const speechStartRef = useRef<() => void>(() => undefined);
  const convoEndRef = useRef<() => void>(() => undefined);
  const turnRef = useRef(0); // cada vez sua na conversa; muda quando você fala por cima
  // falar por cima: microfone extra enquanto ele fala, se já abaixou o volume, e se está ouvindo você agora
  const bargeRef = useRef<Listening | null>(null);
  const bargeStartingRef = useRef(false);
  const duckRef = useRef(true);
  const [bargeHearing, setBargeHearing] = useState(false);
  const sendingRef = useRef(false); // "enviando" sem esperar a tela atualizar
  const lastReplyRef = useRef(''); // última fala do A.RION: o Whisper usa como contexto para entender você
  const replyDoneRef = useRef<Promise<void>>(Promise.resolve());
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const loadBriefing = useMemo(() => (brain.briefing ? (refresh?: boolean) => brain.briefing!(refresh) : undefined), [brain]);
  const loadScreenshot = useMemo(() => (brain.screenshotUrl ? (name: string) => brain.screenshotUrl!(name) : undefined), [brain]);
  const loadRoutinesToday = useMemo(() => (brain.routineRunsToday ? () => brain.routineRunsToday!() : undefined), [brain]);
  // tarefas de hoje e as de ontem sem resposta, para marcar direto no resumo do dia
  const loadTasksToday = useMemo(
    () =>
      brain.taskDay
        ? async () => {
            const [day, late] = await Promise.all([brain.taskDay!(), brain.overdueTasks?.() ?? []]);
            return [...late.filter((t) => !day.some((d) => d.dia === t.dia)), ...day];
          }
        : undefined,
    [brain],
  );
  const checkTaskQuick = useMemo(
    () =>
      brain.checkTask
        ? async (id: string, day: string) => {
            await brain.checkTask!(id, 'feito', '', day);
            onTasksChanged?.();
          }
        : undefined,
    [brain, onTasksChanged],
  );
  const loadNews = useMemo(() => (brain.news ? (refresh?: boolean) => brain.news!(refresh) : undefined), [brain]);
  const loadPreview = useMemo(() => (brain.attachmentUrl ? (id: string) => brain.attachmentUrl!(id) : undefined), [brain]);

  // abre uma conversa antiga: as mensagens vêm do servidor
  useEffect(() => {
    if (!initialConversationId) return;
    brain
      .messages(initialConversationId)
      .then((list) => setMessages(fromServer(list)))
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) {
          setConversationId(undefined);
          onConversationStarted(undefined); // a conversa sumiu: começa uma nova
        } else {
          setMessages([{ id: newId(), role: 'error', text: errorText(e) }]);
        }
      })
      .finally(() => setLoading(false));
    // só ao abrir esta tela; trocar de conversa recria a tela
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // voz: pergunta ao servidor se ele ouve e fala, e lembra se você deixou "ler em voz alta" ligado
  useEffect(() => {
    if (!brain.voiceInfo || !(canListen() || canSpeak())) return;
    let alive = true;
    brain
      .voiceInfo()
      .then((info) => alive && setVoice(info))
      .catch(() => undefined);
    loadReadAloud().then((on) => alive && setReadAloud(on));
    return () => {
      alive = false;
    };
  }, [brain]);

  useEffect(
    () => () => {
      // saiu da conversa: para de falar e de ouvir
      convoRef.current = null;
      speechRef.current?.stop();
      listeningRef.current?.cancel();
      bargeRef.current?.cancel();
      if (hintTimer.current) clearTimeout(hintTimer.current);
    },
    [],
  );

  const canRead = !!(voice?.falar && brain.speak && canSpeak());
  const canHear = !!(voice?.ouvir && brain.transcribe && canListen());

  function showHint(next: Hint, autoHideMs?: number) {
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = null;
    setHint(next);
    if (next && autoHideMs) hintTimer.current = setTimeout(() => setHint(null), autoHideMs);
  }

  function speech(): SpeechQueue | null {
    if (!canRead) return null;
    if (!speechRef.current) {
      speechRef.current = new SpeechQueue(
        (text, signal) => brain.speak!(text, signal),
        (key) => {
          setSpeakingId(key);
          if (key === null)
            speechIdleRef.current(); // terminou de falar (modo conversa volta a ouvir)
          else speechStartRef.current(); // começou a falar (modo conversa: dá para falar por cima)
        },
        (message) => showHint({ text: message, error: true }, 5000),
      );
    }
    return speechRef.current;
  }

  // sinais para o aprendizado (não atrapalham nada se o servidor não responder)
  function sendSignal(m: ChatMessage, tipo: 'copiou' | 'ouviu') {
    if (m.messageId && brain.signal) brain.signal(m.messageId, tipo).catch(() => undefined);
  }

  function markIrrelevant(m: ChatMessage, mem: UsedMemory) {
    if (!m.messageId || !mem.id || !brain.markIrrelevant) return;
    const flip = (value: boolean) =>
      patch(m.id, { memories: (m.memories ?? []).map((x) => (x.id === mem.id ? { ...x, irrelevante: value } : x)) });
    flip(true);
    brain.markIrrelevant(m.messageId, mem.id).catch(() => flip(false));
  }

  function speakMessage(m: ChatMessage) {
    const q = speech();
    if (!q) return;
    if (q.playingKey === m.id) {
      q.stop();
      return;
    }
    sendSignal(m, 'ouviu');
    q.stop();
    q.enqueue(m.id, splitSentences(m.text));
    q.end(m.id);
  }

  // lê em voz alta o resumo do dia ou as notícias de hoje (tocar de novo para)
  function speakBriefing(text: string, key: 'resumo-do-dia' | 'noticias-de-hoje' = 'resumo-do-dia') {
    const q = speech();
    if (!q) return;
    if (q.playingKey === key) {
      q.stop();
      return;
    }
    q.stop();
    q.enqueue(key, splitSentences(text));
    q.end(key);
  }

  function toggleReadAloud() {
    const next = !readAloud;
    setReadAloud(next);
    saveReadAloud(next);
    if (!next) {
      speakTokenRef.current += 1; // a resposta que ainda está chegando também para de ser lida
      speechRef.current?.stop();
    }
    showHint({ text: next ? 'Vou ler as respostas em voz alta.' : 'Leitura em voz alta desligada.' }, 2500);
  }

  async function toggleMic() {
    if (mic === 'starting' || mic === 'transcribing') return;
    if (listeningRef.current) {
      listeningRef.current.finish(); // envia o que já ouviu (ou cancela, se não ouviu nada)
      return;
    }
    speechRef.current?.stop(); // não ouvir a própria voz
    setMic('starting');
    showHint({ text: 'Abrindo o microfone…' });
    const listening = await startListening({
      onReady: (mode) => {
        setMic('listening');
        showHint({ text: mode === 'vad' ? 'Ouvindo… pode falar.' : 'Gravando… toque no microfone para enviar.' });
      },
      onSpeechStart: () => setMic('hearing'),
      onAudio: async (audio, filename) => {
        listeningRef.current = null;
        setMic('transcribing');
        showHint({ text: 'Transcrevendo…' });
        try {
          const heard = await brain.transcribe!(audio, filename, lastReplyRef.current);
          const text = heard.text.trim();
          setMic('idle');
          if (!text) {
            setConfused((n) => n + 1);
            showHint({ text: 'Não entendi. Toque no microfone e tente de novo.' }, 4000);
            return;
          }
          if (heard.uncertain) {
            setConfused((n) => n + 1);
            // não tem certeza do que ouviu: em vez de enviar errado, deixa você conferir
            setInput((current) => (current.trim() ? `${current.trim()} ${text}` : text));
            showHint({ text: 'Não tenho certeza se entendi. Confira o texto e envie (ou corrija).' }, 7000);
            return;
          }
          showHint(null);
          void sendRef.current(text, true);
        } catch (e) {
          setMic('idle');
          showHint({ text: errorText(e), error: true }, 6000);
        }
      },
      onNothing: () => {
        listeningRef.current = null;
        setMic('idle');
        showHint({ text: 'Não ouvi nada.' }, 3000);
      },
      onError: (message) => {
        listeningRef.current = null;
        setMic('idle');
        showHint({ text: message, error: true }, 7000);
      },
    });
    listeningRef.current = listening;
    if (!listening) setMic((m) => (m === 'starting' ? 'idle' : m));
  }

  // ---------------- modo conversa: ouvir -> entender -> responder falando -> ouvir de novo ----------------
  function setPhase(phase: ConvoPhase | null) {
    convoRef.current = phase;
    setConvo(phase);
  }

  function startConversation() {
    if (convoRef.current || sendingRef.current) return;
    listeningRef.current?.cancel();
    listeningRef.current = null;
    setMic('idle');
    showHint(null);
    speechRef.current?.stop();
    setHeard('');
    setPhase('starting');
    void convoListen();
  }

  function endConversation(message?: string, error = false) {
    if (!convoRef.current) return;
    setPhase(null);
    turnRef.current += 1;
    listeningRef.current?.cancel();
    listeningRef.current = null;
    stopBargeIn();
    speakTokenRef.current += 1; // se uma resposta ainda estiver chegando, ela não é mais lida
    speechRef.current?.stop();
    earcon('end');
    if (message) showHint({ text: message, error }, error ? 7000 : 4000);
  }

  // Uma vez sua: o que você disse vira pergunta (ou encerra, se for despedida) e a resposta é falada.
  async function convoTurn(text: string) {
    if (!convoRef.current) return;
    setHeard(text);
    if (isGoodbye(text)) {
      endConversation('Modo conversa encerrado. Até mais!');
      return;
    }
    const turn = ++turnRef.current;
    setPhase('thinking');
    await sendRef.current(text, true);
    if (!convoRef.current || turn !== turnRef.current) return; // você falou por cima: outra vez já começou
    // a voz ainda está lendo a resposta: volta a ouvir quando ela terminar (speechIdleRef)
    if (speechRef.current?.playingKey) setPhase('speaking');
    else void convoListen();
  }

  // Não entendeu direito: mostra o que achou que ouviu e pede, falando, para repetir; depois volta a ouvir.
  function askToRepeat(text: string) {
    setConfused((n) => n + 1);
    setHeard(`${text} (?)`);
    const q = speech();
    if (!q) {
      showHint({ text: 'Não entendi direito. Pode repetir?' }, 4000);
      void convoListen();
      return;
    }
    const key = `repetir-${Date.now()}`;
    setPhase('speaking'); // quando a frase acabar, o "acabou de falar" abre o microfone de novo
    q.enqueue(key, ['Desculpa, não entendi direito. Pode repetir?']);
    q.end(key);
  }

  // ---------------- falar por cima: o microfone continua ligado enquanto o A.RION fala ----------------
  function stopBargeIn() {
    bargeRef.current?.cancel();
    bargeRef.current = null;
    bargeStartingRef.current = false;
    setBargeHearing(false);
    speechRef.current?.setVolume(1);
  }

  async function startBargeIn() {
    if (!convoRef.current || bargeRef.current || bargeStartingRef.current) return;
    bargeStartingRef.current = true;
    const listening = await startListening(
      {
        onReady: () => undefined,
        onSpeechStart: () => {
          if (!convoRef.current) return;
          setBargeHearing(true);
          if (duckRef.current) speechRef.current?.setVolume(0.25); // você começou a falar: ele fala baixinho
        },
        onAudio: async (audio, filename) => {
          bargeRef.current = null;
          if (!convoRef.current) return;
          const spoken = speechRef.current?.spokenText ?? '';
          let text = '';
          let uncertain = false;
          try {
            const heard = await brain.transcribe!(audio, filename, spoken);
            text = heard.text.trim();
            uncertain = heard.uncertain;
          } catch {
            text = '';
          }
          if (!convoRef.current) return;
          // eco da própria voz, ou algo que nem o Whisper entendeu direito: não vale interromper por isso
          if (!text || uncertain || isEcho(text, spoken)) {
            // era o eco da própria voz: volta o volume e segue ouvindo (sem abaixar de novo nesta resposta)
            duckRef.current = false;
            setBargeHearing(false);
            speechRef.current?.setVolume(1);
            if (speechRef.current?.playingKey) void startBargeIn();
            return;
          }
          // foi você: ele para de falar (e de escrever) e responde ao que você disse
          setBargeHearing(false);
          turnRef.current += 1;
          setPhase('transcribing'); // antes de parar a voz, para o "acabou de falar" não abrir outro microfone
          speakTokenRef.current += 1;
          speechRef.current?.stop();
          if (sendingRef.current) {
            stop();
            await replyDoneRef.current;
          }
          if (isStopRequest(text)) {
            setHeard(text);
            void convoListen(); // "para", "espera": só cala e escuta
          } else {
            void convoTurn(text);
          }
        },
        onNothing: () => {
          bargeRef.current = null;
        },
        onError: () => {
          bargeRef.current = null; // sem microfone extra: continua dando para interromper tocando no "A"
        },
      },
      // mais exigente que o normal, para o eco não disparar à toa
      {
        noSpeechMs: 10 * 60 * 1000,
        needVad: true,
        positiveSpeechThreshold: 0.75,
        negativeSpeechThreshold: 0.55,
        minSpeechMs: 450,
        redemptionMs: 900, // por cima, a interrupção tem que ser rápida
        echoCancellation: true, // o A.RION está falando: a voz dele não pode voltar pelo microfone
      },
    );
    bargeStartingRef.current = false;
    if (listening && (!convoRef.current || !speechRef.current?.playingKey)) {
      listening.cancel(); // a voz acabou (ou a conversa) enquanto o microfone abria
      return;
    }
    bargeRef.current = listening;
  }

  async function convoListen() {
    if (!convoRef.current) return;
    setPhase('starting');
    const listening = await startListening(
      {
        onReady: () => {
          if (!convoRef.current) return;
          setPhase('listening');
          earcon('listen');
        },
        onSpeechStart: () => {
          if (convoRef.current) setPhase('hearing');
        },
        onAudio: async (audio, filename) => {
          listeningRef.current = null;
          if (!convoRef.current) return;
          setPhase('transcribing');
          let heard: { text: string; uncertain: boolean };
          try {
            heard = await brain.transcribe!(audio, filename, lastReplyRef.current);
          } catch (e) {
            endConversation(errorText(e), true);
            return;
          }
          if (!convoRef.current) return;
          const text = heard.text.trim();
          if (!text) {
            void convoListen(); // era só barulho: escuta de novo
            return;
          }
          if (heard.uncertain && !isGoodbye(text)) {
            askToRepeat(text); // na dúvida, pergunta em vez de responder a uma frase errada
            return;
          }
          void convoTurn(text);
        },
        onNothing: (reason) => {
          listeningRef.current = null;
          if (!convoRef.current) return;
          if (reason === 'silence') endConversation('Modo conversa encerrado: ninguém falou por 30 segundos.');
          else void convoListen();
        },
        onError: (message) => {
          listeningRef.current = null;
          endConversation(message, true);
        },
      },
      { noSpeechMs: 30000, needVad: true },
    );
    listeningRef.current = listening;
    if (listening && !convoRef.current) {
      listening.cancel(); // você encerrou enquanto o microfone abria
      listeningRef.current = null;
    }
  }

  // Tocar no orbe: enviar agora (ouvindo), parar a resposta (pensando) ou interromper a voz (falando).
  function orbAction() {
    const phase = convoRef.current;
    if (phase === 'listening' || phase === 'hearing') listeningRef.current?.finish();
    else if (phase === 'thinking') stop();
    else if (phase === 'speaking') {
      stopBargeIn();
      speechRef.current?.stop();
    }
  }

  const patch = (id: string, changes: Partial<ChatMessage>) => setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, ...changes } : m)));

  const uploading = pending.some((p) => p.status === 'uploading');
  const ready = pending.filter((p) => p.status === 'ready');
  const canSend = !sending && !uploading && (input.trim().length > 0 || ready.length > 0);
  const streamingText = messages.some((m) => m.streaming && m.text);
  // a fala do A.RION só aparece quando chega o primeiro pedaço; antes disso ficam os pontinhos
  const visibleMessages = streamingText ? messages : messages.filter((m) => !(m.streaming && !m.text));

  function adoptConversation(id: string) {
    if (id !== conversationId) {
      setConversationId(id);
      onConversationStarted(id);
    }
  }

  // Pede a resposta: em tempo real quando o cérebro permite (PC), senão de uma vez.
  async function runReply(request: ReplyRequest, onFail: (e: unknown) => void) {
    setSending(true);
    sendingRef.current = true;
    let replyDone: () => void = () => undefined;
    replyDoneRef.current = new Promise<void>((resolve) => (replyDone = resolve));
    setStatus('');
    setLive(null);
    const placeholder = newId();
    speechRef.current?.stop();
    // ler em voz alta enquanto a resposta chega: cada frase completa já vai para a fila
    const voiceQueue = request.speak ? speech() : null;
    let splitter = new SentenceSplitter();
    const token = speakTokenRef.current;
    const say = (sentences: string[]) => {
      if (voiceQueue && token === speakTokenRef.current) voiceQueue.enqueue(placeholder, sentences);
    };
    try {
      if (brain.chatStream) {
        const controller = new AbortController();
        abortRef.current = controller;
        const thinkNow = thinkRef.current; // "Pensar mais" vale só para esta mensagem (a não ser que esteja fixo 📌)
        stickRef.current = true; // mandou mensagem: volta a acompanhar o fim da conversa
        if (!stickyRef.current) {
          thinkRef.current = false;
          setThinkNext(false);
        }
        const r = await brain.chatStream(
          {
            message: request.message,
            conversationId,
            attachmentIds: request.attachmentIds,
            retryOf: request.retryOf,
            viaVoice: request.viaVoice,
            editOf: request.editOf,
            project: !conversationId ? project : undefined,
            device: deviceKind(),
            think: !!thinkNow,
            claude: thinkNow === 'claude',
          },
          (ev) => {
            if (ev.type === 'start') {
              adoptConversation(ev.conversation_id);
              if (request.userLocalId && ev.user_message_id) patch(request.userLocalId, { serverId: ev.user_message_id });
              setMessages((ms) => [...ms, { id: placeholder, role: 'assistant', text: '', messageId: ev.message_id, streaming: true }]);
            } else if (ev.type === 'status') {
              setStatus(ev.text);
            } else if (ev.type === 'delta') {
              setStatus('');
              setMessages((ms) => ms.map((m) => (m.id === placeholder ? { ...m, text: m.text + ev.text } : m)));
              say(splitter.push(ev.text));
            } else if (ev.type === 'tela') {
              setLive((l) => ({ screen: { nome: ev.nome, url: ev.url, titulo: ev.titulo }, steps: (l?.steps ?? 0) + 1 }));
            } else if (ev.type === 'reset') {
              // a cota acabou no meio: o começo some e a resposta recomeça em outro modelo
              setMessages((ms) => ms.map((m) => (m.id === placeholder ? { ...m, text: '' } : m)));
              setStatus('Trocando de modelo…');
              voiceQueue?.stop();
              splitter = new SentenceSplitter();
            }
          },
          controller.signal,
        );
        patch(placeholder, {
          text: r.reply,
          messageId: r.message_id,
          sources: r.sources,
          saved: r.saved,
          options: r.options,
          model: r.model,
          seconds: r.seconds,
          pensou: r.pensou,
          memories: r.memorias_usadas,
          telas: r.telas,
          streaming: false,
        });
        if (voiceQueue && token === speakTokenRef.current) {
          say(splitter.flush());
          voiceQueue.end(placeholder);
        }
      } else {
        const r = request.retryOf
          ? await brain.retry(request.retryOf)
          : await brain.chat(request.message, conversationId, request.attachmentIds);
        adoptConversation(r.conversation_id);
        setMessages((ms) => [...ms, assistantFrom(r)]);
      }
      setCelebrate((n) => n + 1);
      onActivity();
    } catch (e) {
      voiceQueue?.stop();
      if (e instanceof ApiError && e.status === INTERRUPTED) {
        // Parar: o que já foi escrito fica na tela (e no servidor, que guarda a resposta interrompida)
        setMessages((ms) =>
          ms.map((m) => (m.id === placeholder ? { ...m, streaming: false, text: `${m.text}\n\n(resposta interrompida)`.trim() } : m)),
        );
        onActivity();
      } else {
        setMessages((ms) => ms.filter((m) => m.id !== placeholder));
        setOops((n) => n + 1);
        onFail(e);
      }
    } finally {
      abortRef.current = null;
      setLive(null);
      sendingRef.current = false;
      setSending(false);
      setStatus('');
      replyDone();
    }
  }

  // viaVoice: a pergunta foi falada no microfone, então a resposta também é falada
  async function send(override?: string, viaVoice = false) {
    const text = (override ?? input).trim();
    if (sendingRef.current || uploading || (!text && ready.length === 0)) return;
    if (THANKS.test(text)) setLove((n) => n + 1); // agradeceu: coraçãozinho
    const files = ready;
    if (override === undefined) setInput('');
    setPending((p) => p.filter((x) => x.status !== 'ready'));
    const userLocalId = newId();
    setMessages((ms) => [
      // opções antigas que ficaram sem resposta se apagam quando a conversa segue
      ...ms.map((m) => (m.options && m.answered === undefined ? { ...m, answered: [] } : m)),
      {
        id: userLocalId,
        role: 'user',
        text: text || 'Analise o que anexei.',
        attachments: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, previewUri: f.previewUri })),
        fresh: true,
      },
    ]);
    const speak = viaVoice || readAloud;
    await runReply({ message: text, attachmentIds: files.map((f) => f.id as string), speak, viaVoice, userLocalId }, (e) => {
      setMessages((ms) => [...ms, { id: newId(), role: 'error', text: errorText(e), fresh: true }]);
      if (override === undefined) setInput((current) => current || text); // devolve o texto para tentar de novo
      setPending((p) => [...files, ...p]);
    });
  }

  async function retry(message: ChatMessage) {
    if (!message.messageId || sending) return;
    setMessages((ms) => ms.filter((m) => m.id !== message.id));
    await runReply({ message: '', attachmentIds: [], retryOf: message.messageId, speak: readAloud }, (e) => {
      // a resposta antiga continua valendo no servidor: ela volta para a tela
      setMessages((ms) => [...ms, message, { id: newId(), role: 'error', text: errorText(e), fresh: true }]);
    });
  }

  // Editar uma mensagem sua: ela e tudo o que veio depois saem da tela, e a versão nova é respondida.
  // No servidor, as antigas só são apagadas quando a resposta nova chega (se falhar, tudo volta).
  async function editMessage(message: ChatMessage, text: string) {
    const clean = text.trim();
    if (!message.serverId || sendingRef.current || !clean || clean === message.text) return;
    const index = messages.findIndex((m) => m.id === message.id);
    if (index < 0) return;
    const removed = messages.slice(index);
    const userLocalId = newId();
    setMessages((ms) => [
      ...ms.slice(0, index),
      { id: userLocalId, role: 'user', text: clean, attachments: message.attachments, fresh: true },
    ]);
    await runReply({ message: clean, attachmentIds: [], editOf: message.serverId, userLocalId, speak: readAloud }, (e) => {
      setMessages((ms) => [
        ...ms.filter((m) => m.id !== userLocalId),
        ...removed,
        { id: newId(), role: 'error', text: errorText(e), fresh: true },
      ]);
    });
  }

  function stop() {
    abortRef.current?.abort();
    speechRef.current?.stop();
  }

  // Anexa arquivos (do botão +, arrastados ou colados) e já envia cada um para o servidor.
  function addFiles(files: PickedFile[]) {
    if (files.length) setSurprised((n) => n + 1);
    const room = MAX_ATTACHMENTS - pending.length;
    if (room <= 0 || files.length > room) {
      notify('Limite de anexos', `Você pode anexar até ${MAX_ATTACHMENTS} arquivos por mensagem.`);
    }
    for (const file of files.slice(0, Math.max(room, 0))) {
      const localId = newId();
      const mime = file.mimeType ?? 'application/octet-stream';
      const previewUri = mime.startsWith('image/') ? file.uri : undefined;
      setPending((p) => [...p, { localId, name: file.name, mime, status: 'uploading', previewUri }]);
      brain
        .upload(file)
        .then((up) =>
          setPending((p) =>
            p.map((x) => (x.localId === localId ? { ...x, status: 'ready', id: up.id, mime: up.mime, detail: up.resumo } : x)),
          ),
        )
        .catch((e) => setPending((p) => p.map((x) => (x.localId === localId ? { ...x, status: 'error', detail: errorText(e) } : x))));
    }
  }

  useEffect(() => {
    addFilesRef.current = addFiles; // os ouvintes do navegador sempre usam a versão mais recente
    sendRef.current = (text, viaVoice) => send(text, viaVoice); // e o microfone também
    lastReplyRef.current = [...messages].reverse().find((m) => m.role === 'assistant' && m.text)?.text ?? '';
    speechIdleRef.current = () => {
      stopBargeIn();
      if (convoRef.current === 'speaking') void convoListen(); // acabou de falar: sua vez
    };
    speechStartRef.current = () => {
      if (!convoRef.current) return;
      duckRef.current = true; // resposta nova: abaixa o volume ao ouvir algo (até descobrir que era só eco)
      void startBargeIn();
    };
    convoEndRef.current = () => endConversation('Modo conversa encerrado.');
  });

  // ↑ com a caixa vazia: edita a sua última mensagem
  function editLast() {
    if (sendingRef.current) return;
    const last = [...messages].reverse().find((m) => m.role === 'user' && m.serverId);
    if (last) setEditingId(last.id);
  }

  // Atalhos da conversa (no PC): Esc para a resposta ou cancela a edição; Shift+Esc foca a caixa de mensagem;
  // Ctrl+Shift+C copia a última resposta. (Os gerais ficam no Shell: Ctrl+K, Ctrl+Shift+O, Ctrl+B, Ctrl+/.)
  const shortcutRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    shortcutRef.current = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && e.shiftKey) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === 'Escape' && !convoRef.current) {
        if (editingId) setEditingId(null);
        else if (sendingRef.current) stop();
      } else if (mod && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.text);
        if (last) {
          e.preventDefault();
          void Clipboard.setStringAsync(last.text);
          showHint({ text: 'Última resposta copiada.' }, 2000);
        }
      }
    };
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => shortcutRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Esc encerra o modo conversa
  useEffect(() => {
    if (!convo || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') convoEndRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [convo]);

  // No navegador: arrastar e soltar arquivos em qualquer lugar da conversa, e colar com Ctrl+V.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      addFilesRef.current(Array.from(e.dataTransfer?.files ?? []).map(fromBrowserFile));
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (!files.length) return; // texto colado segue normal
      e.preventDefault();
      addFilesRef.current(files.map((f) => fromBrowserFile(renamePasted(f))));
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  async function pickFiles() {
    if (pending.length >= MAX_ATTACHMENTS) {
      notify('Limite de anexos', `Você pode anexar até ${MAX_ATTACHMENTS} arquivos por mensagem.`);
      return;
    }
    // base64: false evita que o navegador leia o arquivo inteiro na memória só para mostrar a seleção
    const result = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true, base64: false });
    if (!result.canceled) addFiles(result.assets);
  }

  async function rate(message: ChatMessage, rating: 1 | -1, note?: string) {
    if (!message.messageId) return;
    const before = message.rating;
    patch(message.id, { rating });
    if (rating === 1) setLove((n) => n + 1);
    try {
      const r = await brain.feedback(message.messageId, rating, note);
      if (r.licao) patch(message.id, { rating, lesson: true });
    } catch (e) {
      patch(message.id, { rating: before });
      notify('Não consegui enviar a avaliação', errorText(e));
    }
  }

  function choose(message: ChatMessage, choices: string[]) {
    patch(message.id, { answered: choices });
    send(choices.join(', '));
  }

  function finishComment(withText: boolean) {
    if (commentTarget) rate(commentTarget.message, commentTarget.rating, withText ? comment : undefined);
    setCommentTarget(null);
  }

  const conversationPanel = convo ? (
    <ConversationPanel
      phase={bargeHearing ? 'hearing' : convo === 'thinking' && speakingId ? 'speaking' : convo}
      status={status}
      heard={heard}
      onOrb={orbAction}
      onEnd={() => endConversation('Modo conversa encerrado.')}
    />
  ) : null;
  const micControl: MicControl | undefined = canHear
    ? { state: mic, onPress: toggleMic, hint }
    : hint
      ? { state: 'idle', onPress: () => undefined, hint } // sem microfone, mas com aviso (ex.: leitura ligada)
      : undefined;
  const composer = (
    <Composer
      value={input}
      onChange={setInput}
      onSend={() => send()}
      onStop={brain.chatStream ? stop : undefined}
      onAttach={pickFiles}
      onRemove={(localId) => setPending((list) => list.filter((x) => x.localId !== localId))}
      pending={pending}
      canSend={canSend}
      busy={sending}
      placeholder={messages.length === 0 ? 'Como posso ajudar hoje?' : 'Responder ao A.RION…'}
      mic={micControl}
      onConversation={canHear && canRead ? startConversation : undefined}
      inputRef={inputRef}
      onArrowUpEmpty={brain.chatStream ? editLast : undefined}
      think={thinkNext}
      thinkSticky={thinkSticky}
      claudeAvailable={claudeAvailable}
      onThink={
        brain.chatStream
          ? (mode, sticky) => {
              const keep = !!mode && sticky;
              thinkRef.current = mode;
              stickyRef.current = keep;
              setThinkNext(mode);
              setThinkSticky(keep);
              void saveStickyThink(keep && mode ? mode : null);
            }
          : undefined
      }
    />
  );
  const empty = messages.length === 0 && !loading && !sending;
  // humor do robozinho conforme a conversa
  const hearing = mic === 'listening' || mic === 'hearing' || convo === 'listening' || convo === 'hearing';
  const working = (sending && !streamingText) || mic === 'transcribing' || convo === 'transcribing' || convo === 'thinking';
  const robotMood: RobotMood = hearing
    ? 'listening'
    : working
      ? /pesquis|lendo|clima/i.test(status)
        ? 'searching'
        : /mem[oó]ria|guardando|lembrete/i.test(status)
          ? 'remembering'
          : 'thinking'
      : streamingText || speakingId
        ? 'talking'
        : input.trim() && !sending
          ? 'typing'
          : 'idle';

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, empty && styles.hero]}>
      <View style={styles.header}>
        <View style={styles.headerSide}>
          {!sidebarVisible ? (
            <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.headerIcon} accessibilityLabel="Abrir barra lateral">
              {(hovered) => <Feather name="menu" size={18} color={hovered ? colors.ink : colors.muted} />}
            </AnimatedButton>
          ) : null}
        </View>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {empty ? '' : (title ?? '')}
        </Text>
        <View style={[styles.headerSide, styles.headerRight]}>
          {canRead ? (
            <AnimatedButton
              variant="ghost"
              active={readAloud}
              onPress={toggleReadAloud}
              style={styles.headerIcon}
              accessibilityLabel={readAloud ? 'Ler respostas em voz alta: ligado' : 'Ler respostas em voz alta: desligado'}
            >
              {(hovered) => (
                <Feather
                  name={readAloud ? 'volume-2' : 'volume-x'}
                  size={17}
                  color={readAloud ? colors.accentText : hovered ? colors.ink : colors.muted}
                />
              )}
            </AnimatedButton>
          ) : null}
          {!sidebarVisible ? (
            <AnimatedButton variant="ghost" onPress={onNewChat} style={styles.headerIcon} accessibilityLabel="Nova conversa">
              {(hovered) => <Feather name="edit" size={17} color={hovered ? colors.ink : colors.muted} />}
            </AnimatedButton>
          ) : null}
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accentText} />
        </View>
      ) : empty ? (
        <ScrollView contentContainerStyle={styles.emptyWrap} keyboardShouldPersistTaps="handled">
          <View style={styles.column}>
            <FadeIn style={styles.greetingRow}>
              <Robot
                size={50}
                body
                mood={robotMood}
                celebrate={celebrate}
                oops={oops}
                love={love}
                confused={confused}
                surprised={surprised}
                phrases={robotPhrases}
                greet={robotGreet}
                accessibilityLabel="A.RION (toque para ele acenar)"
              />
              <Text style={styles.greeting}>{greetingFor(hour, name)}</Text>
            </FadeIn>
            {project ? (
              <FadeIn style={styles.projectChip}>
                <Feather name="folder" size={13} color={colors.muted} />
                <Text style={styles.projectChipText}>Nova conversa no projeto {project}</Text>
              </FadeIn>
            ) : null}
            <FadeIn delay={120}>{conversationPanel ?? composer}</FadeIn>
            <FadeIn delay={240} style={styles.starters}>
              <OptionChips options={STARTERS} onChoose={(c) => send(c[0])} disabled={sending} centered />
            </FadeIn>
            {loadBriefing ? (
              <BriefingCard
                load={loadBriefing}
                loadNews={loadNews}
                onSpeak={canRead ? speakBriefing : undefined}
                speaking={speakingId === 'resumo-do-dia'}
                speakingNews={speakingId === 'noticias-de-hoje'}
                loadRoutines={loadRoutinesToday}
                onOpenRoutine={onOpenRoutine}
                loadTasks={loadTasksToday}
                onTaskDone={checkTaskQuick}
                onOpenTasks={onOpenTasks}
              />
            ) : null}
          </View>
        </ScrollView>
      ) : (
        <>
          <FlatList
            ref={listRef}
            data={visibleMessages}
            keyExtractor={(m) => m.id}
            contentContainerStyle={styles.list}
            onContentSizeChange={scrollToBottom}
            onLayout={scrollToBottom}
            scrollEventThrottle={64}
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              const gap = contentSize.height - layoutMeasurement.height - contentOffset.y;
              if (gap < 80) stickRef.current = true;
              else if (contentOffset.y < lastOffsetRef.current - 4) stickRef.current = false; // você subiu
              lastOffsetRef.current = contentOffset.y;
            }}
            keyboardShouldPersistTaps="handled"
            ListFooterComponent={
              // o robozinho fica embaixo da última fala: pensa, fala junto com a resposta e comemora no fim
              <View style={styles.column}>
                <View style={styles.robotRow}>
                  <Robot
                    size={30}
                    mood={robotMood}
                    celebrate={celebrate}
                    oops={oops}
                    love={love}
                    confused={confused}
                    surprised={surprised}
                    phrases={robotPhrases}
                  />
                  {sending && !streamingText ? (
                    <>
                      <Text style={styles.liveStatus} numberOfLines={1}>
                        {status || 'A.RION está pensando'}
                      </Text>
                      <Dots />
                    </>
                  ) : sending && status ? (
                    <Text style={styles.liveStatus} numberOfLines={1}>
                      {status}
                    </Text>
                  ) : null}
                </View>
                {sending && live && loadScreenshot ? <LiveBrowser screen={live.screen} steps={live.steps} load={loadScreenshot} /> : null}
              </View>
            }
            renderItem={({ item, index }) => (
              <View style={styles.column}>
                <MessageBubble
                  message={item}
                  busy={sending}
                  isLast={index === visibleMessages.length - 1}
                  onRate={rate}
                  onAskComment={(m, rating) => {
                    setComment('');
                    setCommentTarget({ message: m, rating });
                  }}
                  onChoose={choose}
                  onRetry={retry}
                  onRevealed={(m) => patch(m.id, { fresh: false })}
                  loadPreview={loadPreview}
                  loadScreenshot={loadScreenshot}
                  onSpeak={canRead ? speakMessage : undefined}
                  speaking={speakingId === item.id}
                  onOpenMemory={onOpenMemory}
                  onCopied={(m) => sendSignal(m, 'copiou')}
                  onIrrelevant={brain.markIrrelevant ? markIrrelevant : undefined}
                  editing={editingId === item.id}
                  onStartEdit={brain.chatStream ? (m) => setEditingId(m.id) : undefined}
                  onCancelEdit={() => setEditingId(null)}
                  onSubmitEdit={(m, text) => {
                    setEditingId(null);
                    void editMessage(m, text);
                  }}
                />
              </View>
            )}
          />
          <View style={styles.dock}>
            <View style={styles.column}>
              {conversationPanel ?? composer}
              <Text style={styles.disclaimer}>O A.RION pode errar. Confira informações importantes.</Text>
            </View>
          </View>
        </>
      )}

      {dragging ? (
        <View style={styles.dropOverlay}>
          <FadeIn from="scale" style={styles.dropCard}>
            <Feather name="upload-cloud" size={30} color={colors.ink} />
            <Text style={styles.dropTitle}>Solte para anexar</Text>
            <Text style={styles.dropHint}>Imagens, PDF, áudio, vídeo, Word, Excel, PowerPoint, código, ZIP…</Text>
          </FadeIn>
        </View>
      ) : null}

      <Modal visible={commentTarget !== null} transparent animationType="fade" onRequestClose={() => finishComment(false)}>
        <View style={styles.modalBackdrop}>
          <FadeIn from="scale" style={styles.modal}>
            <Text style={styles.modalTitle}>{commentTarget?.rating === -1 ? 'O que eu devo fazer diferente?' : 'O que você gostou?'}</Text>
            <Text style={styles.modalHint}>Opcional. O comentário vira uma lição que eu sigo nas próximas respostas.</Text>
            <TextInput
              style={styles.modalInput}
              value={comment}
              onChangeText={setComment}
              placeholder="Ex.: responda mais curto, cite fontes…"
              placeholderTextColor={colors.faint}
              multiline
              maxLength={2000}
              autoFocus
            />
            <View style={styles.modalButtons}>
              <AnimatedButton variant="outline" onPress={() => finishComment(false)} style={styles.modalButton}>
                {() => <Text style={styles.modalButtonText}>Só avaliar</Text>}
              </AnimatedButton>
              <AnimatedButton variant="accent" onPress={() => finishComment(true)} disabled={!comment.trim()} style={styles.modalButton}>
                {() => <Text style={[styles.modalButtonText, { color: colors.onAccent }]}>Enviar</Text>}
              </AnimatedButton>
            </View>
          </FadeIn>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: colors.bg },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    headerIcon: { width: 36, height: 36, borderRadius: 10 },
    headerSide: { width: 76, flexDirection: 'row', alignItems: 'center', gap: 4 }, // dois botões; mantém o título no centro
    headerRight: { justifyContent: 'flex-end' },
    headerTitle: { flex: 1, textAlign: 'center', color: colors.ink, fontFamily: fonts.sans, fontSize: 14, fontWeight: '600' },
    column: { width: '100%', maxWidth: layout.column, alignSelf: 'center', paddingHorizontal: 16 },
    hero: { backgroundImage: colors.heroGlow },
    emptyWrap: { flexGrow: 1, justifyContent: 'center', paddingBottom: 60 },
    greetingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 28 },
    greeting: { color: colors.ink, fontFamily: fonts.sans, fontSize: 34, fontWeight: '700', letterSpacing: -0.8, textAlign: 'center' },
    starters: { marginTop: 18 },
    list: { paddingTop: 8, paddingBottom: 24, gap: 22 },
    liveStatus: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13.5, fontStyle: 'italic', flexShrink: 1 },
    robotRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, marginLeft: -4 },
    projectChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      alignSelf: 'center',
      marginTop: -14,
      marginBottom: 16,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: colors.hover,
    },
    projectChipText: { fontFamily: fonts.sans, color: colors.muted, fontSize: 13 },
    dock: { paddingBottom: 8, paddingTop: 4, backgroundColor: colors.bg },
    disclaimer: { color: colors.faint, fontFamily: fonts.sans, fontSize: 11, textAlign: 'center', marginTop: 6 },
    dropOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: colors.backdrop,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      pointerEvents: 'none',
    },
    dropCard: {
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.surface,
      borderWidth: 2,
      borderStyle: 'dashed',
      borderColor: colors.lineStrong,
      borderRadius: 20,
      paddingHorizontal: 36,
      paddingVertical: 28,
      maxWidth: 440,
    },
    dropTitle: { color: colors.ink, fontFamily: fonts.sans, fontSize: 18, fontWeight: '600' },
    dropHint: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, textAlign: 'center' },
    modalBackdrop: { flex: 1, backgroundColor: colors.backdrop, justifyContent: 'center', padding: 20 },
    modal: {
      backgroundColor: colors.surface,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.line,
      padding: 20,
      gap: 12,
      maxWidth: 520,
      width: '100%',
      alignSelf: 'center',
    },
    modalTitle: { color: colors.ink, fontFamily: fonts.sans, fontSize: 18, fontWeight: '600' },
    modalHint: { color: colors.muted, fontFamily: fonts.sans, fontSize: 14 },
    modalInput: {
      minHeight: 90,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.bg,
      color: colors.ink,
      fontFamily: fonts.sans,
      fontSize: 15,
      padding: 12,
      textAlignVertical: 'top',
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    modalButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    modalButton: { borderRadius: 10, paddingHorizontal: 16, height: 40 },
    modalButtonText: { fontFamily: fonts.sans, fontSize: 14, fontWeight: '600', color: colors.ink },
  });
