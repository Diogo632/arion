// A tarefa de sincronização em segundo plano precisa ser definida antes de tudo (quando o Android
// acorda o app só para rodá-la, nenhuma tela é montada).
import './src/brain/backgroundSync';

import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
