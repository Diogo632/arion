import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { api, ApiError, normalizeUrl, type Stats } from './api';
import { checkKey } from './brain/gemini';
import { describeSync, type SyncView } from './brain/types';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { type HealthControl, HealthCard } from './components/HealthCard';
import { type PersonalityControl, PersonalityCard } from './components/PersonalityCard';
import { VoiceDiagCard } from './components/VoiceDiagCard';
import { AppUpdateCard } from './components/AppUpdateCard';
import { AgendaCard, type AgendaControl } from './components/AgendaCard';
import { type VoiceControl, VoicePicker } from './components/VoicePicker';
import { type AppSettings, type BrainMode, saveName, saveSettings } from './storage';
import { fonts, type Palette } from './theme';
import { type Mode, useStyles, useTheme } from './ThemeContext';

const CASES: Record<string, string> = { conversa: 'Conversa', pergunta: 'Perguntas', tecnica: 'Assuntos técnicos' };
const SIGNAL_LABELS: Record<string, string> = {
  gostei: '👍',
  nao_gostei: '👎',
  copiou: 'copiou',
  ouviu: 'ouviu',
  opcao: 'escolheu opção',
  agradeceu: 'agradeceu',
  corrigiu: '"não foi isso"',
  mais_curto: 'pediu mais curto',
  mais_detalhe: 'pediu mais detalhes',
  refez: 'refez',
  editou: 'editou a pergunta',
  parou: 'parou a resposta',
  irrelevante: 'memória sem relação',
};
const THEMES: { mode: Mode; label: string; icon: 'monitor' | 'sun' | 'moon' }[] = [
  { mode: 'auto', label: 'Automático', icon: 'monitor' },
  { mode: 'light', label: 'Claro', icon: 'sun' },
  { mode: 'dark', label: 'Escuro', icon: 'moon' },
];
const BRAINS: { mode: BrainMode; label: string; icon: 'smartphone' | 'monitor' }[] = [
  { mode: 'local', label: 'Neste aparelho', icon: 'smartphone' },
  { mode: 'pc', label: 'No servidor do PC', icon: 'monitor' },
];

function describeStyle(style: string) {
  const [length, format] = style.split('/');
  const lengths: Record<string, string> = { curta: 'curta', media: 'média', longa: 'longa' };
  return `${lengths[length] ?? length}, ${format === 'topicos' ? 'em tópicos' : 'em texto corrido'}`;
}

type Field = 'name' | 'key' | 'url' | 'token';

export function ConfigScreen({
  initial,
  initialName,
  sync,
  loadStats,
  onSaved,
  onBack,
  voice,
  health,
  personality,
  agenda,
}: {
  agenda?: AgendaControl; // agenda do Google (só leitura)
  voice?: VoiceControl; // escolha da voz (só com o servidor do PC, no navegador)
  health?: HealthControl; // painel de saúde (servidor do PC)
  personality?: PersonalityControl; // personalidade (servidor do PC)
  initial: AppSettings;
  initialName: string;
  sync?: SyncView;
  loadStats?: () => Promise<Stats>;
  onSaved: (s: AppSettings, name: string) => void;
  onBack?: () => void;
}) {
  const { colors, mode: theme, setMode: setTheme } = useTheme();
  const styles = useStyles(makeStyles);
  const [name, setName] = useState(initialName);
  const [mode, setMode] = useState<BrainMode>(initial.mode);
  const [geminiKey, setGeminiKey] = useState(initial.geminiKey);
  const [url, setUrl] = useState(initial.url);
  const [token, setToken] = useState(initial.token);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [focused, setFocused] = useState<Field | null>(null);

  async function save() {
    const s: AppSettings = { mode, geminiKey: geminiKey.trim(), url: normalizeUrl(url), token: token.trim() };
    const hasPc = !!(s.url || s.token);
    if (mode === 'local' && !s.geminiKey && !hasPc) {
      setStatus({ text: 'Preencha o endereço e o token do PC (as chaves das IAs vêm dele) ou cole a chave do Gemini.', ok: false });
      return;
    }
    if ((mode === 'pc' || hasPc) && (!/^https?:\/\//i.test(s.url) || !s.token)) {
      setStatus({
        text:
          mode === 'pc'
            ? 'Preencha o endereço do servidor (começando com http:// ou https://) e o token do PC.'
            : 'Para sincronizar, preencha o endereço e o token do PC (ou deixe os dois vazios).',
        ok: false,
      });
      return;
    }
    setBusy(true);
    setStatus({ text: 'Testando…', ok: true });
    try {
      let pcNote = '';
      if (mode === 'local') {
        if (s.geminiKey) {
          let valid = false;
          try {
            valid = await checkKey(s.geminiKey);
          } catch {
            throw new ApiError(0, 'Não consegui falar com o Gemini para conferir a chave. Está com internet?');
          }
          if (!valid) throw new ApiError(401, 'O Gemini recusou essa chave. Confira se copiou inteira.');
        }
        if (hasPc) {
          try {
            await api.health(s);
            await api.stats(s);
            pcNote = s.geminiKey ? ' PC conectado para sincronizar.' : ' PC conectado: as chaves das IAs vêm dele agora.';
          } catch (e) {
            if (!s.geminiKey) {
              throw new ApiError(0, e instanceof ApiError && e.status === 401 ? 'O token não confere com o do PC.' : 'O PC não respondeu. Ele precisa estar ligado na primeira vez, para copiar as chaves das IAs.');
            }
            pcNote = ' O PC não respondeu agora; a sincronização tenta de novo depois.';
          }
        }
      } else {
        await api.health(s);
        await api.stats(s); // confere o token
      }
      await saveSettings(s);
      await saveName(name);
      setStatus({ text: `Salvo!${pcNote}`, ok: true });
      onSaved(s, name.trim());
    } catch (e) {
      setStatus({ text: e instanceof ApiError ? e.message : 'Não foi possível salvar.', ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function showStats() {
    if (!loadStats) return;
    setBusy(true);
    try {
      setStats(await loadStats());
    } catch (e) {
      setStatus({ text: e instanceof ApiError ? e.message : 'Erro ao carregar.', ok: false });
    } finally {
      setBusy(false);
    }
  }

  const input = (field: Field) => [styles.input, focused === field && styles.inputFocused];
  const focus = (field: Field) => ({ onFocus: () => setFocused(field), onBlur: () => setFocused(null) });

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.flex}>
      <View style={styles.header}>
        {onBack ? (
          <AnimatedButton variant="ghost" onPress={onBack} style={styles.back} accessibilityLabel="Voltar">
            {(hovered) => <Feather name="chevron-left" size={20} color={hovered ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Text style={styles.title}>Configurações</Text>
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <FadeIn style={styles.card}>
          <Text style={styles.cardTitle}>Você</Text>
          <Text style={styles.label}>Como o A.RION deve te chamar</Text>
          <TextInput style={input('name')} {...focus('name')} value={name} onChangeText={setName} placeholder="Seu nome" placeholderTextColor={colors.faint} />
          <Text style={styles.help}>Aparece na saudação da tela inicial.</Text>
        </FadeIn>

        <FadeIn delay={40} style={styles.card}>
          <Text style={styles.cardTitle}>Aparência</Text>
          <View style={styles.segments}>
            {THEMES.map((m) => (
              <View key={m.mode} style={styles.segmentCell}>
                <AnimatedButton variant="outline" active={theme === m.mode} onPress={() => setTheme(m.mode)} style={styles.segment} accessibilityLabel={`Tema ${m.label}`}>
                  {() => (
                    <>
                      <Feather name={m.icon} size={16} color={theme === m.mode ? colors.accentText : colors.muted} />
                      <Text style={[styles.segmentText, theme === m.mode && styles.segmentTextActive]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                        {m.label}
                      </Text>
                    </>
                  )}
                </AnimatedButton>
              </View>
            ))}
          </View>
          <Text style={styles.help}>Automático segue o tema do aparelho.</Text>
        </FadeIn>

        {personality ? (
          <FadeIn delay={50} style={styles.card}>
            <PersonalityCard control={personality} />
          </FadeIn>
        ) : null}

        {voice ? (
          <FadeIn delay={60} style={styles.card}>
            <VoicePicker control={voice} />
          </FadeIn>
        ) : null}

        {Platform.OS !== 'web' ? (
          <FadeIn delay={70} style={styles.card}>
            <VoiceDiagCard />
          </FadeIn>
        ) : null}

        {agenda ? (
          <FadeIn delay={72} style={styles.card}>
            <AgendaCard control={agenda} />
          </FadeIn>
        ) : null}

        {Platform.OS !== 'web' ? (
          <FadeIn delay={75} style={styles.card}>
            <AppUpdateCard />
          </FadeIn>
        ) : null}

        {Platform.OS !== 'web' ? (
        <FadeIn delay={80} style={styles.card}>
          <Text style={styles.cardTitle}>Onde o A.RION pensa</Text>
          <View style={styles.segments}>
            {BRAINS.map((b) => (
              <View key={b.mode} style={styles.segmentCell}>
                <AnimatedButton variant="outline" active={mode === b.mode} onPress={() => setMode(b.mode)} style={styles.segment} accessibilityLabel={b.label}>
                  {() => (
                    <>
                      <Feather name={b.icon} size={16} color={mode === b.mode ? colors.accentText : colors.muted} />
                      <Text style={[styles.segmentText, mode === b.mode && styles.segmentTextActive]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                        {b.label}
                      </Text>
                    </>
                  )}
                </AnimatedButton>
              </View>
            ))}
          </View>
          <Text style={styles.help}>
            {mode === 'local'
              ? 'O A.RION roda inteiro neste aparelho, mesmo com o PC desligado: conversas, memórias, lembretes e o aprendizado ficam aqui e são sincronizados com o PC nos dois sentidos.'
              : 'O A.RION roda no servidor do PC e usa a memória do Obsidian de lá. Este aparelho só mostra a conversa.'}
          </Text>
          {mode === 'local' ? (
            <>
              <Text style={styles.label}>Chave do Gemini (opcional)</Text>
              <TextInput
                style={input('key')}
                {...focus('key')}
                value={geminiKey}
                onChangeText={setGeminiKey}
                placeholder="Vazio = copiar do PC"
                placeholderTextColor={colors.faint}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
              />
              <Text style={styles.help}>
                Com o PC configurado abaixo, deixe vazio: as chaves do Gemini e do Groq são copiadas do PC na primeira sincronização e ficam
                guardadas só neste aparelho, no cofre seguro.
              </Text>
            </>
          ) : null}
        </FadeIn>
        ) : null}

        <FadeIn delay={120} style={styles.card}>
          <Text style={styles.cardTitle}>{mode === 'local' ? 'PC para sincronizar' : 'Conexão com o PC'}</Text>
          {mode === 'local' ? (
            <Text style={styles.help}>
              Conversas, memórias, projetos, lembretes, personalidade e aprendizado vão e voltam entre o celular e o PC (Obsidian), sem
              duplicar: cada item tem um ID, e apagar num lado apaga no outro.
            </Text>
          ) : null}
          <Text style={styles.label}>Endereço do servidor</Text>
          <TextInput
            style={input('url')}
            {...focus('url')}
            value={url}
            onChangeText={setUrl}
            placeholder="https://meu-pc.minha-rede.ts.net"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Text style={styles.help}>
            Com o Tailscale: o endereço que o comando “tailscale serve --bg 8000” mostrou no PC. No próprio PC: http://127.0.0.1:8000.
          </Text>
          <Text style={styles.label}>Token</Text>
          <TextInput
            style={input('token')}
            {...focus('token')}
            value={token}
            onChangeText={setToken}
            placeholder="AIRON_TOKEN do server/.env"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <AnimatedButton variant="accent" onPress={save} disabled={busy} style={styles.button}>
            {() => <Text style={styles.buttonText}>Testar e salvar</Text>}
          </AnimatedButton>
          {busy ? <ActivityIndicator color={colors.accentText} /> : null}
          {status ? (
            <FadeIn key={status.text}>
              <Text style={[styles.status, !status.ok && styles.statusError]}>{status.text}</Text>
            </FadeIn>
          ) : null}
        </FadeIn>

        {sync ? (
          <FadeIn delay={160} style={styles.card}>
            <Text style={styles.cardTitle}>Sincronização com o PC</Text>
            <Text style={styles.syncState}>{describeSync(sync.status)}</Text>
            {sync.status?.lastSyncError ? <Text style={[styles.help, styles.statusError]}>{sync.status.lastSyncError}</Text> : null}
            <AnimatedButton variant="accent" onPress={sync.run} disabled={sync.syncing} style={styles.button}>
              {() =>
                sync.syncing ? (
                  <ActivityIndicator color={colors.onAccent} />
                ) : (
                  <>
                    <Feather name="refresh-cw" size={16} color={colors.onAccent} />
                    <Text style={styles.buttonText}>Sincronizar agora</Text>
                  </>
                )
              }
            </AnimatedButton>
            <Text style={styles.help}>
              Automática todo dia depois das 3h: o Android roda a tarefa quando permite (com bateria e internet), e o app também confere
              sempre que é aberto. Se o PC estiver desligado, o que falta fica guardado e é enviado na próxima tentativa.
            </Text>
          </FadeIn>
        ) : null}

        {health ? (
          <FadeIn delay={120} style={styles.card}>
            <HealthCard control={health} />
          </FadeIn>
        ) : null}

        {loadStats ? (
          <FadeIn delay={200} style={styles.card}>
            <Text style={styles.cardTitle}>Aprendizado</Text>
            <AnimatedButton variant="outline" onPress={showStats} disabled={busy} style={styles.button}>
              {() => (
                <>
                  <Feather name="activity" size={16} color={colors.accentText} />
                  <Text style={[styles.buttonText, { color: colors.ink }]}>Ver o que o A.RION aprendeu</Text>
                </>
              )}
            </AnimatedButton>
            {stats ? <StatsView stats={stats} /> : null}
          </FadeIn>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function StatsView({ stats }: { stats: Stats }) {
  const styles = useStyles(makeStyles);
  return (
    <FadeIn style={styles.stats}>
      <Row label="Memórias guardadas" value={String(stats.memorias)} />
      <Row label="Avaliações" value={`${stats.avaliacoes} (${stats.avaliacoes_positivas} positivas)`} />
      <Row
        label="Ranking de memórias"
        value={stats.ranking_de_memorias_aprendido ? 'aprendido' : `aprendendo (${stats.exemplos_ranking} exemplos)`}
      />
      {stats.sinais && Object.keys(stats.sinais).length > 0 ? (
        <>
          <Text style={styles.statsTitle}>Sinais aprendidos</Text>
          <Text style={styles.help}>
            {Object.entries(stats.sinais)
              .sort((a, b) => b[1] - a[1])
              .map(([kind, n]) => `${SIGNAL_LABELS[kind] ?? kind}: ${n}`)
              .join(' · ')}
          </Text>
        </>
      ) : null}
      <Text style={styles.statsTitle}>Estilo preferido</Text>
      {stats.estilo_aprendido ? (
        Object.entries(stats.estilo_preferido).map(([key, pref]) => (
          <Row
            key={key}
            label={CASES[key] ?? key}
            value={pref ? `${describeStyle(pref.estilo)} (${Math.round(pref.chance_de_gostar * 100)}%)` : '-'}
          />
        ))
      ) : (
        <Text style={styles.help}>
          Ainda aprendendo ({stats.exemplos_estilo ?? 0} de 6 exemplos). Ele aprende com 👍/👎 e também sozinho: quando
          você copia, refaz, agradece, diz “não foi isso” ou pede mais curto.
        </Text>
      )}
    </FadeIn>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    back: { width: 36, height: 36, borderRadius: 10 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 20, fontWeight: '600', paddingLeft: 6 },
    body: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 16, padding: 18, gap: 10 },
    cardTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600', marginBottom: 2 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 4 },
    help: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, lineHeight: 19 },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 11,
      fontSize: 15,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid', // com 'auto' o Chrome desenha um anel colorido mesmo com largura 0
      outlineWidth: 0,
    },
    inputFocused: { borderColor: c.accentLine },
    segments: { flexDirection: 'row', gap: 8 },
    segmentCell: { flex: 1 },
    segment: { borderRadius: 10, minHeight: 44, gap: 8, paddingHorizontal: 8 },
    segmentText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, flexShrink: 1, textAlign: 'center' },
    segmentTextActive: { color: c.accentText, fontWeight: '600' },
    button: { borderRadius: 10, height: 44, gap: 8, marginTop: 6 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 15, fontWeight: '600' },
    status: { fontFamily: fonts.sans, fontSize: 14, textAlign: 'center', color: c.muted },
    statusError: { color: c.danger },
    syncState: { fontFamily: fonts.sans, color: c.ink, fontSize: 14 },
    stats: { gap: 8, paddingTop: 6 },
    statsTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 6 },
    row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
    rowLabel: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, flexShrink: 1 },
    rowValue: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  });
