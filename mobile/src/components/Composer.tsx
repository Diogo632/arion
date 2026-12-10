// Caixa de mensagem no estilo do Claude: cartão arredondado com os anexos em cima (imagens com prévia),
// o texto no meio e embaixo o botão de anexar (+), o microfone (quando há voz) e o de enviar, que vira "Parar"
// enquanto o A.RION responde. Entre eles aparecem os avisos do microfone ("Ouvindo…", "Transcrevendo…").
import Feather from '@expo/vector-icons/Feather';
import { useState, type ComponentRef, type RefObject } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputKeyPressEvent } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { AttachmentChip } from './AttachmentChip';
import { FadeIn } from './FadeIn';
import { MicButton, type MicState } from './MicButton';

/** Botão 🧠: desligado, "Pensar mais" (Gemini com raciocínio alto) ou "Claude" (Claude Code do PC). */
export type ThinkMode = false | 'gemini' | 'claude';

export type MicControl = { state: MicState; onPress: () => void; hint?: { text: string; error?: boolean } | null };

export type Pending = {
  localId: string;
  name: string;
  mime: string;
  status: 'uploading' | 'ready' | 'error';
  id?: string;
  detail?: string;
  previewUri?: string; // imagens: endereço local para a miniatura
};

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  onAttach,
  onRemove,
  pending,
  canSend,
  busy,
  placeholder,
  autoFocus,
  mic,
  onConversation,
  onArrowUpEmpty,
  inputRef,
  think,
  onThink,
  claudeAvailable,
  thinkSticky,
}: {
  thinkSticky?: boolean; // o modo do 🧠 fica ligado até você desligar
  think?: ThinkMode; // modo do botão 🧠 para a próxima mensagem
  onThink?: (mode: ThinkMode, sticky: boolean) => void;
  claudeAvailable?: boolean; // o PC tem o Claude Code: o 🧠 abre um menu com a opção Claude
  onArrowUpEmpty?: () => void; // seta para cima com a caixa vazia: editar a sua última mensagem
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>; // para os atalhos de teclado focarem a caixa
  mic?: MicControl; // microfone (só quando o servidor do PC tem voz)
  onConversation?: () => void; // entra no modo conversa (ouvir e falar sem parar)
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onStop?: () => void;
  onAttach: () => void;
  onRemove: (localId: string) => void;
  pending: Pending[];
  canSend: boolean;
  busy?: boolean;
  placeholder: string;
  autoFocus?: boolean;
}) {
  const [thinkMenu, setThinkMenu] = useState(false); // menu do 🧠 (Pensar mais / Claude)
  const [keepOn, setKeepOn] = useState(false); // no menu: "Manter ligado até eu desligar"
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [focused, setFocused] = useState(false);

  function onKeyPress(e: TextInputKeyPressEvent) {
    // no PC: Enter envia, Shift+Enter quebra a linha
    const shift = (e.nativeEvent as unknown as { shiftKey?: boolean }).shiftKey;
    if (Platform.OS === 'web' && e.nativeEvent.key === 'Enter' && !shift) {
      e.preventDefault();
      if (!busy) onSend();
    }
    if (Platform.OS === 'web' && e.nativeEvent.key === 'ArrowUp' && !value && onArrowUpEmpty) {
      e.preventDefault();
      onArrowUpEmpty();
    }
  }

  const stopping = busy && !!onStop;

  return (
    <View style={[styles.card, focused && styles.cardFocused]}>
      {thinkMenu && onThink ? (
        <View style={styles.thinkMenu} accessibilityRole="menu">
          <Text style={styles.thinkMenuTitle}>Pensar mais com…</Text>
          {(
            [
              ['gemini', '🧠', 'Pensar mais', 'Gemini com raciocínio alto, usa as ferramentas'],
              ['claude', '✳️', 'Claude', 'Claude do PC: outro modelo junta memórias e dados, o Claude só responde'],
            ] as const
          )
            .filter(([mode]) => mode !== 'claude' || claudeAvailable)
            .map(([mode, emoji, label, detail]) => (
            <Pressable
              key={mode}
              accessibilityRole="menuitem"
              onPress={() => {
                setThinkMenu(false);
                onThink(mode, keepOn);
              }}
              style={({ pressed }) => [styles.thinkItem, pressed && styles.thinkItemHover]}
            >
              <Text style={styles.thinkItemEmoji}>{emoji}</Text>
              <View style={styles.thinkItemText}>
                <Text style={styles.thinkItemLabel}>{label}</Text>
                <Text style={styles.thinkItemDetail}>{detail}</Text>
              </View>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: keepOn }}
            onPress={() => setKeepOn((v) => !v)}
            style={({ pressed }) => [styles.keepRow, pressed && styles.thinkItemHover]}
          >
            <View style={[styles.keepBox, keepOn && styles.keepBoxOn]}>
              {keepOn ? <Feather name="check" size={13} color={colors.onAccent} /> : null}
            </View>
            <Text style={styles.keepText}>Manter ligado até eu desligar</Text>
          </Pressable>
        </View>
      ) : null}
      {pending.length > 0 ? (
        <View style={styles.pending}>
          {pending.map((p) => (
            <AttachmentChip
              key={p.localId}
              name={p.name}
              mime={p.mime}
              status={p.status}
              previewUri={p.previewUri}
              detail={p.status === 'uploading' ? 'enviando…' : p.detail}
              onRemove={() => onRemove(p.localId)}
            />
          ))}
        </View>
      ) : null}
      <TextInput
        ref={inputRef}
        style={styles.input}
        value={value}
        onChangeText={onChange}
        onKeyPress={onKeyPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        multiline
        maxLength={8000}
        autoFocus={autoFocus}
      />
      <View style={styles.toolbar}>
        <AnimatedButton variant="outline" onPress={onAttach} style={styles.attach} accessibilityLabel="Anexar arquivo">
          {(hovered) => <Feather name="plus" size={18} color={hovered ? colors.ink : colors.muted} />}
        </AnimatedButton>
        <View style={styles.hintWrap}>
          {mic?.hint ? (
            <FadeIn key={mic.hint.text} from="left">
              <Text style={[styles.hint, mic.hint.error && { color: colors.danger }]} numberOfLines={2}>
                {mic.hint.text}
              </Text>
            </FadeIn>
          ) : null}
        </View>
        <View style={styles.right}>
          {onThink ? (
            <View style={styles.thinkWrap}>
              <AnimatedButton
                variant="outline"
                active={!!think || thinkMenu}
                onPress={() => {
                  if (think) {
                    onThink(false, false); // desliga (também o modo fixo)
                  } else {
                    setKeepOn(false);
                    setThinkMenu((open) => !open);
                  }
                }}
                style={[styles.think, think && styles.thinkOn]}
                accessibilityLabel={
                  think
                    ? `${think === 'claude' ? 'Claude' : 'Pensar mais'}: ligado${thinkSticky ? ' até você desligar' : ' nesta mensagem'} (toque para desligar)`
                    : 'Pensar mais'
                }
              >
                {() => (
                  <>
                    <Text style={styles.thinkEmoji}>{think === 'claude' ? '✳️' : '🧠'}</Text>
                    {think ? (
                      <Text style={styles.thinkText}>
                        {think === 'claude' ? 'Claude' : 'Pensar mais'}
                        {thinkSticky ? ' 📌' : ''}
                      </Text>
                    ) : null}
                  </>
                )}
              </AnimatedButton>
            </View>
          ) : null}
          {onConversation ? (
            <AnimatedButton
              variant="outline"
              onPress={onConversation}
              disabled={busy || (!!mic && mic.state !== 'idle')}
              style={styles.attach}
              accessibilityLabel="Modo conversa: falar e ouvir sem parar"
            >
              {(hovered) => <Feather name="headphones" size={17} color={hovered ? colors.ink : colors.muted} />}
            </AnimatedButton>
          ) : null}
          {mic ? <MicButton state={mic.state} onPress={mic.onPress} disabled={busy && mic.state === 'idle'} /> : null}
          <AnimatedButton
            variant="accent"
            onPress={stopping ? onStop : onSend}
            disabled={stopping ? false : !canSend}
            style={styles.send}
            accessibilityLabel={stopping ? 'Parar resposta' : 'Enviar'}
          >
            {() =>
              stopping ? (
                <View style={[styles.stopSquare, { backgroundColor: colors.onAccent }]} />
              ) : (
                <Feather name="arrow-up" size={18} color={colors.onAccent} />
              )
            }
          </AnimatedButton>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      borderRadius: 24,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 10,
      gap: 8,
      boxShadow: c.cardShadow,
    },
    cardFocused: { borderColor: c.accentLine, boxShadow: `${c.cardShadow}, 0px 0px 0px 3px ${c.accentSoft}` },
    pending: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    input: {
      fontFamily: fonts.sans,
      color: c.ink,
      fontSize: 15.5,
      lineHeight: 24,
      minHeight: 48,
      maxHeight: 220,
      paddingHorizontal: 4,
      paddingTop: 2,
      paddingBottom: 2,
      textAlignVertical: 'top',
      outlineStyle: 'solid', // com 'auto' o Chrome desenha um anel colorido mesmo com largura 0
      outlineWidth: 0,
    },
    toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
    hintWrap: { flex: 1, minWidth: 0 },
    hint: { fontFamily: fonts.sans, color: c.muted, fontSize: 13, fontStyle: 'italic' },
    right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    attach: { width: 36, height: 36, borderRadius: 18 },
    send: { width: 36, height: 36, borderRadius: 18 },
    think: { height: 36, minWidth: 36, borderRadius: 18, paddingHorizontal: 8, gap: 4 },
    thinkOn: { paddingHorizontal: 12 },
    thinkEmoji: { fontSize: 16 },
    thinkText: { fontFamily: fonts.sans, color: c.accentText, fontSize: 13, fontWeight: '600' },
    thinkWrap: { position: 'relative' },
    thinkMenu: {
      // preso à caixa de mensagem (não ao botão), para caber em tela estreita
      position: 'absolute',
      bottom: '100%',
      marginBottom: 8,
      left: 0,
      width: '100%',
      maxWidth: 340,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.line,
      borderRadius: 16,
      padding: 6,
      gap: 2,
      zIndex: 50,
      boxShadow: c.cardShadow,
    },
    thinkMenuTitle: { fontFamily: fonts.sans, color: c.muted, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4 },
    thinkItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
    thinkItemHover: { backgroundColor: c.hover },
    thinkItemEmoji: { fontSize: 18, lineHeight: 22 },
    thinkItemText: { flex: 1, minWidth: 0 },
    thinkItemLabel: { fontFamily: fonts.sans, color: c.ink, fontSize: 14, fontWeight: '600' },
    thinkItemDetail: { fontFamily: fonts.sans, color: c.muted, fontSize: 12, lineHeight: 16 },
    keepRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 9,
      marginTop: 2,
      borderTopWidth: 1,
      borderTopColor: c.line,
      borderRadius: 12,
    },
    keepBox: {
      width: 18,
      height: 18,
      borderRadius: 5,
      borderWidth: 1.5,
      borderColor: c.lineStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    keepBoxOn: { backgroundColor: c.accent, borderColor: c.accent },
    keepText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13 },
    stopSquare: { width: 11, height: 11, borderRadius: 2 },
  });
