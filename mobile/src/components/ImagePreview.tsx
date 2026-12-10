// Prévia de imagens anexadas: miniatura que abre em tamanho grande ao clicar.
import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '../ThemeContext';
import { FadeIn } from './FadeIn';

// Endereço da imagem: o local (acabou de ser escolhida) ou baixado do servidor pelo id do anexo.
export function useImageUrl(direct?: string, id?: string, load?: (id: string) => Promise<string>): string | undefined {
  const [loaded, setLoaded] = useState<string | undefined>();
  useEffect(() => {
    if (direct || !id || !load) return;
    let alive = true;
    load(id)
      .then((url) => alive && setLoaded(url))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [direct, id, load]);
  return direct ?? loaded;
}

export function ImageTile({ uri, name, size = 132 }: { uri: string; name: string; size?: number }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityLabel={`Abrir ${name}`} style={styles.pointer}>
        <FadeIn from="scale">
          <Image
            source={{ uri }}
            style={[styles.tile, { width: size, height: size, borderColor: colors.line }]}
            resizeMode="cover"
            accessibilityLabel={name}
          />
        </FadeIn>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={[styles.backdrop, { backgroundColor: colors.backdrop }]} onPress={() => setOpen(false)}>
          <FadeIn from="scale" style={styles.big}>
            <Image source={{ uri }} style={styles.bigImage} resizeMode="contain" accessibilityLabel={name} />
          </FadeIn>
          <View style={[styles.close, { backgroundColor: colors.surface }]}>
            <Feather name="x" size={18} color={colors.ink} />
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  pointer: { cursor: 'zoom-in' as 'pointer' },
  tile: { borderRadius: 12, borderWidth: 1 },
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  big: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  bigImage: { width: '100%', height: '100%' },
  close: { position: 'absolute', top: 20, right: 20, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
