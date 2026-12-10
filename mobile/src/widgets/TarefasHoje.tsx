// Widget da tela inicial do Android: as tarefas de hoje (✓ nas feitas), quantas faltam e o próximo compromisso da
// agenda. Ele roda num ambiente separado do app (sem hooks, sem imports dentro da função, sem nada assíncrono): tudo
// chega pronto em texto pelo updateSnapshot (src/widgets/snapshot.native.ts), sempre que as tarefas mudam.
import { Column, Row, Text } from '@expo/ui/jetpack-compose';
import { background, cornerRadius, fillMaxSize, fillMaxWidth, height, paddingAll } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

export type TarefasHojeProps = {
  titulo: string; // "Hoje · 2 de 5 feitas"
  linhas: string[]; // "✓ 05:00 Academia", "○ 18:00 Estudar alemão"
  rodape: string; // próximo compromisso ou "Tudo feito! 🏆"
};

const TarefasHoje = (props: TarefasHojeProps, environment: WidgetEnvironment) => {
  'widget';
  const dark = environment.colorScheme === 'dark';
  const bg = dark ? '#151c20' : '#ffffff';
  const ink = dark ? '#e8f1f0' : '#10292e';
  const muted = dark ? '#93a4a8' : '#55696e';
  const accent = dark ? '#5eead4' : '#0f766e';
  return (
    <Column modifiers={[fillMaxSize(), background(bg), cornerRadius(20), paddingAll(14)]} verticalArrangement={{ spacedBy: 4 }}>
      <Row modifiers={[fillMaxWidth()]}>
        <Text color={accent} style={{ fontSize: 12, fontWeight: 'bold' }}>
          A.RION
        </Text>
      </Row>
      <Text color={ink} style={{ fontSize: 16, fontWeight: 'bold' }} maxLines={1}>
        {props.titulo}
      </Text>
      {props.linhas.map((linha, i) => (
        <Text key={i} color={linha.startsWith('✓') ? muted : ink} style={{ fontSize: 13.5 }} maxLines={1} overflow="ellipsis">
          {linha}
        </Text>
      ))}
      <Column modifiers={[height(2)]}>{null}</Column>
      <Text color={muted} style={{ fontSize: 12 }} maxLines={1} overflow="ellipsis">
        {props.rodape}
      </Text>
    </Column>
  );
};

export default createWidget<TarefasHojeProps>('TarefasHoje', TarefasHoje, {
  titulo: 'Tarefas de hoje',
  linhas: ['Abra o A.RION para carregar'],
  rodape: '',
});
