// Uma fala da conversa no estilo do Claude: a sua num balão à direita; a do A.RION sem balão, "digitada"
// na tela, com fontes, opções e uma barra de ações (copiar, gostei, não gostei, refazer).
import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { UsedMemory } from '../api';
import { modelLabel, secondsLabel } from '../modelNames';
import { openLink, RichText } from '../RichText';
import type { ChatMessage } from '../storage';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { useTypewriter } from '../useTypewriter';
import { AnimatedButton } from './AnimatedButton';
import { AttachmentChip } from './AttachmentChip';
import { ImageTile, useImageUrl } from './ImagePreview';
import { FadeIn } from './FadeIn';
import { OptionChips } from './OptionChips';
import { UsedMemories } from './UsedMemories';

type Props = {
  message: ChatMessage;
  busy: boolean;
  isLast: boolean;
  onRate: (m: ChatMessage, rating: 1 | -1) => void;
  onAskComment: (m: ChatMessage, rating: 1 | -1) => void;
  onChoose: (m: ChatMessage, choices: string[]) => void;
  onRetry: (m: ChatMessage) => void;
  onRevealed: (m: ChatMessage) => void;
  loadPreview?: (attachmentId: string) => Promise<string>;
  loadScreenshot?: (name: string) => Promise<string>; // fotos de tela do navegador do A.RION
  onSpeak?: (m: ChatMessage) => void; // ler em voz alta (ou parar, se já estiver lendo esta)
  speaking?: boolean;
  onOpenMemory?: (m: UsedMemory) => void; // abrir uma conversa antiga ou a tela de Memórias
  onCopied?: (m: ChatMessage) => void; // copiou a resposta (sinal para o aprendizado)
  onIrrelevant?: (m: ChatMessage, mem: UsedMemory) => void; // "não tem a ver" numa memória consultada
  // editar uma mensagem sua (com o servidor do PC)
  editing?: boolean;
  onStartEdit?: (m: ChatMessage) => void;
  onCancelEdit?: () => void;
  onSubmitEdit?: (m: ChatMessage, text: string) => void;
};

// Sua mensagem em edição: caixa com o texto, Enter envia, Esc cancela.
function EditBox({ message, onCancel, onSubmit }: { message: ChatMessage; onCancel: () => void; onSubmit: (text: string) => void }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [draft, setDraft] = useState(message.text);
  const changed = draft.trim() && draft.trim() !== message.text;
  return (
    <FadeIn from="scale" style={styles.editBox}>
      <TextInput
        style={styles.editInput}
        value={draft}
        onChangeText={setDraft}
        multiline
        autoFocus
        maxLength={8000}
        accessibilityLabel="Editar mensagem"
        onKeyPress={(e) => {
          if (Platform.OS !== 'web') return;
          const shift = (e.nativeEvent as unknown as { shiftKey?: boolean }).shiftKey;
          if (e.nativeEvent.key === 'Escape') onCancel();
          if (e.nativeEvent.key === 'Enter' && !shift) {
            e.preventDefault();
            if (changed) onSubmit(draft);
          }
        }}
      />
      <Text style={styles.editHint}>As respostas depois desta mensagem serão refeitas.</Text>
      <View style={styles.editActions}>
        <AnimatedButton variant="ghost" onPress={onCancel} style={styles.editButton} accessibilityLabel="Cancelar edição">
          {() => <Text style={styles.editCancel}>Cancelar</Text>}
        </AnimatedButton>
        <AnimatedButton variant="accent" onPress={() => onSubmit(draft)} disabled={!changed} style={styles.editButton} accessibilityLabel="Enviar mensagem editada">
          {() => <Text style={[styles.editCancel, { color: colors.onAccent }]}>Enviar</Text>}
        </AnimatedButton>
      </View>
    </FadeIn>
  );
}

function UserMessage(props: Props) {
  const styles = useStyles(makeStyles);
  const m = props.message;
  const [hover, setHover] = useState(false);
  const [copied, setCopied] = useState(false);
  if (props.editing && props.onCancelEdit && props.onSubmitEdit) {
    return <EditBox message={m} onCancel={props.onCancelEdit} onSubmit={(t) => props.onSubmitEdit!(m, t)} />;
  }
  const canEdit = !!(props.onStartEdit && m.serverId && !props.busy);
  return (
    <FadeIn enabled={!!m.fresh} from="right" style={styles.userWrap}>
      <View onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} style={styles.userInner}>
        {m.attachments && m.attachments.length > 0 ? (
          <View style={styles.attachments}>
            {m.attachments.map((a, i) => (
              <SentAttachment key={(a.id ?? a.name) + i} att={a} load={props.loadPreview} />
            ))}
          </View>
        ) : null}
        <View style={styles.userBubble}>
          <Text style={styles.userText} selectable>
            {m.text}
          </Text>
        </View>
        <View style={[styles.userActions, { opacity: hover || Platform.OS !== 'web' ? 1 : 0 }]}>
          <ActionButton
            icon={copied ? 'check' : 'copy'}
            label="Copiar mensagem"
            onPress={async () => {
              await Clipboard.setStringAsync(m.text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          />
          {canEdit ? <ActionButton icon="edit-2" label="Editar mensagem" onPress={() => props.onStartEdit!(m)} /> : null}
        </View>
      </View>
    </FadeIn>
  );
}

type Att = NonNullable<ChatMessage['attachments']>[number];

// Imagem enviada: miniatura (do arquivo local ou baixada do servidor); outros arquivos: cartão.
function SentAttachment({ att, load }: { att: Att; load?: (id: string) => Promise<string> }) {
  const isImage = att.mime.startsWith('image/');
  const uri = useImageUrl(isImage ? att.previewUri : undefined, isImage ? att.id : undefined, load);
  if (isImage && uri) return <ImageTile uri={uri} name={att.name} />;
  return <AttachmentChip name={att.name} mime={att.mime} />;
}

// Foto de tela que o navegador do A.RION tirou: miniatura que abre grande ao tocar.
function ScreenTile({ name, load }: { name: string; load: (name: string) => Promise<string> }) {
  const uri = useImageUrl(undefined, name, load);
  return uri ? <ImageTile uri={uri} name="Tela do navegador do A.RION" size={88} /> : null;
}

export function MessageBubble(props: Props) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const m = props.message;
  if (m.role === 'user') return <UserMessage {...props} />;
  if (m.role === 'error') {
    return (
      <FadeIn enabled={!!m.fresh} style={styles.error}>
        <Feather name="alert-circle" size={16} color={colors.danger} />
        <Text style={styles.errorText}>{m.text}</Text>
      </FadeIn>
    );
  }
  return <AssistantMessage {...props} />;
}

function ActionButton({
  icon,
  label,
  active,
  onPress,
  onLongPress,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  active?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <AnimatedButton
      variant="ghost"
      active={active}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.action}
      accessibilityLabel={label}
    >
      {(hovered) => <Feather name={icon} size={15} color={active ? colors.accentText : hovered ? colors.ink : colors.muted} />}
    </AnimatedButton>
  );
}

function AssistantMessage({
  message: m,
  busy,
  isLast,
  onRate,
  onAskComment,
  onChoose,
  onRetry,
  onRevealed,
  onSpeak,
  speaking,
  onOpenMemory,
  onCopied,
  onIrrelevant,
  loadScreenshot,
}: Props) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const typed = useTypewriter(m.text, !!m.fresh, () => onRevealed(m));
  const visible = m.streaming ? `${m.text}▍` : typed.visible; // chegando ao vivo: mostra com um cursor
  const done = typed.done && !m.streaming;
  const [copied, setCopied] = useState(false);

  async function copy() {
    await Clipboard.setStringAsync(m.text);
    onCopied?.(m);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <FadeIn enabled={!!m.fresh} style={styles.assistantWrap}>
      <Pressable onPress={() => (!done ? onRevealed(m) : undefined)} style={styles.assistantText}>
        <RichText text={visible} reading />
      </Pressable>
      {done && m.telas?.length && loadScreenshot ? (
        <FadeIn style={styles.trail}>
          <Text style={styles.trailLabel}>
            {m.telas.length === 1 ? 'Tela do navegador' : `Caminho no navegador · ${m.telas.length} telas`}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.screens}>
            {m.telas.map((name) => (
              <ScreenTile key={name} name={name} load={loadScreenshot} />
            ))}
          </ScrollView>
        </FadeIn>
      ) : null}
      {done && m.sources && m.sources.length > 0 ? (
        <FadeIn style={styles.sources}>
          {m.sources.map((s, i) => (
            <Pressable key={s.url + i} onPress={() => openLink(s.url)} style={styles.source}>
              <Feather name="globe" size={12} color={colors.muted} />
              <Text style={styles.sourceText} numberOfLines={1}>
                {s.title || s.url}
              </Text>
            </Pressable>
          ))}
        </FadeIn>
      ) : null}
      {done && m.memories && m.memories.length > 0 ? (
        <UsedMemories
          items={m.memories}
          onOpen={onOpenMemory}
          onIrrelevant={onIrrelevant ? (mem) => onIrrelevant(m, mem) : undefined}
        />
      ) : null}
      {done && m.options ? (
        <OptionChips options={m.options} answered={m.answered} disabled={busy} onChoose={(c) => onChoose(m, c)} />
      ) : null}
      {done ? (
        <FadeIn style={styles.actions}>
          <ActionButton icon={copied ? 'check' : 'copy'} label="Copiar" onPress={copy} />
          {onSpeak ? (
            <ActionButton
              icon={speaking ? 'square' : 'volume-2'}
              label={speaking ? 'Parar leitura' : 'Ler em voz alta'}
              active={speaking}
              onPress={() => onSpeak(m)}
            />
          ) : null}
          <ActionButton
            icon="thumbs-up"
            label="Gostei (segure para comentar)"
            active={m.rating === 1}
            onPress={() => onRate(m, 1)}
            onLongPress={() => onAskComment(m, 1)}
          />
          <ActionButton icon="thumbs-down" label="Não gostei" active={m.rating === -1} onPress={() => onAskComment(m, -1)} />
          {isLast && !busy ? <ActionButton icon="refresh-cw" label="Refazer resposta" onPress={() => onRetry(m)} /> : null}
          {m.saved && m.saved.length > 0 ? (
            <View style={styles.note}>
              <Feather name="bookmark" size={12} color={colors.muted} />
              <Text style={styles.noteText}>Memória atualizada</Text>
            </View>
          ) : null}
          {m.lesson ? (
            <View style={styles.note}>
              <Feather name="edit-3" size={12} color={colors.muted} />
              <Text style={styles.noteText}>Lição anotada</Text>
            </View>
          ) : null}
          {m.model ? (
            <Text style={styles.modelTag} numberOfLines={1} accessibilityLabel={`Respondido por ${modelLabel(m.model)}`}>
              {[m.pensou ? '🧠 pensou mais' : '', modelLabel(m.model), secondsLabel(m.seconds)].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
        </FadeIn>
      ) : null}
    </FadeIn>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    userWrap: { alignSelf: 'flex-end', maxWidth: '85%', alignItems: 'flex-end' },
    userInner: { alignItems: 'flex-end', gap: 6 },
    userActions: { flexDirection: 'row', gap: 2, marginTop: -2, marginRight: -6, height: 32 },
    editBox: {
      alignSelf: 'stretch',
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.lineStrong,
      borderRadius: 16,
      padding: 12,
      gap: 8,
    },
    editInput: {
      fontFamily: fonts.sans,
      color: c.ink,
      fontSize: 15.5,
      lineHeight: 24,
      minHeight: 96,
      maxHeight: 260,
      textAlignVertical: 'top',
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    editHint: { fontFamily: fonts.sans, color: c.faint, fontSize: 12 },
    editActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    editButton: { height: 34, borderRadius: 9, paddingHorizontal: 14 },
    editCancel: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' },
    userBubble: { backgroundColor: c.userBubble, borderRadius: 20, borderBottomRightRadius: 6, paddingHorizontal: 16, paddingVertical: 10, boxShadow: c.cardShadow },
    userText: { fontFamily: fonts.sans, color: c.ink, fontSize: 15.5, lineHeight: 24 },
    assistantWrap: { alignSelf: 'stretch', gap: 10 },
    assistantText: { cursor: 'auto' },
    error: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      alignSelf: 'flex-start',
      backgroundColor: c.errorBg,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    errorText: { fontFamily: fonts.sans, color: c.danger, fontSize: 14, flexShrink: 1 },
    sources: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    screens: { flexDirection: 'row', gap: 8 },
    trail: { gap: 6 },
    trailLabel: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    source: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
      maxWidth: 260,
      cursor: 'pointer',
    },
    sourceText: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -6 },
    action: { width: 32, height: 32, borderRadius: 8 },
    note: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 8 },
    noteText: { fontFamily: fonts.sans, color: c.muted, fontSize: 12 },
    modelTag: { fontFamily: fonts.sans, color: c.faint, fontSize: 11.5, marginLeft: 'auto', paddingLeft: 10, flexShrink: 1 },
  });
