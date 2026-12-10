import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Shell } from './src/Shell';
import { ThemeProvider, useTheme } from './src/ThemeContext';

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Themed />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function Themed() {
  const { colors, scheme } = useTheme();
  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {/* barra dos botões do Android (voltar, início): transparente sobre o fundo do app (o app.json desliga a faixa
          de contraste que o Android desenhava), com os ícones claros no tema escuro e escuros no claro */}
      <NavigationBar style={scheme === 'dark' ? 'dark' : 'light'} />
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top', 'bottom', 'left', 'right']}>
        <Shell />
      </SafeAreaView>
    </>
  );
}
