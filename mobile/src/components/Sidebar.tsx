// Barra lateral no estilo do Claude: marca, nova conversa, busca, conversas recentes agrupadas por dia
// (com menu para renomear e apagar), Memórias e, embaixo, as configurações e o botão de tema claro/escuro.
import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState, type ComponentRef, type RefObject } from 'react';
import { Animated, Easing, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Conversation, Project, RoutineView } from '../api';
import { describeSync, type SyncView } from '../brain/types';
import { confirmAction } from '../dialogs';
import { fonts, layout, nativeDriver, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { useAnimatedValue } from '../useAnimatedValue';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';
import { Mark } from './Mark';

function SpinIcon({ spinning, color }: { spinning: boolean; color: string }) {
  const t = useAnimatedValue(0);
  useEffect(() => {
    if (!spinning) return;
    t.setValue(0);
    const loop = Animated.loop(Animated.timing(t, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: nativeDriver }));
    loop.start();
    return () => loop.stop();
  }, [spinning, t]);
  const rotate = t.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Feather name="refresh-cw" size={15} color={color} />
    </Animated.View>
  );
}

function groupLabel(iso: string, today: Date): string {
  const day = new Date(iso.replace(' ', 'T'));
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(today) - start(day)) / 86400000);
  if (diff <= 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  if (diff < 7) return 'Últimos 7 dias';
  return 'Anteriores';
}

export type ConversationActions = {
  onRename?: (id: string, title: string) => void;
  onDelete?: (id: string) => void;
  onPin?: (id: string, pinned: boolean) => void;
  onMove?: (id: string, project: string) => void; // "" tira do projeto
  onExport?: (id: string) => void;
};

function MenuItem({
  icon,
  label,
  onPress,
  danger,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <AnimatedButton variant="ghost" onPress={onPress} style={styles.menuItem} accessibilityLabel={label}>
      {() => (
        <>
          <Feather name={icon} size={13} color={danger ? colors.danger : colors.ink} />
          <Text style={[styles.menuText, danger && { color: colors.danger }]}>{label}</Text>
        </>
      )}
    </AnimatedButton>
  );
}

// Uma conversa na lista: ao passar o mouse aparece "⋯" com Fixar, Renomear, Mover para projeto, Exportar e
// Apagar (no celular, segure o dedo).
function ConversationItem({
  conversation: c,
  active,
  onOpen,
  actions,
  projects,
}: {
  conversation: Conversation;
  active: boolean;
  onOpen: () => void;
  actions: ConversationActions;
  projects: Project[];
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [menu, setMenu] = useState<false | 'main' | 'move'>(false);
  const [hover, setHover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.titulo);
  const [newProject, setNewProject] = useState('');
  const onRename = actions.onRename ? (title: string) => actions.onRename!(c.id, title) : undefined;
  const onDelete = actions.onDelete ? () => actions.onDelete!(c.id) : undefined;
  const hasMenu = !!(onRename || onDelete || actions.onPin || actions.onMove || actions.onExport);
  const close = () => setMenu(false);

  function save() {
    const title = draft.replace(/\s+/g, ' ').trim();
    setEditing(false);
    if (title && title !== c.titulo) onRename?.(title);
    else setDraft(c.titulo);
  }

  if (editing) {
    return (
      <View style={[styles.item, styles.itemEditing]}>
        <TextInput
          style={styles.renameInput}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={save}
          onBlur={save}
          onKeyPress={(e) => {
            if (Platform.OS === 'web' && e.nativeEvent.key === 'Escape') {
              setDraft(c.titulo);
              setEditing(false);
            }
          }}
          autoFocus
          selectTextOnFocus
          maxLength={120}
          accessibilityLabel="Novo nome da conversa"
        />
      </View>
    );
  }

  // o "⋯" fica ao lado (não dentro) do botão da conversa: botões aninhados brigam pelo hover no navegador
  return (
    <View onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <View>
        <AnimatedButton
          variant="ghost"
          active={active}
          onPress={onOpen}
          onLongPress={hasMenu ? () => setMenu('main') : undefined}
          style={[styles.item, hasMenu && styles.itemWithMenu]}
          accessibilityLabel={c.titulo}
        >
          {() => (
            <>
              {c.fixada ? <Feather name="bookmark" size={11} color={colors.faint} /> : null}
              <Text style={[styles.itemText, active && styles.itemTextActive]} numberOfLines={1}>
                {c.titulo}
              </Text>
            </>
          )}
        </AnimatedButton>
        {hasMenu ? (
          <View style={[styles.dotsWrap, { opacity: hover || active || menu ? 1 : 0 }]}>
            <AnimatedButton
              variant="ghost"
              onPress={() => setMenu((m) => (m ? false : 'main'))}
              style={styles.dots}
              accessibilityLabel={`Opções de ${c.titulo}`}
            >
              {(h) => <Feather name="more-horizontal" size={15} color={h || menu ? colors.ink : colors.muted} />}
            </AnimatedButton>
          </View>
        ) : null}
      </View>
      {menu === 'main' ? (
        <FadeIn style={styles.menu}>
          {actions.onPin ? (
            <MenuItem
              icon="bookmark"
              label={c.fixada ? 'Desafixar' : 'Fixar no topo'}
              onPress={() => {
                close();
                actions.onPin!(c.id, !c.fixada);
              }}
            />
          ) : null}
          {onRename ? (
            <MenuItem
              icon="edit-2"
              label="Renomear"
              onPress={() => {
                close();
                setHover(false); // o campo de edição não acompanha o mouse; volta sem o "⋯" aceso
                setDraft(c.titulo);
                setEditing(true);
              }}
            />
          ) : null}
          {actions.onMove ? (
            <MenuItem icon="folder" label={c.projeto ? 'Mudar de projeto' : 'Mover para projeto'} onPress={() => setMenu('move')} />
          ) : null}
          {actions.onExport ? (
            <MenuItem
              icon="download"
              label="Exportar (Markdown)"
              onPress={() => {
                close();
                actions.onExport!(c.id);
              }}
            />
          ) : null}
          {onDelete ? (
            <MenuItem
              icon="trash-2"
              label="Apagar"
              danger
              onPress={() => {
                close();
                confirmAction(
                  'Apagar conversa',
                  `Apagar "${c.titulo}" do histórico? O registro no Obsidian (Conversas/) continua.`,
                  'Apagar',
                  onDelete,
                );
              }}
            />
          ) : null}
        </FadeIn>
      ) : null}
      {menu === 'move' && actions.onMove ? (
        <FadeIn style={styles.menu}>
          <Text style={styles.menuTitle}>Mover para…</Text>
          {projects
            .filter((p) => p.nome !== c.projeto)
            .map((p) => (
              <MenuItem
                key={p.nome}
                icon="folder"
                label={p.nome}
                onPress={() => {
                  close();
                  actions.onMove!(c.id, p.nome);
                }}
              />
            ))}
          <View style={styles.newProjectRow}>
            <Feather name="folder-plus" size={13} color={colors.muted} />
            <TextInput
              style={styles.newProjectInput}
              value={newProject}
              onChangeText={setNewProject}
              placeholder="Novo projeto"
              placeholderTextColor={colors.faint}
              maxLength={60}
              onSubmitEditing={() => {
                const nameNew = newProject.trim();
                if (!nameNew) return;
                close();
                setNewProject('');
                actions.onMove!(c.id, nameNew);
              }}
              accessibilityLabel="Nome do novo projeto"
            />
          </View>
          {c.projeto ? (
            <MenuItem
              icon="x"
              label={`Tirar de "${c.projeto}"`}
              onPress={() => {
                close();
                actions.onMove!(c.id, '');
              }}
            />
          ) : null}
          <MenuItem icon="arrow-left" label="Voltar" onPress={() => setMenu('main')} />
        </FadeIn>
      ) : null}
    </View>
  );
}

// Um projeto na barra lateral: abre e fecha; ao passar o mouse aparecem "+" (conversa nova nele) e "⋯".
function ProjectGroup({
  project,
  items,
  currentId,
  active,
  inactive,
  onOpen,
  actions,
  projects,
  onNewIn,
  onEdit,
  onDeleteProject,
}: {
  project: Project;
  items: Conversation[];
  currentId?: string;
  active: boolean; // conversa nova sendo criada neste projeto
  inactive: boolean; // outra tela (Memórias, Lembretes) aberta
  onOpen: (id: string) => void;
  actions: ConversationActions;
  projects: Project[];
  onNewIn?: () => void;
  onEdit?: () => void;
  onDeleteProject?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  // aberto se você abriu, ou (até você mexer) se a conversa atual ou uma conversa nova é deste projeto
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (active || items.some((c) => c.id === currentId));
  const setOpen = (f: (o: boolean) => boolean) => setUserOpen(f(open));
  const [hover, setHover] = useState(false);
  const [menu, setMenu] = useState(false);
  return (
    <View>
      <View onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        <AnimatedButton
          variant="ghost"
          active={active && !inactive}
          onPress={() => setOpen((o) => !o)}
          onLongPress={() => setMenu(true)}
          style={[styles.item, styles.projectItem]}
          accessibilityLabel={`Projeto ${project.nome}`}
        >
          {() => (
            <>
              <Feather name={open ? 'chevron-down' : 'chevron-right'} size={13} color={colors.faint} />
              <Feather name="folder" size={14} color={colors.muted} />
              <Text style={[styles.itemText, styles.projectText]} numberOfLines={1}>
                {project.nome}
              </Text>
              <Text style={styles.projectCount}>{items.length || ''}</Text>
            </>
          )}
        </AnimatedButton>
        <View style={[styles.projectTools, { opacity: hover || menu || Platform.OS !== 'web' ? 1 : 0 }]}>
          {onNewIn ? (
            <AnimatedButton variant="ghost" onPress={onNewIn} style={styles.dots} accessibilityLabel={`Nova conversa em ${project.nome}`}>
              {(h) => <Feather name="plus" size={14} color={h ? colors.ink : colors.muted} />}
            </AnimatedButton>
          ) : null}
          <AnimatedButton
            variant="ghost"
            onPress={() => setMenu((m) => !m)}
            style={styles.dots}
            accessibilityLabel={`Opções do projeto ${project.nome}`}
          >
            {(h) => <Feather name="more-horizontal" size={15} color={h || menu ? colors.ink : colors.muted} />}
          </AnimatedButton>
        </View>
      </View>
      {menu ? (
        <FadeIn style={styles.menu}>
          {onEdit ? (
            <MenuItem
              icon="sliders"
              label="Nome e instruções"
              onPress={() => {
                setMenu(false);
                onEdit();
              }}
            />
          ) : null}
          {onDeleteProject ? (
            <MenuItem
              icon="trash-2"
              label="Apagar projeto"
              danger
              onPress={() => {
                setMenu(false);
                confirmAction(
                  'Apagar projeto',
                  `Apagar o projeto "${project.nome}"? As conversas dele continuam no histórico, só saem do projeto.`,
                  'Apagar',
                  onDeleteProject,
                );
              }}
            />
          ) : null}
        </FadeIn>
      ) : null}
      {open ? (
        <View style={styles.projectList}>
          {project.instrucoes ? (
            <Text style={styles.projectHint} numberOfLines={2}>
              {project.instrucoes}
            </Text>
          ) : null}
          {items.length === 0 ? <Text style={styles.projectHint}>Nenhuma conversa ainda. Use o + para começar uma.</Text> : null}
          {items.map((c) => (
            <ConversationItem
              key={c.id}
              conversation={c}
              active={c.id === currentId && !inactive}
              onOpen={() => onOpen(c.id)}
              actions={actions}
              projects={projects}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function Sidebar({
  conversations,
  currentId,
  name,
  sync,
  query,
  onQuery,
  onNew,
  onOpen,
  onRename,
  onDelete,
  onPin,
  onMove,
  onExport,
  projects = [],
  newProject,
  onNewInProject,
  onNewProject,
  onEditProject,
  onDeleteProject,
  routines = [],
  onNewRoutine,
  onOpenRoutine,
  activeRoutine,
  searchRef,
  onMemories,
  memoriesActive,
  onReminders,
  remindersActive,
  reminderCount = 0,
  onTasks,
  tasksActive,
  taskCount = 0,
  onStudy,
  studyActive,
  onSettings,
  onCollapse,
}: {
  conversations: Conversation[];
  currentId?: string;
  name: string;
  sync?: SyncView;
  query: string;
  onQuery: (q: string) => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  onDelete?: (id: string) => void;
  onPin?: (id: string, pinned: boolean) => void;
  onMove?: (id: string, project: string) => void;
  onExport?: (id: string) => void;
  projects?: Project[];
  newProject?: string; // conversa nova sendo começada neste projeto
  onNewInProject?: (name: string) => void;
  onNewProject?: () => void;
  onEditProject?: (p: Project) => void;
  onDeleteProject?: (name: string) => void;
  routines?: RoutineView[]; // tarefas em horários marcados
  onNewRoutine?: () => void;
  onOpenRoutine?: (id: string) => void;
  activeRoutine?: string; // rotina aberta na tela
  searchRef?: RefObject<ComponentRef<typeof TextInput> | null>; // Ctrl+K foca a busca
  onMemories?: () => void;
  memoriesActive?: boolean;
  onReminders?: () => void;
  remindersActive?: boolean;
  reminderCount?: number;
  onTasks?: () => void;
  tasksActive?: boolean;
  taskCount?: number; // tarefas sem resposta (hoje e ontem)
  onStudy?: () => void; // treino de alemão e inglês
  studyActive?: boolean;
  onSettings: () => void;
  onCollapse: () => void;
}) {
  const { colors, scheme, setMode } = useTheme();
  const styles = useStyles(makeStyles);
  const [today] = useState(() => new Date());
  const actions: ConversationActions = { onRename, onDelete, onPin, onMove, onExport };
  const otherScreen = !!(memoriesActive || remindersActive || tasksActive || studyActive || activeRoutine);
  // fixadas no topo; as de projetos dentro deles; o resto por dia (na busca, tudo junto)
  const pinned = query ? [] : conversations.filter((c) => c.fixada);
  const byProject = new Map<string, Conversation[]>();
  if (!query) for (const c of conversations) if (c.projeto) byProject.set(c.projeto, [...(byProject.get(c.projeto) ?? []), c]);
  const allProjects: Project[] = [...projects];
  for (const nameP of byProject.keys()) {
    if (!allProjects.some((p) => p.nome === nameP)) allProjects.push({ nome: nameP, instrucoes: '', conversas: 0 });
  }
  const groups: { label: string; items: Conversation[] }[] = [];
  for (const c of conversations) {
    if (!query && (c.fixada || c.projeto)) continue;
    const label = query ? 'Resultados' : groupLabel(c.atualizada_em, today);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(c);
    else groups.push({ label, items: [c] });
  }
  const item = (c: Conversation, i: number) => (
    <FadeIn key={c.id} delay={Math.min(i, 8) * 25}>
      <ConversationItem
        conversation={c}
        active={c.id === currentId && !otherScreen}
        onOpen={() => onOpen(c.id)}
        actions={actions}
        projects={allProjects}
      />
    </FadeIn>
  );

  return (
    <View style={styles.sidebar}>
      <View style={styles.top}>
        <View style={styles.brand}>
          <Mark size={26} />
          <Text style={styles.brandText}>A.RION</Text>
        </View>
        <AnimatedButton variant="ghost" onPress={onCollapse} style={styles.iconButton} accessibilityLabel="Fechar barra lateral">
          {(hovered) => <Feather name="sidebar" size={17} color={hovered ? colors.ink : colors.muted} />}
        </AnimatedButton>
      </View>

      <AnimatedButton variant="ghost" onPress={onNew} style={styles.newChat} accessibilityLabel="Nova conversa">
        {(hovered) => (
          <>
            <View style={[styles.plus, hovered && styles.plusHover]}>
              <Feather name="plus" size={15} color={colors.onAccent} />
            </View>
            <Text style={styles.newChatText}>Nova conversa</Text>
          </>
        )}
      </AnimatedButton>

      <View style={styles.search}>
        <Feather name="search" size={14} color={colors.faint} />
        <TextInput
          ref={searchRef}
          style={styles.searchInput}
          value={query}
          onChangeText={onQuery}
          placeholder="Buscar conversas"
          placeholderTextColor={colors.faint}
          accessibilityLabel="Buscar conversas"
        />
        {query ? (
          <AnimatedButton variant="ghost" onPress={() => onQuery('')} style={styles.clear} accessibilityLabel="Limpar busca">
            {(h) => <Feather name="x" size={13} color={h ? colors.ink : colors.muted} />}
          </AnimatedButton>
        ) : null}
      </View>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {conversations.length === 0 ? (
          <Text style={styles.empty}>{query ? 'Nenhuma conversa encontrada.' : 'Suas conversas aparecem aqui.'}</Text>
        ) : null}
        {pinned.length > 0 ? (
          <View style={styles.group}>
            <Text style={styles.groupLabel}>Fixadas</Text>
            {pinned.map(item)}
          </View>
        ) : null}
        {!query && (allProjects.length > 0 || onNewProject) ? (
          <View style={styles.group}>
            <View style={styles.groupHead}>
              <Text style={[styles.groupLabel, styles.groupLabelFlex]}>Projetos</Text>
              {onNewProject ? (
                <AnimatedButton variant="ghost" onPress={onNewProject} style={styles.groupAdd} accessibilityLabel="Novo projeto">
                  {(h) => <Feather name="plus" size={13} color={h ? colors.ink : colors.faint} />}
                </AnimatedButton>
              ) : null}
            </View>
            {allProjects.length === 0 ? (
              <Text style={styles.projectHint}>Agrupe conversas com instruções próprias. Toque no + para criar.</Text>
            ) : null}
            {allProjects.map((p) => (
              <ProjectGroup
                key={p.nome}
                project={p}
                items={byProject.get(p.nome) ?? []}
                currentId={currentId}
                active={newProject === p.nome && !currentId}
                inactive={otherScreen}
                onOpen={onOpen}
                actions={actions}
                projects={allProjects}
                onNewIn={onNewInProject ? () => onNewInProject(p.nome) : undefined}
                onEdit={onEditProject ? () => onEditProject(p) : undefined}
                onDeleteProject={onDeleteProject ? () => onDeleteProject(p.nome) : undefined}
              />
            ))}
          </View>
        ) : null}
        {!query && (routines.length > 0 || onNewRoutine) ? (
          <View style={styles.group}>
            <View style={styles.groupHead}>
              <Text style={[styles.groupLabel, styles.groupLabelFlex]}>Rotinas</Text>
              {onNewRoutine ? (
                <AnimatedButton variant="ghost" onPress={onNewRoutine} style={styles.groupAdd} accessibilityLabel="Nova rotina">
                  {(h) => <Feather name="plus" size={13} color={h ? colors.ink : colors.faint} />}
                </AnimatedButton>
              ) : null}
            </View>
            {routines.length === 0 ? (
              <Text style={styles.projectHint}>Tarefas que o A.RION faz sozinho em horários marcados. Toque no + para criar.</Text>
            ) : null}
            {routines.map((r) => {
              const failed = r.ultima?.status === 'erro';
              const dot = !r.ativa ? colors.faint : failed ? colors.danger : r.ultima ? '#3fb68b' : colors.muted;
              return (
                <AnimatedButton
                  key={r.id}
                  variant="ghost"
                  active={activeRoutine === r.id}
                  onPress={() => onOpenRoutine?.(r.id)}
                  style={[styles.item, styles.routineItem]}
                  accessibilityLabel={`Rotina ${r.nome}, ${r.agenda_texto}${r.ativa ? '' : ', desligada'}`}
                >
                  {() => (
                    <>
                      <Feather name="repeat" size={14} color={r.ativa ? colors.muted : colors.faint} />
                      <View style={styles.routineTexts}>
                        <Text
                          style={[styles.itemText, !r.ativa && styles.routineOff, activeRoutine === r.id && styles.itemTextActive]}
                          numberOfLines={1}
                        >
                          {r.nome}
                        </Text>
                        <Text style={styles.routineWhen} numberOfLines={1}>
                          {r.ativa ? r.agenda_texto : 'desligada'}
                        </Text>
                      </View>
                      <View style={[styles.routineDot, { backgroundColor: dot }]} />
                    </>
                  )}
                </AnimatedButton>
              );
            })}
          </View>
        ) : null}
        {groups.map((g) => (
          <View key={g.label} style={styles.group}>
            <Text style={styles.groupLabel}>{g.label}</Text>
            {g.items.map(item)}
          </View>
        ))}
      </ScrollView>

      {onMemories ? (
        <AnimatedButton variant="ghost" active={memoriesActive} onPress={onMemories} style={styles.navRow} accessibilityLabel="Memórias">
          {(hovered) => (
            <>
              <Feather name="bookmark" size={15} color={hovered || memoriesActive ? colors.ink : colors.muted} />
              <Text style={[styles.navText, memoriesActive && styles.itemTextActive]}>Memórias</Text>
            </>
          )}
        </AnimatedButton>
      ) : null}

      {onTasks ? (
        <AnimatedButton variant="ghost" active={tasksActive} onPress={onTasks} style={styles.navRow} accessibilityLabel="Tarefas">
          {(hovered) => (
            <>
              <Feather name="check-square" size={15} color={hovered || tasksActive ? colors.ink : colors.muted} />
              <Text style={[styles.navText, tasksActive && styles.itemTextActive]}>Tarefas</Text>
              {taskCount > 0 ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{taskCount > 99 ? '99+' : taskCount}</Text>
                </View>
              ) : null}
            </>
          )}
        </AnimatedButton>
      ) : null}
      {onStudy ? (
        <AnimatedButton variant="ghost" active={studyActive} onPress={onStudy} style={styles.navRow} accessibilityLabel="Estudo de idiomas">
          {(hovered) => (
            <>
              <Feather name="book-open" size={15} color={hovered || studyActive ? colors.ink : colors.muted} />
              <Text style={[styles.navText, studyActive && styles.itemTextActive]}>Estudo</Text>
            </>
          )}
        </AnimatedButton>
      ) : null}
      {onReminders ? (
        <AnimatedButton variant="ghost" active={remindersActive} onPress={onReminders} style={styles.navRow} accessibilityLabel="Lembretes">
          {(hovered) => (
            <>
              <Feather name="bell" size={15} color={hovered || remindersActive ? colors.ink : colors.muted} />
              <Text style={[styles.navText, remindersActive && styles.itemTextActive]}>Lembretes</Text>
              {reminderCount > 0 ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{reminderCount > 99 ? '99+' : reminderCount}</Text>
                </View>
              ) : null}
            </>
          )}
        </AnimatedButton>
      ) : null}

      {sync ? (
        <AnimatedButton
          variant="ghost"
          onPress={sync.run}
          disabled={sync.syncing}
          style={styles.syncRow}
          accessibilityLabel="Sincronizar com o PC"
        >
          {(hovered) => (
            <>
              <SpinIcon spinning={sync.syncing} color={hovered || sync.syncing ? colors.ink : colors.muted} />
              <View style={styles.syncTexts}>
                <Text style={styles.syncTitle}>{sync.syncing ? 'Sincronizando com o PC…' : 'Sincronizar com o PC'}</Text>
                <Text style={[styles.syncDetail, sync.status?.lastSyncError && !sync.syncing ? styles.syncError : null]} numberOfLines={1}>
                  {describeSync(sync.status)}
                </Text>
              </View>
            </>
          )}
        </AnimatedButton>
      ) : null}

      <View style={styles.footer}>
        <View style={styles.footerFlex}>
          <AnimatedButton variant="ghost" onPress={onSettings} style={styles.settings} accessibilityLabel="Configurações">
            {(hovered) => (
              <>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{(name.trim()[0] ?? 'A').toUpperCase()}</Text>
                </View>
                <Text style={styles.settingsText} numberOfLines={1}>
                  {name.trim() || 'Configurações'}
                </Text>
                <Feather name="settings" size={15} color={hovered ? colors.ink : colors.muted} />
              </>
            )}
          </AnimatedButton>
        </View>
        <AnimatedButton
          variant="ghost"
          onPress={() => setMode(scheme === 'dark' ? 'light' : 'dark')}
          style={styles.iconButton}
          accessibilityLabel={scheme === 'dark' ? 'Usar tema claro' : 'Usar tema escuro'}
        >
          {(hovered) => <Feather name={scheme === 'dark' ? 'sun' : 'moon'} size={16} color={hovered ? colors.ink : colors.muted} />}
        </AnimatedButton>
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    sidebar: {
      width: layout.sidebar,
      height: '100%',
      backgroundColor: c.sidebar,
      borderRightWidth: 1,
      borderRightColor: c.line,
      paddingHorizontal: 10,
      paddingTop: 12,
      paddingBottom: 10,
      gap: 6,
    },
    top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6, marginBottom: 6 },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    brandText: { fontFamily: fonts.sans, color: c.ink, fontSize: 17, fontWeight: '800', letterSpacing: 0.8 },
    iconButton: { width: 32, height: 32, borderRadius: 8 },
    newChat: { justifyContent: 'flex-start', gap: 10, paddingHorizontal: 8, height: 40, borderRadius: 10 },
    plus: {
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: c.accent,
      backgroundImage: c.gradient,
      alignItems: 'center',
      justifyContent: 'center',
    },
    plusHover: { boxShadow: c.accentGlow },
    newChatText: { fontFamily: fonts.sans, color: c.accentText, fontSize: 14, fontWeight: '600' },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingLeft: 12,
      paddingRight: 4,
      height: 38,
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      marginTop: 2,
    },
    searchInput: {
      flex: 1,
      fontFamily: fonts.sans,
      color: c.ink,
      fontSize: 13.5,
      paddingVertical: 6,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    clear: { width: 26, height: 26, borderRadius: 13 },
    list: { flex: 1 },
    listContent: { gap: 14, paddingTop: 8, paddingBottom: 12 },
    empty: { fontFamily: fonts.sans, color: c.faint, fontSize: 13, paddingHorizontal: 8 },
    group: { gap: 1 },
    groupLabel: { fontFamily: fonts.sans, color: c.faint, fontSize: 11, fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase', paddingHorizontal: 8, marginBottom: 4 },
    item: { justifyContent: 'flex-start', paddingHorizontal: 10, height: 36, borderRadius: 10, gap: 6 },
    itemWithMenu: { paddingRight: 32 },
    dotsWrap: { position: 'absolute', right: 4, top: 4 },
    itemEditing: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.lineStrong },
    itemText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, flexShrink: 1, flexGrow: 1 },
    itemTextActive: { fontWeight: '600', color: c.accentText },
    renameInput: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 14, outlineStyle: 'solid', outlineWidth: 0 },
    dots: { width: 26, height: 26, borderRadius: 7 },
    menu: {
      gap: 1,
      marginHorizontal: 6,
      marginTop: 2,
      marginBottom: 4,
      padding: 4,
      borderRadius: 10,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      boxShadow: c.cardShadow,
    },
    menuItem: { justifyContent: 'flex-start', gap: 8, height: 30, borderRadius: 7, paddingHorizontal: 8 },
    menuText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13 },
    menuTitle: { fontFamily: fonts.sans, color: c.faint, fontSize: 11.5, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 4 },
    newProjectRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, height: 32 },
    newProjectInput: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 13, outlineStyle: 'solid', outlineWidth: 0 },
    groupHead: { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
    groupLabelFlex: { flex: 1, marginBottom: 0 },
    groupAdd: { width: 24, height: 24, borderRadius: 6, marginRight: 4 },
    projectItem: { gap: 7, paddingRight: 60 },
    projectText: { fontWeight: '500' },
    projectCount: { fontFamily: fonts.sans, color: c.faint, fontSize: 11.5 },
    projectTools: { position: 'absolute', right: 4, top: 4, flexDirection: 'row', gap: 2 },
    projectList: { paddingLeft: 14, gap: 1, marginBottom: 4 },
    routineItem: { height: 44 },
    routineTexts: { flex: 1, minWidth: 0 },
    routineWhen: { fontFamily: fonts.sans, color: c.faint, fontSize: 11.5 },
    routineOff: { color: c.muted },
    routineDot: { width: 7, height: 7, borderRadius: 4 },
    projectHint: { fontFamily: fonts.sans, color: c.faint, fontSize: 12, lineHeight: 17, paddingHorizontal: 8, paddingVertical: 3 },
    navRow: { justifyContent: 'flex-start', gap: 10, paddingHorizontal: 10, height: 38, borderRadius: 10 },
    navText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, flex: 1 },
    badge: {
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      paddingHorizontal: 6,
      backgroundColor: c.accent,
      backgroundImage: c.gradient,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 11, fontWeight: '700' },
    syncRow: { justifyContent: 'flex-start', gap: 10, paddingHorizontal: 10, height: 48, borderRadius: 10 },
    syncTexts: { flex: 1 },
    syncTitle: { fontFamily: fonts.sans, color: c.ink, fontSize: 13, fontWeight: '600' },
    syncDetail: { fontFamily: fonts.sans, color: c.faint, fontSize: 11 },
    syncError: { color: c.danger },
    footer: { flexDirection: 'row', alignItems: 'center', gap: 4, borderTopWidth: 1, borderTopColor: c.line, paddingTop: 8 },
    footerFlex: { flex: 1 },
    settings: { justifyContent: 'flex-start', gap: 10, paddingHorizontal: 8, height: 44, borderRadius: 10 },
    avatar: { width: 30, height: 30, borderRadius: 15, backgroundColor: c.avatar, backgroundImage: c.gradient, alignItems: 'center', justifyContent: 'center' },
    avatarText: { fontFamily: fonts.sans, color: c.avatarText, fontSize: 13, fontWeight: '700' },
    settingsText: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, flex: 1 },
  });
