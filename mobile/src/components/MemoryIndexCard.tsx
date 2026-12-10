// Tela de Memórias: o que o A.RION pesquisa antes de responder (memórias, notas do Obsidian, PDFs, arquivos e
// conversas antigas), quanto da busca por significado já está pronta, e a arrumação noturna (com "Arrumar agora").
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { ApiError, type MemoryIndex, type MemorySource, type TidyReport } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';

const SOURCES: { key: MemorySource; one: string; many: string; icon: keyof typeof Feather.glyphMap }[] = [
  { key: 'memoria', one: 'memória', many: 'memórias', icon: 'bookmark' },
  { key: 'nota', one: 'nota', many: 'notas', icon: 'file-text' },
  { key: 'pdf', one: 'PDF', many: 'PDFs', icon: 'file' },
  { key: 'anexo', one: 'arquivo', many: 'arquivos', icon: 'paperclip' },
  { key: 'conversa', one: 'conversa', many: 'conversas', icon: 'message-circle' },
];

const fmt = (n: number) => n.toLocaleString('pt-BR');

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `hoje às ${hm}`;
  if (d.toDateString() === yesterday.toDateString()) return `ontem às ${hm}`;
  return `${d.toLocaleDateString('pt-BR')} às ${hm}`;
}

function bytes(n: number): string {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function describe(r: TidyReport): string {
  const parts = [];
  const merged = r.juntadas.reduce((n, j) => n + j.de.length, 0);
  if (r.juntadas.length) parts.push(`juntou ${merged} memórias repetidas em ${r.juntadas.length}`);
  if (r.sobre_mim) parts.push('atualizou a nota Sobre mim');
  const f = r.faxina;
  if (f?.escondidas.length) {
    const n = f.escondidas.length;
    parts.push(`tirou da busca ${n} ${n === 1 ? 'troca repetida ou desatualizada' : 'trocas repetidas ou desatualizadas'}`);
  }
  if (f?.resumidas) parts.push(`resumiu ${f.resumidas} ${f.resumidas === 1 ? 'conversa antiga' : 'conversas antigas'}`);
  if (f?.vetores_apagados) parts.push(`apagou ${f.vetores_apagados} sobras do índice`);
  if (f && f.liberado > 0) parts.push(`liberou ${bytes(f.liberado)}`);
  if (!parts.length) parts.push(r.erros.length ? 'não terminou' : 'estava tudo em ordem');
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0];
}

export function MemoryIndexCard({
  load,
  tidy,
  onTidied,
}: {
  load: () => Promise<MemoryIndex>;
  tidy?: () => Promise<TidyReport>;
  onTidied?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [index, setIndex] = useState<MemoryIndex | null>(null);
  const [error, setError] = useState('');
  const [tidying, setTidying] = useState(false);
  const [justTidied, setJustTidied] = useState<TidyReport | null>(null);

  const refresh = useCallback(() => {
    load()
      .then((i) => {
        setIndex(i);
        setError('');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Não consegui ver o índice.'));
  }, [load]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30000); // o índice anda sozinho em segundo plano
    return () => clearInterval(timer);
  }, [refresh]);

  async function runTidy() {
    if (!tidy) return;
    setTidying(true);
    try {
      const report = await tidy();
      setJustTidied(report);
      onTidied?.();
      refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'A arrumação falhou.');
    } finally {
      setTidying(false);
    }
  }

  if (!index) {
    return error ? <Text style={styles.muted}>{error}</Text> : null;
  }
  const report = justTidied ?? index.arrumacao;
  const ready = index.trechos ? index.com_vetor / index.trechos : 1;

  return (
    <View style={styles.card}>
      <Text style={styles.title}>O que ele pesquisa antes de responder</Text>
      <View style={styles.chips}>
        {SOURCES.filter((s) => index.fontes[s.key]?.itens).map((s) => {
          const n = index.fontes[s.key]!.itens;
          return (
            <View key={s.key} style={styles.chip}>
              <Feather name={s.icon} size={12} color={colors.muted} />
              <Text style={styles.chipText}>
                {fmt(n)} {n === 1 ? s.one : s.many}
              </Text>
            </View>
          );
        })}
      </View>
      {index.pendentes > 0 ? (
        <>
          <View style={styles.bar}>
            <View style={[styles.barFill, { width: `${Math.max(3, Math.round(ready * 100))}%` }]} />
          </View>
          <Text style={styles.muted}>
            Busca por significado: {fmt(index.com_vetor)} de {fmt(index.trechos)} trechos prontos. Ela é montada aos
            poucos, para caber na cota grátis; o resto já é achado pelas palavras.
          </Text>
        </>
      ) : (
        <Text style={styles.muted}>
          <Feather name="check" size={12} color={colors.ok} /> Busca por significado e por palavras pronta nos{' '}
          {fmt(index.trechos)} trechos.
        </Text>
      )}
      {index.erro ? <Text style={styles.warn}>{index.erro}</Text> : null}

      <View style={styles.divider} />
      <View style={styles.tidyRow}>
        <Feather name="wind" size={15} color={colors.muted} />
        <Text style={styles.tidyText}>
          {report
            ? `Arrumação ${when(report.quando)}: ${describe(report)}.`
            : 'A arrumação roda toda madrugada: junta memórias repetidas, refaz a nota Sobre mim e faz a faxina do histórico.'}
        </Text>
        {tidy ? (
          <AnimatedButton variant="outline" onPress={runTidy} disabled={tidying} style={styles.button} accessibilityLabel="Arrumar as memórias agora">
            {() => (tidying ? <ActivityIndicator size="small" color={colors.muted} /> : <Text style={styles.buttonText}>Arrumar agora</Text>)}
          </AnimatedButton>
        ) : null}
      </View>
      {report && report.juntadas.length > 0 ? (
        <View style={styles.merges}>
          {report.juntadas.slice(0, 5).map((j) => (
            <Text key={j.arquivo} style={styles.merge} numberOfLines={2}>
              • {j.de.join(' + ')} → <Text style={styles.mergeTo}>{j.para}</Text>
            </Text>
          ))}
          <Text style={styles.faint}>As antigas foram para a lixeira do Obsidian (.trash), dá para recuperar.</Text>
        </View>
      ) : null}
      {report?.faxina?.escondidas.length ? (
        <View style={styles.merges}>
          {report.faxina.escondidas.slice(0, 5).map((h, i) => (
            <Text key={`${h.pergunta}-${i}`} style={styles.merge} numberOfLines={1}>
              • “{h.pergunta}” — {h.motivo === 'repetida' ? 'repetida' : 'desatualizada'}
            </Text>
          ))}
          <Text style={styles.faint}>Saíram só da busca: as conversas continuam inteiras no histórico e no Obsidian.</Text>
        </View>
      ) : null}
      {report?.erros?.length ? <Text style={styles.warn}>{report.erros.join(' · ')}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 14, padding: 16, gap: 10 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, fontWeight: '600' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: c.hover,
    },
    chipText: { fontFamily: fonts.sans, color: c.ink, fontSize: 12.5 },
    bar: { height: 5, borderRadius: 3, backgroundColor: c.hover, overflow: 'hidden' },
    barFill: { height: 5, borderRadius: 3, backgroundColor: c.accent },
    muted: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, lineHeight: 19 },
    faint: { fontFamily: fonts.sans, color: c.faint, fontSize: 12, lineHeight: 17 },
    warn: { fontFamily: fonts.sans, color: c.warn, fontSize: 12.5, lineHeight: 18 },
    divider: { height: 1, backgroundColor: c.line, marginVertical: 2 },
    tidyRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
    tidyText: { flex: 1, minWidth: 200, fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, lineHeight: 19 },
    button: { height: 34, borderRadius: 9, paddingHorizontal: 12, minWidth: 118 },
    buttonText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    merges: { gap: 4, paddingLeft: 25 },
    merge: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, lineHeight: 18 },
    mergeTo: { color: c.ink, fontWeight: '600' },
  });
