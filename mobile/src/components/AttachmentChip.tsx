// Cartão de arquivo anexado (como no Claude): ícone num quadrado, nome, detalhe e botão de remover.
import Feather from '@expo/vector-icons/Feather';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';

import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';
import { FadeIn } from './FadeIn';

export function fileIcon(mime: string, name: string): keyof typeof Feather.glyphMap {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'film';
  if (mime.startsWith('audio/')) return 'music';
  if (mime === 'application/pdf' || /\.(docx?|txt|md|csv|xlsx?|pptx?|json)$/i.test(name)) return 'file-text';
  return 'file';
}

function extension(name: string) {
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return (ext || 'arquivo').toUpperCase().slice(0, 5);
}

export function AttachmentChip({
  name,
  mime,
  status,
  detail,
  previewUri,
  onRemove,
}: {
  name: string;
  mime: string;
  status?: 'uploading' | 'ready' | 'error';
  detail?: string;
  previewUri?: string; // imagens: miniatura no lugar do ícone
  onRemove?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <FadeIn from="scale">
      <View style={[styles.card, status === 'error' && styles.error]}>
        <View style={styles.iconBox}>
          {previewUri && status !== 'error' ? (
            <Image source={{ uri: previewUri }} style={styles.thumb} resizeMode="cover" accessibilityLabel={name} />
          ) : status === 'uploading' ? (
            <ActivityIndicator size="small" color={colors.accentText} />
          ) : (
            <Feather
              name={status === 'error' ? 'alert-circle' : fileIcon(mime, name)}
              size={16}
              color={status === 'error' ? colors.danger : colors.accentText}
            />
          )}
        </View>
        <View style={styles.texts}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={[styles.detail, status === 'error' && { color: colors.danger }]} numberOfLines={1}>
            {detail ?? extension(name)}
          </Text>
        </View>
        {onRemove ? (
          <AnimatedButton variant="ghost" onPress={onRemove} style={styles.remove} accessibilityLabel={`Remover ${name}`}>
            {(hovered) => <Feather name="x" size={14} color={hovered ? colors.ink : colors.faint} />}
          </AnimatedButton>
        ) : null}
      </View>
    </FadeIn>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: c.surface,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.line,
      paddingLeft: 6,
      paddingRight: 4,
      paddingVertical: 6,
      maxWidth: 260,
    },
    error: { borderColor: c.danger },
    iconBox: {
      width: 34,
      height: 34,
      borderRadius: 8,
      backgroundColor: c.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    thumb: { width: 34, height: 34, borderRadius: 8 },
    texts: { flexShrink: 1 },
    name: { fontFamily: fonts.sans, fontSize: 13, fontWeight: '600', color: c.ink },
    detail: { fontFamily: fonts.sans, fontSize: 11, color: c.muted },
    remove: { width: 26, height: 26, borderRadius: 13 },
  });
