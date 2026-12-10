// Recado para o robozinho de qualquer lugar do app: "comemora" (tarefa feita), "anima" (não deu), "alerta" (chegou
// um aviso), com um balãozinho opcional. Todos os robôs na tela (os que aceitam toque) reagem.
export type RobotReaction = 'party' | 'cheer' | 'alert' | 'happy' | 'love';
export type RobotEvent = { kind: RobotReaction; say?: string };

const listeners = new Set<(e: RobotEvent) => void>();

export function robotReact(kind: RobotReaction, say?: string): void {
  listeners.forEach((l) => l({ kind, say }));
}

export function onRobotEvent(listener: (e: RobotEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)];

/** Frases curtas para quando uma tarefa é marcada. */
export const robotLines = {
  done: () => pick(['Boa! 🎉', 'Mandou bem!', 'Mais uma! ✓', 'Isso aí! 💪', 'Arrasou!']),
  allDone: () => pick(['Tudo feito hoje! 🏆', 'Dia completo! 🎉']),
  failed: () => pick(['Tudo bem, amanhã tem mais 💪', 'Acontece. Bora de novo amanhã!', 'Sem problema, eu te lembro depois.']),
};
