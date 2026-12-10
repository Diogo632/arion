// Painel de memórias: tudo o que o A.RION guardou sobre você (as notas de Memórias/ no Obsidian).
// Dá para buscar, filtrar por tipo, criar, editar e apagar (apagadas vão para a lixeira .trash do cofre).
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError, type MemoryItem, type MemoryKind } from './api';
import { AnimatedButton } from './components/AnimatedButton';
import { FadeIn } from './components/FadeIn';
import { MemoryIndexCard } from './components/MemoryIndexCard';
import type { Brain, MemoryInput } from './brain/types';
import { confirmAction } from './dialogs';
import { fonts, type Palette } from './theme';
import { useStyles, useTheme } from './ThemeContext';

type FeatherName = keyof typeof Feather.glyphMap;

const KINDS: { kind: MemoryKind; label: string; plural: string; icon: FeatherName }[] = [
  { kind: 'fato', label: 'Fato', plural: 'Fatos', icon: 'info' },
  { kind: 'preferencia', label: 'Preferência', plural: 'Preferências', icon: 'heart' },
  { kind: 'licao', label: 'Lição', plural: 'Lições', icon: 'award' },
  { kind: 'pesquisa', label: 'Pesquisa', plural: 'Pesquisas', icon: 'globe' },
  { kind: 'nota', label: 'Nota', plural: 'Notas', icon: 'file-text' },
];
const kindInfo = (k: MemoryKind) => KINDS.find((x) => x.kind === k) ?? KINDS[0];

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso;
}

function sourceLabel(fonte: string): string {
  if (!fonte) return '';
  if (fonte === 'app') return 'criada por você';
  if (fonte === 'conversa' || fonte === 'reflexao') return 'aprendida na conversa';
  if (fonte === 'feedback') return 'do seu feedback';
  return `via ${fonte}`; // veio de outro aparelho na sincronização
}

// busca sem diferenciar acentos nem maiúsculas
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function MemoryEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial?: MemoryItem;
  onSave: (m: MemoryInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [text, setText] = useState(initial?.text ?? '');
  const [kind, setKind] = useState<MemoryKind>(initial?.kind ?? 'fato');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState<'title' | 'text' | null>(null);

  async function save() {
    if (!text.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      await onSave({ title: title.trim(), text: text.trim(), kind });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui salvar.');
      setSaving(false);
    }
  }

  return (
    <FadeIn from="scale" style={[styles.card, styles.editor]}>
      <Text style={styles.editorTitle}>{initial ? 'Editar memória' : 'Nova memória'}</Text>
      <TextInput
        style={[styles.input, focused === 'title' && styles.inputFocused]}
        onFocus={() => setFocused('title')}
        onBlur={() => setFocused(null)}
        value={title}
        onChangeText={setTitle}
        placeholder="Título (opcional)"
        placeholderTextColor={colors.faint}
        maxLength={120}
        autoFocus={!initial}
      />
      <TextInput
        style={[styles.input, styles.textArea, focused === 'text' && styles.inputFocused]}
        onFocus={() => setFocused('text')}
        onBlur={() => setFocused(null)}
        value={text}
        onChangeText={setText}
        placeholder="O que o A.RION deve lembrar? Ex.: Prefiro respostas curtas e diretas."
        placeholderTextColor={colors.faint}
        multiline
        maxLength={4000}
        autoFocus={!!initial}
      />
      <View style={styles.kinds}>
        {KINDS.map((k) => (
          <AnimatedButton
            key={k.kind}
            variant="outline"
            active={kind === k.kind}
            onPress={() => setKind(k.kind)}
            style={styles.chip}
            accessibilityLabel={`Tipo ${k.label}`}
          >
            {() => (
              <>
                <Feather name={k.icon} size={13} color={kind === k.kind ? colors.accentText : colors.muted} />
                <Text style={[styles.chipText, kind === k.kind && styles.chipTextActive]}>{k.label}</Text>
              </>
            )}
          </AnimatedButton>
        ))}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.editorActions}>
        <AnimatedButton variant="ghost" onPress={onCancel} style={styles.secondary} accessibilityLabel="Cancelar">
          {() => <Text style={styles.secondaryText}>Cancelar</Text>}
        </AnimatedButton>
        <AnimatedButton variant="accent" onPress={save} disabled={!text.trim() || saving} style={styles.primary} accessibilityLabel="Salvar memória">
          {() =>
            saving ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Text style={styles.primaryText}>Salvar</Text>
            )
          }
        </AnimatedButton>
      </View>
    </FadeIn>
  );
}

function MemoryCard({ memory, onEdit, onDelete }: { memory: MemoryItem; onEdit: () => void; onDelete: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const info = kindInfo(memory.kind);
  const long = memory.text.length > 260 || memory.text.split('\n').length > 4;
  const source = sourceLabel(memory.fonte);

  return (
    <View
      style={styles.card}
      // no PC as ações ficam mais visíveis ao passar o mouse
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <View style={styles.cardTop}>
        <View style={styles.badge}>
          <Feather name={info.icon} size={12} color={colors.muted} />
          <Text style={styles.badgeText}>{info.label}</Text>
        </View>
        <Text style={styles.meta} numberOfLines={1}>
          {formatDate(memory.date)}
          {source ? ` · ${source}` : ''}
        </Text>
        <View style={[styles.cardActions, { opacity: hovered ? 1 : 0.55 }]}>
          <AnimatedButton variant="ghost" onPress={onEdit} style={styles.iconButton} accessibilityLabel={`Editar ${memory.title}`}>
            {(h) => <Feather name="edit-2" size={14} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
          <AnimatedButton variant="ghost" onPress={onDelete} style={styles.iconButton} accessibilityLabel={`Apagar ${memory.title}`}>
            {(h) => <Feather name="trash-2" size={14} color={h ? colors.danger : colors.muted} />}
          </AnimatedButton>
        </View>
      </View>
      <Text style={styles.cardTitle}>{memory.title}</Text>
      <Text style={styles.cardText} numberOfLines={expanded ? undefined : 4}>
        {memory.text}
      </Text>
      {long ? (
        <Text style={styles.more} onPress={() => setExpanded((e) => !e)}>
          {expanded ? 'Mostrar menos' : 'Mostrar tudo'}
        </Text>
      ) : null}
    </View>
  );
}

export function MemoryScreen({
  brain,
  sidebarVisible,
  onOpenSidebar,
}: {
  brain: Brain;
  sidebarVisible: boolean;
  onOpenSidebar: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MemoryKind | 'todas'>('todas');
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);

  const load = useCallback(() => {
    if (!brain.listMemories) return;
    brain
      .listMemories()
      .then((list) => {
        setItems(list);
        setLoadError('');
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'Não consegui carregar as memórias.'));
  }, [brain]);

  useEffect(load, [load]);
  const indexLoader = useCallback(() => brain.memoryIndex!(), [brain]);
  const tidyRunner = useCallback(() => brain.tidyMemories!(), [brain]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const m of items ?? []) c[m.kind] = (c[m.kind] ?? 0) + 1;
    return c;
  }, [items]);

  const visible = useMemo(() => {
    const q = norm(query.trim());
    return (items ?? []).filter(
      (m) => (filter === 'todas' || m.kind === filter) && (!q || norm(`${m.title}\n${m.text}`).includes(q)),
    );
  }, [items, query, filter]);

  async function create(m: MemoryInput) {
    const created = await brain.createMemory!(m);
    setItems((list) => [created, ...(list ?? [])]);
    setEditing(null);
  }

  async function update(id: string, m: MemoryInput) {
    const updated = await brain.updateMemory!(id, m);
    setItems((list) => (list ?? []).map((x) => (x.id === id ? updated : x)));
    setEditing(null);
  }

  function remove(m: MemoryItem) {
    confirmAction(
      'Apagar memória',
      `Apagar "${m.title}"? O A.RION deixa de usá-la. O arquivo vai para a lixeira do Obsidian (.trash), dá para recuperar de lá.`,
      'Apagar',
      () => {
        brain
          .deleteMemory!(m.id)
          .then(() => setItems((list) => (list ?? []).filter((x) => x.id !== m.id)))
          .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'Não consegui apagar.'));
      },
    );
  }

  const total = items?.length ?? 0;
  const filters: { key: MemoryKind | 'todas'; label: string; count: number; icon?: FeatherName }[] = [
    { key: 'todas', label: 'Todas', count: total },
    ...KINDS.filter((k) => counts[k.kind]).map((k) => ({ key: k.kind, label: k.plural, count: counts[k.kind], icon: k.icon })),
  ];

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        {!sidebarVisible ? (
          <AnimatedButton variant="ghost" onPress={onOpenSidebar} style={styles.headerIcon} accessibilityLabel="Abrir barra lateral">
            {(hovered) => <Feather name="sidebar" size={18} color={hovered ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
        <Text style={styles.title}>Memórias</Text>
        {brain.createMemory ? (
          <AnimatedButton
            variant="accent"
            onPress={() => setEditing('new')}
            disabled={editing === 'new'}
            style={styles.newButton}
            accessibilityLabel="Nova memória"
          >
            {() => (
              <>
                <Feather name="plus" size={15} color={colors.onAccent} />
                <Text style={styles.primaryText}>Nova</Text>
              </>
            )}
          </AnimatedButton>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          O que o A.RION sabe sobre você. Cada memória é uma nota na pasta Memórias/ do Obsidian; antes de responder
          ele também pesquisa suas outras notas, PDFs, arquivos enviados e conversas antigas.
        </Text>

        {brain.memoryIndex ? (
          <MemoryIndexCard load={indexLoader} tidy={brain.tidyMemories ? tidyRunner : undefined} onTidied={load} />
        ) : null}

        <View style={[styles.search, searchFocused && styles.inputFocused]}>
          <Feather name="search" size={15} color={colors.faint} />
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Buscar nas memórias"
            placeholderTextColor={colors.faint}
            accessibilityLabel="Buscar nas memórias"
          />
          {query ? (
            <AnimatedButton variant="ghost" onPress={() => setQuery('')} style={styles.iconButton} accessibilityLabel="Limpar busca">
              {(h) => <Feather name="x" size={14} color={h ? colors.ink : colors.muted} />}
            </AnimatedButton>
          ) : null}
        </View>

        {total > 0 ? (
          <View style={styles.kinds}>
            {filters.map((f) => (
              <AnimatedButton
                key={f.key}
                variant="outline"
                active={filter === f.key}
                onPress={() => setFilter(f.key)}
                style={styles.chip}
                accessibilityLabel={`Filtrar ${f.label}`}
              >
                {() => (
                  <>
                    {f.icon ? <Feather name={f.icon} size={13} color={filter === f.key ? colors.accentText : colors.muted} /> : null}
                    <Text style={[styles.chipText, filter === f.key && styles.chipTextActive]}>{f.label}</Text>
                    <Text style={styles.chipCount}>{f.count}</Text>
                  </>
                )}
              </AnimatedButton>
            ))}
          </View>
        ) : null}

        {editing === 'new' ? <MemoryEditor onSave={create} onCancel={() => setEditing(null)} /> : null}

        {loadError ? (
          <View style={styles.card}>
            <Text style={styles.error}>{loadError}</Text>
            <AnimatedButton variant="outline" onPress={load} style={styles.secondary} accessibilityLabel="Tentar de novo">
              {() => <Text style={styles.secondaryText}>Tentar de novo</Text>}
            </AnimatedButton>
          </View>
        ) : null}

        {items === null && !loadError ? <ActivityIndicator color={colors.muted} style={styles.loading} /> : null}

        {items !== null && total === 0 && editing !== 'new' ? (
          <FadeIn style={styles.empty}>
            <Feather name="bookmark" size={26} color={colors.faint} />
            <Text style={styles.emptyTitle}>Nenhuma memória ainda</Text>
            <Text style={styles.emptyText}>
              Conforme vocês conversam, o A.RION guarda o que for importante. Você também pode criar uma em “Nova”.
            </Text>
          </FadeIn>
        ) : null}

        {items !== null && total > 0 && visible.length === 0 ? (
          <Text style={styles.emptyText}>Nenhuma memória encontrada.</Text>
        ) : null}

        {visible.map((m, i) =>
          editing === m.id ? (
            <MemoryEditor key={m.id} initial={m} onSave={(x) => update(m.id, x)} onCancel={() => setEditing(null)} />
          ) : (
            <FadeIn key={m.id} delay={Math.min(i, 10) * 30}>
              <MemoryCard
                memory={m}
                onEdit={() => setEditing(m.id)}
                onDelete={() => remove(m)}
              />
            </FadeIn>
          ),
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.bg },
    header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, minHeight: 52 },
    headerIcon: { width: 36, height: 36, borderRadius: 10 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 20, fontWeight: '600', paddingLeft: 6 },
    newButton: { height: 36, borderRadius: 10, paddingHorizontal: 14, gap: 6 },
    body: { padding: 16, paddingTop: 4, gap: 12, maxWidth: 760, width: '100%', alignSelf: 'center', paddingBottom: 40 },
    intro: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, lineHeight: 21 },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingLeft: 14,
      paddingRight: 6,
      height: 44,
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
    },
    searchInput: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 15, outlineStyle: 'solid', outlineWidth: 0 },
    kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { height: 32, borderRadius: 16, paddingHorizontal: 12, gap: 6 },
    chipText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13 },
    chipTextActive: { color: c.accentText, fontWeight: '600' },
    chipCount: { fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 14, padding: 16, gap: 8 },
    cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      backgroundColor: c.hover,
    },
    badgeText: { fontFamily: fonts.sans, color: c.muted, fontSize: 12, fontWeight: '600' },
    meta: { flex: 1, fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    cardActions: { flexDirection: 'row', gap: 2 },
    iconButton: { width: 30, height: 30, borderRadius: 8 },
    cardTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 15.5, fontWeight: '600' },
    cardText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14.5, lineHeight: 22 },
    more: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, fontWeight: '600', textDecorationLine: 'underline' },
    editor: { borderColor: c.lineStrong, gap: 10 },
    editorTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      fontSize: 15,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    textArea: { minHeight: 110, lineHeight: 22, textAlignVertical: 'top' },
    inputFocused: { borderColor: c.accentLine },
    editorActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 2 },
    secondary: { height: 38, borderRadius: 10, paddingHorizontal: 16 },
    secondaryText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600' },
    primary: { height: 38, borderRadius: 10, paddingHorizontal: 20, minWidth: 92 },
    primaryText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 14, fontWeight: '600' },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 14 },
    loading: { marginTop: 30 },
    empty: { alignItems: 'center', gap: 8, paddingVertical: 40, paddingHorizontal: 20 },
    emptyTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 16, fontWeight: '600' },
    emptyText: { fontFamily: fonts.sans, color: c.muted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  });
