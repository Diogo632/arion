// Monta o cérebro do celular com o banco do aparelho, as chaves do cofre seguro e o PC para sincronizar.
// Usado pela tela (Shell) e pela tarefa em segundo plano das 3h.
import { loadAiKeys, pcOf, saveAiKeys, type AppSettings } from '../storage';
import { PhoneBrain } from './phoneBrain';
import { openDocStore } from './sqlite';

export async function makePhoneBrain(settings: AppSettings, name: string): Promise<PhoneBrain> {
  const store = await openDocStore();
  return new PhoneBrain({
    store,
    keys: async () => {
      const k = await loadAiKeys();
      return { gemini: k.gemini || settings.geminiKey, groq: k.groq };
    },
    saveKeys: saveAiKeys,
    pc: pcOf(settings),
    userName: name,
    device: 'celular',
  });
}
