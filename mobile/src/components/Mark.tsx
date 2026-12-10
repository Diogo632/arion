// Marca do A.RION: a cabeça do robozinho Rion (o mesmo do ícone). pulse = pensando; breathe = ouvindo.
import { Robot } from './Robot';

export function Mark({ size = 28, pulse = false, breathe = false }: { size?: number; pulse?: boolean; breathe?: boolean }) {
  return <Robot size={size * 0.82} mood={pulse ? 'thinking' : breathe ? 'listening' : 'idle'} interactive={false} />;
}
