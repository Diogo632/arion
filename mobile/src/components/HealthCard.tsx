// Saúde do A.RION (Configurações): modelos prontos ou sem cota, uso de hoje, tempos, backup, voz e app web.
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { ApiError, type BackupInfo, type Health, type ModelHealth } from '../api';
import { modelLabel, secondsLabel } from '../modelNames';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';

export type HealthControl = { load: () => Promise<Health>; backupNow: () => Promise<BackupInfo> };

const pad = (n: number) => String(n).padStart(2, '0');
function when(seconds?: number | null): string {
  if (!seconds) return '';
  const d = new Date(seconds * 1000);
  const today = new Date();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === today.toDateString() ? `hoje às ${time}` : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} às ${time}`;
}
function size(bytes?: number): string {
  if (!bytes) return '';
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function ModelRow({ m }: { m: ModelHealth }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const dot = m.estado === 'pronto' ? colors.ok : m.estado === 'sem cota' || m.estado === 'instável' ? colors.warn : colors.faint;
  const status =
    m.estado === 'sem cota'
      ? `sem cota até ${when(m.volta_em).replace('hoje às ', '')}`
      : m.estado === 'instável'
        ? `travou há pouco · volta às ${when(m.volta_em).replace('hoje às ', '')}`
        : m.estado === 'desligado'
        ? 'desligado (sem chave)'
        : 'pronto';
  const details = [
    status,
    m.respostas_hoje ? `${m.respostas_hoje} hoje` : '',
    m.pedidos_restantes ? `restam ${m.pedidos_restantes.split('/')[0]} pedidos` : '',
  ].filter(Boolean);
  return (
    <View style={styles.modelRow}>
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={styles.modelName} numberOfLines={1}>
        {modelLabel(m.provedor === 'groq' ? `groq:${m.nome}` : m.nome)}
      </Text>
      <Text style={styles.modelInfo} numberOfLines={2}>
        {details.join(' · ')}
      </Text>
    </View>
  );
}

export function HealthCard({ control }: { control: HealthControl }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [backingUp, setBackingUp] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    control
      .load()
      .then((h) => {
        setHealth(h);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui ler a saúde do servidor.'))
      .finally(() => setLoading(false));
  }, [control]);

  useEffect(() => {
    let alive = true;
    control
      .load()
      .then((h) => alive && setHealth(h))
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'Não consegui ler a saúde do servidor.'));
    return () => {
      alive = false;
    };
  }, [control]);

  async function backupNow() {
    setBackingUp(true);
    setError('');
    try {
      await control.backupNow();
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'O backup falhou.');
    } finally {
      setBackingUp(false);
    }
  }

  const today = health?.hoje;
  const backup = health?.backup;
  return (
    <View style={styles.wrap}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>Saúde do A.RION</Text>
        <AnimatedButton variant="ghost" onPress={load} disabled={loading} style={styles.refresh} accessibilityLabel="Atualizar">
          {(hovered) =>
            loading ? (
              <ActivityIndicator size="small" color={colors.muted} />
            ) : (
              <Feather name="refresh-cw" size={15} color={hovered ? colors.ink : colors.muted} />
            )
          }
        </AnimatedButton>
      </View>
      {!health && !error ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {health ? (
        <>
          <Text style={styles.label}>Modelos de IA (na ordem em que são tentados)</Text>
          {health.modelos.map((m) => (
            <ModelRow key={`${m.provedor}-${m.nome}`} m={m} />
          ))}

          <Text style={styles.label}>Hoje</Text>
          <Text style={styles.line}>
            {today?.respostas
              ? `${today.respostas} respostas (${today.simples} simples, pelos modelos rápidos)`
              : 'Nenhuma resposta ainda hoje.'}
          </Text>
          {today?.tempo_medio != null ? (
            <Text style={styles.line}>
              Tempo médio {secondsLabel(today.tempo_medio)}
              {today.primeiro_texto_medio != null ? ` · começa a escrever em ${secondsLabel(today.primeiro_texto_medio)}` : ''}
            </Text>
          ) : null}

          {health.semana?.respostas ? (
            <>
              <Text style={styles.label}>Últimos {health.semana.dias} dias (do log do servidor)</Text>
              <Text style={styles.line}>
                {health.semana.respostas} respostas · tempo médio {secondsLabel(health.semana.tempo_medio ?? 0)}
                {health.semana.tempo_p90 != null ? ` · as mais lentas passam de ${secondsLabel(health.semana.tempo_p90)}` : ''}
                {health.semana.primeiro_texto_medio != null ? ` · começa a escrever em ${secondsLabel(health.semana.primeiro_texto_medio)}` : ''}
              </Text>
              <Text style={styles.line}>
                {health.semana.reserva
                  ? `Caiu no modelo reserva ${health.semana.reserva} ${health.semana.reserva === 1 ? 'vez' : 'vezes'}.`
                  : 'Não precisou do modelo reserva.'}
              </Text>
              {health.semana.modelos.map((m) => (
                <Text key={m.modelo} style={styles.line}>
                  {modelLabel(m.modelo)}: {m.respostas} respostas
                  {m.falhas
                    ? ` · ${m.falhas} falha${m.falhas === 1 ? '' : 's'} (${Object.entries(m.tipos)
                        .map(([k, v]) => `${v} ${k}`)
                        .join(', ')})`
                    : ''}
                </Text>
              ))}
              {health.semana.ultimas_falhas.length ? (
                <Text style={styles.muted}>
                  Últimas falhas: {health.semana.ultimas_falhas.map((f) => `${f.quando.slice(8, 10)}/${f.quando.slice(5, 7)} ${f.quando.slice(11, 16)} ${modelLabel(f.modelo)} (${f.tipo})`).join(' · ')}
                </Text>
              ) : null}
            </>
          ) : null}

          <Text style={styles.label}>Backup (banco de conversas e aprendizado)</Text>
          <Text style={styles.line}>
            {!backup?.ativo
              ? 'Backup desligado no servidor.'
              : backup.arquivo
                ? `Último ${when(backup.quando)} · ${size(backup.tamanho)} · ${backup.copias} cópia${backup.copias === 1 ? '' : 's'} no OneDrive`
                : 'Ainda não houve backup (o primeiro sai em até 1 minuto depois de ligar o servidor).'}
          </Text>
          {backup?.erro ? <Text style={styles.error}>Último erro: {backup.erro}</Text> : null}
          {backup?.ativo ? (
            <AnimatedButton variant="outline" onPress={backupNow} disabled={backingUp} style={styles.button} accessibilityLabel="Fazer backup agora">
              {() =>
                backingUp ? (
                  <ActivityIndicator size="small" color={colors.muted} />
                ) : (
                  <>
                    <Feather name="upload-cloud" size={15} color={colors.ink} />
                    <Text style={styles.buttonText}>Fazer backup agora</Text>
                  </>
                )
              }
            </AnimatedButton>
          ) : null}

          <Text style={styles.label}>Servidor</Text>
          <Text style={styles.line}>
            No ar desde {when(health.servidor.no_ar_desde)} · {health.memorias} memórias · versão {health.servidor.versao}
          </Text>
          <Text style={styles.line}>
            Voz: {health.voz.falar ? 'falando' : 'sem voz'} · microfone {health.voz.ouvir ? 'pronto' : 'indisponível'}
            {health.app_web.app_web ? ` · app web gerado ${when(health.app_web.gerado_em)}` : ' · app web não gerado'}
          </Text>
        </>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 6 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600' },
    refresh: { width: 32, height: 32, borderRadius: 8 },
    loading: { alignSelf: 'flex-start', marginVertical: 6 },
    label: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600', marginTop: 8 },
    line: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, lineHeight: 20 },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, lineHeight: 18 },
    modelRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    modelName: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, flexShrink: 0 },
    modelInfo: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, flex: 1, textAlign: 'right' },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13 },
    button: { alignSelf: 'flex-start', borderRadius: 10, height: 38, paddingHorizontal: 14, gap: 8, marginTop: 4 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
  });
