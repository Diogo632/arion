// Faz a resposta do A.RION "ser digitada" na tela, acelerando no começo e freando no fim.
import { useEffect, useRef, useState } from 'react';

export function useTypewriter(text: string, enabled: boolean, onDone?: () => void) {
  const [shown, setShown] = useState(0);
  const doneRef = useRef(onDone);

  useEffect(() => {
    doneRef.current = onDone;
  });

  useEffect(() => {
    if (!enabled) return;
    const total = text.length;
    const duration = Math.min(1800, 300 + total * 5);
    const start = Date.now();
    let frame = 0;
    const tick = () => {
      const p = Math.min(1, (Date.now() - start) / duration);
      setShown(Math.round(total * (1 - Math.pow(1 - p, 2))));
      if (p < 1) frame = requestAnimationFrame(tick);
      else doneRef.current?.();
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, enabled]);

  // desligado (mensagens antigas ou toque para pular): mostra tudo de uma vez
  const count = enabled ? shown : text.length;
  return { visible: text.slice(0, count), done: count >= text.length };
}
