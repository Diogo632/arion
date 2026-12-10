// Configurações → Agenda do Google: liga a agenda (só leitura) colando o "Endereço secreto no formato iCal".
// O endereço vai direto para o PC (que baixa a agenda) e não volta para o app; aqui só aparece se está ligada.
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';

import { ApiError } from '../api';
import type { AgendaStatus } from '../brain/phoneBrain';
import { fonts, type Palette } from '../theme';
import { useStyles, useTheme } from '../ThemeContext';
import { AnimatedButton } from './AnimatedButton';

export type AgendaControl = {
  status: () => Promise<AgendaStatus>;
  connect: (url: string) => Promise<AgendaStatus>;
  disconnect?: () => Promise<AgendaStatus>;
};

export function AgendaCard({ control }: { control: AgendaControl }) {
  const { colors } = useTheme();
  const styles = useStyles(makeStyles);
  const [status, setStatus] = useState<AgendaStatus | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);

  const load = useCallback(() => {
    control
      .status()
      .then(setStatus)
      .catch(() => undefined);
  }, [control]);
  useEffect(load, [load]);

  async function connect() {
    if (!url.trim()) return;
    setBusy(true);
    setError('');
    try {
      setStatus(await control.connect(url.trim()));
      setUrl('');
      setEditing(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não consegui ligar a agenda.');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!control.disconnect) return;
    setStatus(await control.disconnect().catch(() => status));
  }

  const on = !!status?.configurada;
  const updated = status?.atualizada_em ? `${status.atualizada_em.slice(8, 10)}/${status.atualizada_em.slice(5, 7)} às ${status.atualizada_em.slice(11, 16)}` : '';

  return (
    <View style={styles.wrap}>
      <View style={styles.titleRow}>
        <Feather name="calendar" size={16} color={on ? colors.accentText : colors.muted} />
        <Text style={styles.title}>Agenda do Google</Text>
        <Text style={[styles.badge, on && { color: colors.ok }]}>{on ? 'ligada' : 'desligada'}</Text>
      </View>
      <Text style={styles.text}>
        Seus compromissos entram no resumo do dia, nas conversas e num aviso 15 min antes. É só leitura: o A.RION não
        consegue criar, mudar nem apagar nada na sua agenda.
      </Text>
      {on ? (
        <Text style={styles.text}>
          {status?.eventos ?? 0} compromissos nos próximos 14 dias{updated ? ` · atualizada ${updated}` : ''}.
        </Text>
      ) : null}
      {status?.erro ? <Text style={styles.error}>{status.erro}</Text> : null}
      {!on || editing ? (
        <>
          <Text style={styles.steps}>
            Como pegar o endereço: no computador, abra o Google Agenda → Configurações (engrenagem) → clique na sua agenda em
            &quot;Configurações das minhas agendas&quot; → &quot;Integrar agenda&quot; → copie o &quot;Endereço secreto no
            formato iCal&quot; e cole abaixo. Não compartilhe esse endereço com ninguém.
          </Text>
          <View style={styles.row}>
            <TextInput
              style={styles.input}
              value={url}
              onChangeText={setUrl}
              placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
              placeholderTextColor={colors.faint}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
            />
            <AnimatedButton variant="accent" onPress={connect} disabled={!url.trim() || busy} style={styles.button} accessibilityLabel="Ligar a agenda">
              {() => (busy ? <ActivityIndicator size="small" color={colors.onAccent} /> : <Text style={styles.buttonText}>Ligar</Text>)}
            </AnimatedButton>
          </View>
        </>
      ) : (
        <View style={styles.row}>
          <AnimatedButton variant="outline" onPress={() => setEditing(true)} style={styles.button} accessibilityLabel="Trocar o endereço da agenda">
            {() => <Text style={styles.outlineText}>Trocar endereço</Text>}
          </AnimatedButton>
          {control.disconnect ? (
            <AnimatedButton variant="ghost" onPress={() => void disconnect()} style={styles.button} accessibilityLabel="Desligar a agenda">
              {(h) => <Text style={[styles.outlineText, { color: h ? colors.danger : colors.muted }]}>Desligar</Text>}
            </AnimatedButton>
          ) : null}
        </View>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const makeStyles = (c: Palette) =>
  StyleSheet.create({
    wrap: { gap: 8 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { flex: 1, fontFamily: fonts.sans, color: c.ink, fontSize: 15, fontWeight: '600' },
    badge: { fontFamily: fonts.sans, color: c.faint, fontSize: 12.5, fontWeight: '600' },
    text: { fontFamily: fonts.sans, color: c.muted, fontSize: 13.5, lineHeight: 19 },
    steps: { fontFamily: fonts.sans, color: c.muted, fontSize: 12.5, lineHeight: 18 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    input: {
      flex: 1,
      minWidth: 180,
      fontFamily: fonts.sans,
      color: c.ink,
      backgroundColor: c.bg,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 9,
      fontSize: 14,
      borderWidth: 1,
      borderColor: c.line,
      outlineStyle: 'solid',
      outlineWidth: 0,
    },
    button: { height: 38, borderRadius: 11, paddingHorizontal: 14 },
    buttonText: { fontFamily: fonts.sans, color: c.onAccent, fontSize: 14, fontWeight: '700' },
    outlineText: { fontFamily: fonts.sans, color: c.ink, fontSize: 13.5, fontWeight: '600' },
    error: { fontFamily: fonts.sans, color: c.danger, fontSize: 13 },
  });
