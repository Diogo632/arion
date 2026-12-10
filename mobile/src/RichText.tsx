// Markdown das respostas: **negrito**, *itálico*, ~~riscado~~, `código`, blocos ``` com cores e botão Copiar,
// tabelas de verdade (com rolagem lateral), tópicos, listas numeradas, citações (>), linhas (---), títulos e links.
import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { useState, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { highlight, TOKEN_COLORS } from './highlight';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';

const INLINE = /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|(?<![\w*])\*[^*\s][^*\n]*?\*(?![\w*])|(?<!\w)_[^_\s][^_\n]*?_(?!\w))/g;
const MONO = 'ui-monospace, "Cascadia Code", Consolas, "SF Mono", Menlo, monospace';

type Styles = ReturnType<typeof makeStyles>;

export function openLink(url: string) {
  if (/^https?:\/\//i.test(url)) Linking.openURL(url).catch(() => undefined);
}

function inline(text: string, styles: Styles): ReactNode[] {
  return text
    .split(INLINE)
    .filter((part) => part !== '' && part !== undefined)
    .map((part, i) => {
      if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
        return (
          <Text key={i} style={styles.bold}>
            {inline(part.slice(2, -2), styles)}
          </Text>
        );
      }
      if (part.length > 4 && part.startsWith('~~') && part.endsWith('~~')) {
        return (
          <Text key={i} style={styles.strike}>
            {part.slice(2, -2)}
          </Text>
        );
      }
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
        return (
          <Text key={i} style={styles.code}>
            {part.slice(1, -1)}
          </Text>
        );
      }
      const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (link) {
        return (
          <Text key={i} style={styles.link} onPress={() => openLink(link[2])}>
            {link[1]}
          </Text>
        );
      }
      if (part.length > 2 && ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_')))) {
        return (
          <Text key={i} style={styles.italic}>
            {part.slice(1, -1)}
          </Text>
        );
      }
      return part;
    });
}

// ---------- bloco de código ----------
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [copied, setCopied] = useState(false);
  const [hover, setHover] = useState(false);

  async function copy() {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  return (
    <View style={styles.codeBlock}>
      <View style={styles.codeHead}>
        <Text style={styles.codeLang}>{lang || 'código'}</Text>
        <Pressable
          onPress={copy}
          onHoverIn={() => setHover(true)}
          onHoverOut={() => setHover(false)}
          style={[styles.copy, hover && styles.copyHover]}
          accessibilityRole="button"
          accessibilityLabel="Copiar código"
        >
          <Feather name={copied ? 'check' : 'copy'} size={12} color={copied ? colors.ok : '#cfc8bb'} />
          <Text style={styles.copyText}>{copied ? 'Copiado' : 'Copiar'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.codeScroll}>
        <Text style={styles.codeText} selectable>
          {highlight(code, lang).map((t, i) =>
            TOKEN_COLORS[t.kind] ? (
              <Text key={i} style={{ color: TOKEN_COLORS[t.kind], fontStyle: t.kind === 'comment' ? 'italic' : 'normal' }}>
                {t.text}
              </Text>
            ) : (
              t.text
            ),
          )}
        </Text>
      </ScrollView>
    </View>
  );
}

// ---------- tabela ----------
type Align = 'left' | 'center' | 'right';

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

const isSeparator = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function Table({ header, aligns, rows, reading }: { header: string[]; aligns: Align[]; rows: string[][]; reading: boolean }) {
  const styles = useStyles(makeStyles);
  const cols = header.length;
  const cell = (text: string, c: number, head: boolean, key: string) => (
    <View key={key} style={[styles.cell, c === cols - 1 && styles.cellLast]}>
      <Text style={[styles.cellText, reading && styles.cellReading, head && styles.bold, { textAlign: aligns[c] ?? 'left' }]} selectable>
        {inline(text, styles)}
      </Text>
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator style={styles.tableScroll}>
      <View style={styles.table}>
        <View style={[styles.row, styles.headRow]}>{header.map((h, c) => cell(h, c, true, `h${c}`))}</View>
        {rows.map((r, i) => (
          <View key={i} style={[styles.row, i === rows.length - 1 && styles.rowLast, i % 2 === 1 && styles.rowAlt]}>
            {Array.from({ length: cols }, (_, c) => cell(r[c] ?? '', c, false, `${i}-${c}`))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

// reading: texto das respostas, um pouco maior e com mais espaço entre linhas
export function RichText({ text, reading = false }: { text: string; reading?: boolean }) {
  const styles = useStyles(makeStyles);
  const base = reading ? [styles.text, styles.reading] : [styles.text];
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const key = String(i);

    const fence = line.match(/^\s*```\s*([\w+#.-]*)/);
    if (fence) {
      const code: string[] = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) code.push(lines[j++]);
      blocks.push(<CodeBlock key={key} code={code.join('\n')} lang={fence[1]} />);
      i = j; // pula o ``` de fechamento (ou o fim, se a resposta ainda está chegando)
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const header = splitRow(line);
      const aligns: Align[] = splitRow(lines[i + 1]).map((s) =>
        s.startsWith(':') && s.endsWith(':') ? 'center' : s.endsWith(':') ? 'right' : 'left',
      );
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes('|') && lines[j].trim()) rows.push(splitRow(lines[j++]));
      blocks.push(<Table key={key} header={header} aligns={aligns} rows={rows} reading={reading} />);
      i = j - 1;
      continue;
    }

    if (!line.trim()) {
      blocks.push(<View key={key} style={styles.gap} />);
      continue;
    }
    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      blocks.push(<View key={key} style={styles.rule} />);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <Text key={key} style={[...base, styles.bold, level <= 1 ? styles.h1 : level === 2 ? styles.h2 : styles.h3]} selectable>
          {inline(heading[2], styles)}
        </Text>,
      );
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      blocks.push(
        <View key={key} style={styles.quote}>
          <Text style={[...base, styles.quoteText]} selectable>
            {inline(quote[1], styles)}
          </Text>
        </View>,
      );
      continue;
    }
    const bullet = line.match(/^(\s*)[-*•+]\s+(.*)$/);
    const numbered = line.match(/^(\s*)(\d{1,3})[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const indent = (bullet ?? numbered)![1].length;
      const marker = bullet ? '•' : `${numbered![2]}.`;
      const content = bullet ? bullet[2] : numbered![3];
      const task = content.match(/^\[( |x|X)\]\s+(.*)$/);
      blocks.push(
        <View key={key} style={[styles.bulletRow, { paddingLeft: Math.min(indent, 8) * 4 }]}>
          <Text style={[...base, styles.marker, !bullet && styles.numberMarker]}>{task ? (task[1] === ' ' ? '☐' : '☑') : marker}</Text>
          <Text style={[...base, styles.flex]} selectable>
            {inline(task ? task[2] : content, styles)}
          </Text>
        </View>,
      );
      continue;
    }
    blocks.push(
      <Text key={key} style={base} selectable>
        {inline(line, styles)}
      </Text>,
    );
  }
  return <View>{blocks}</View>;
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    text: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, lineHeight: 23 },
    reading: { fontSize: 15.5, lineHeight: 25.5 },
    bold: { fontWeight: '700' },
    italic: { fontStyle: 'italic' },
    strike: { textDecorationLine: 'line-through', color: c.muted },
    h1: { marginTop: 8, fontSize: 20, lineHeight: 28 },
    h2: { marginTop: 8, fontSize: 18, lineHeight: 26 },
    h3: { marginTop: 6, fontSize: 16.5 },
    code: { fontFamily: MONO, backgroundColor: c.inlineCode, color: c.ink, fontSize: 13.5, borderRadius: 4, paddingHorizontal: 4 },
    codeBlock: { backgroundColor: c.codeBg, borderRadius: 12, marginVertical: 8, overflow: 'hidden' },
    codeHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingLeft: 14,
      paddingRight: 6,
      paddingVertical: 5,
      backgroundColor: 'rgba(255,255,255,0.05)',
    },
    codeLang: { fontFamily: fonts.sans, color: '#a8a092', fontSize: 12 },
    copy: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, cursor: 'pointer' },
    copyHover: { backgroundColor: 'rgba(255,255,255,0.08)' },
    copyText: { fontFamily: fonts.sans, color: '#cfc8bb', fontSize: 12 },
    codeScroll: { padding: 14, paddingTop: 10, minWidth: '100%' },
    codeText: { fontFamily: MONO, color: c.codeText, fontSize: 13.5, lineHeight: 20 },
    link: { color: c.accentText, textDecorationLine: 'underline' },
    bulletRow: { flexDirection: 'row', marginVertical: 2 },
    marker: { minWidth: 18 },
    numberMarker: { minWidth: 24, color: c.muted },
    flex: { flex: 1 },
    gap: { height: 10 },
    rule: { height: 1, backgroundColor: c.line, marginVertical: 12 },
    quote: { borderLeftWidth: 3, borderLeftColor: c.lineStrong, paddingLeft: 12, marginVertical: 2 },
    quoteText: { color: c.muted },
    tableScroll: { marginVertical: 8 },
    table: { borderWidth: 1, borderColor: c.line, borderRadius: 10, overflow: 'hidden', minWidth: '100%' },
    row: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: c.line },
    rowLast: { borderBottomWidth: 0 },
    rowAlt: { backgroundColor: c.hover },
    headRow: { backgroundColor: c.userBubble },
    cell: { minWidth: 96, maxWidth: 300, flexGrow: 1, flexBasis: 0, paddingHorizontal: 12, paddingVertical: 8, borderRightWidth: 1, borderRightColor: c.line },
    cellLast: { borderRightWidth: 0 },
    cellText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, lineHeight: 20 },
    cellReading: { fontSize: 14.5, lineHeight: 21 },
  });
