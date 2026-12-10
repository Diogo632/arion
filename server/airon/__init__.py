"""A.RION: assistente pessoal com Gemini, memória no Obsidian e aprendizado local."""
import os as _os

# Antes de qualquer import do numpy/scipy/sklearn: as bibliotecas de conta reservam um bloco de memória por núcleo
# (12 núcleos = ~770 MB reservados à toa; medido em 29/11/2026: 1.198 MB → 554 MB de memória privada com 2).
# As contas do A.RION são pequenas (vetores de 768 números), então 2 threads bastam. Dá para mudar no ambiente.
for _name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    _os.environ.setdefault(_name, "2")

__version__ = "0.1.0"
