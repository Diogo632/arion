// "Consultou 3 memórias": o que o A.RION usou para responder (memórias, notas do cofre, PDFs, arquivos enviados
// e conversas antigas). Fechado por padrão; aberto, mostra o título e um trecho de cada um. Uma conversa antiga
// abre ao tocar; uma memória leva para a tela de Memórias.
import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import type { MemorySource, UsedMemory } from '../api';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { FadeIn } from './FadeIn';

const LOOK: Record<MemorySource, { icon: keyof typeof Feather.glyphMap; label: string }> = {
  memoria: { icon: 'bookmark', label: 'memória' },
  nota: { icon: 'file-text', label: 'nota do Obsidian' },
  pdf: { icon: 'file', label: 'PDF' },
  anexo: { icon: 'paperclip', label: 'arquivo enviado' },
  conversa: { icon: 'message-circle', label: 'conversa antiga' },
};

export function summary(items: UsedMemory[]): string {
  const convs = items.filter((m) => m.origem === 'conversa').length;
  const others = items.length - convs;
  const parts = [];
  if (others) parts.push(`${others} ${others === 1 ? 'memória' : 'memórias'}`);
  if (convs) parts.push(`${convs} ${convs === 1 ? 'conversa antiga' : 'conversas antigas'}`);
  return `Consultou ${parts.join(' e ')}`;
}

export function UsedMemories({
  items,
  onOpen,
  onIrrelevant,
}: {
  items: UsedMemory[];
  onOpen?: (m: UsedMemory) => void;
  onIrrelevant?: (m: UsedMemory) => void; // "não tem a ver": o ranking das memórias aprende com isso
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<number | null>(null); // -1 = o botão; 0..n = um item
  if (!items.length) return null;
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        onHoverIn={() => setHover(-1)}
        onHoverOut={() => setHover(null)}
        style={[styles.toggle, hover === -1 && styles.toggleHover]}
        accessibilityRole="button"
        accessibilityLabel={`${summary(items)}. ${open ? 'Esconder' : 'Mostrar'} quais`}
      >
        <Feather name="book-open" size={12} color={colors.muted} />
        <Text style={styles.toggleText}>{summary(items)}</Text>
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={12} color={colors.muted} />
      </Pressable>
      {open ? (
        <FadeIn style={styles.list}>
          {items.map((m, i) => {
            const look = LOOK[m.origem] ?? LOOK.nota;
            const clickable = !!onOpen && (m.origem === 'conversa' || m.origem === 'memoria');
            const canFlag = !!onIrrelevant && !!m.id;
            // o "não tem a ver" fica ao lado (não dentro) do item: botões aninhados brigam pelo clique no navegador
            return (
              <View key={`${m.ref}-${i}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <Pressable
                  disabled={!clickable}
                  onPress={() => onOpen?.(m)}
                  style={[styles.item, canFlag && styles.itemWithFlag, clickable && hover === i && styles.itemHover, m.irrelevante && styles.faded]}
                  accessibilityLabel={`${look.label}: ${m.titulo}`}
                >
                  <View style={styles.iconWrap}>
                    <Feather name={look.icon} size={13} color={colors.muted} />
                  </View>
                  <View style={styles.texts}>
                    <Text style={styles.title} numberOfLines={1}>
                      {m.titulo}
                      <Text style={styles.kind}>{`  ·  ${look.label}`}</Text>
                      {m.irrelevante ? (
                        <Text style={styles.kind}>{'  ·  marcada: não tem a ver'}</Text>
                      ) : m.usada ? (
                        <Text style={styles.usedTag}>{'  ·  usada na resposta'}</Text>
                      ) : null}
                    </Text>
                    {m.trecho ? (
                      <Text style={styles.snippet} numberOfLines={2}>
                        {m.trecho}
                      </Text>
                    ) : null}
                  </View>
                  {clickable ? <Feather name="chevron-right" size={14} color={colors.faint} /> : null}
                </Pressable>
                {canFlag && !m.irrelevante ? (
                  <Pressable
                    onPress={() => onIrrelevant!(m)}
                    style={[styles.flag, { opacity: hover === i || Platform.OS !== 'web' ? 1 : 0.35 }]}
                    accessibilityRole="button"
                    accessibilityLabel={`Não tem a ver: ${m.titulo}`}
                  >
                    <Feather name="x-circle" size={14} color={colors.muted} />
                    <Text style={styles.flagText}>Não tem a ver</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </FadeIn>
      ) : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 6, alignItems: 'flex-start' },
    toggle: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.surface,
      cursor: 'pointer',
    },
    toggleHover: { borderColor: c.lineStrong },
    toggleText: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    list: {
      alignSelf: 'stretch',
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.surface,
      overflow: 'hidden',
    },
    item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 9 },
    itemHover: { backgroundColor: c.bg, cursor: 'pointer' },
    itemWithFlag: { paddingRight: 118 },
    faded: { opacity: 0.5 },
    usedTag: { fontFamily: fonts.sans, color: c.ok, fontSize: 12, fontWeight: '400' },
    flag: {
      position: 'absolute',
      right: 8,
      top: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 6,
      cursor: 'pointer',
    },
    flagText: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    iconWrap: {
      width: 26,
      height: 26,
      borderRadius: 8,
      backgroundColor: c.bg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    texts: { flex: 1, gap: 2 },
    title: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    kind: { fontFamily: fonts.sans, color: c.faint, fontSize: 12, fontWeight: '400' },
    snippet: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, lineHeight: 18 },
  });
