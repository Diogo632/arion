"""Escolhe por onde começar a responder: perguntas simples vão primeiro para os modelos rápidos e com muita cota
(Groq, gemini-3.5-flash-lite); o resto começa pelo modelo mais forte (gemini-3.6-flash, que na camada gratuita
tem só 20 pedidos por dia, e cada uso de ferramenta conta como um pedido).

"Simples" = curta, sem anexo e sem pedir trabalho pesado (pesquisar, explicar, comparar, escrever, programar...).
Em caso de dúvida, é "normal": errar para o lado do modelo forte só gasta cota, errar para o outro piora a resposta.
"""
from __future__ import annotations

import re
import unicodedata

SIMPLE_MAX_WORDS = 14
SIMPLE_MAX_CHARS = 120

HEAVY = re.compile(
    r"\b(pesquis\w*|procur\w*|busc\w*|noticia\w*|compar\w*|analis\w*|explic\w*|resum\w*|planej\w*|escrev\w*|"
    r"redij\w*|redacao|traduz\w*|codigo\w*|program\w*|script|erro\w*|bug\w*|python|sql|javascript|calcul\w*|"
    r"lista\w*|passo a passo|crie|cria|criar|monte|montar|relatorio\w*|historia\w*|detalh\w*|por que|porque|"
    r"como funciona|ensin\w*|estrateg\w*|dica\w*|sugest\w*|ideia\w*|receita\w*|previsao|cotacao|preco\w*|"
    r"site|link|pagina|https?|"
    # lembretes, agenda e tarefas usam ferramentas: modelos fracos chegaram a dizer que apagaram sem apagar
    r"lembr\w*|agend\w*|agenda\w*|horari\w*|rotina\w*|tarefa\w*|apag\w*|exclu\w*|remov\w*|cancel\w*|edit\w*|alter\w*|mud\w*|troc\w*|marc\w*|fiz|feito|conclu\w*|\d{1,2} ?h\d{0,2}|\d{1,2}:\d{2}|(?:as|ate|das) \d{1,2})\b"
)


def _plain(text: str) -> str:
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii").lower()


def is_simple(message: str, has_files: bool = False) -> bool:
    """Mensagem que qualquer modelo responde bem: cumprimento, confirmação, pergunta curta do dia a dia."""
    text = message.strip()
    if has_files or not text:
        return False
    if len(text) > SIMPLE_MAX_CHARS or len(text.split()) > SIMPLE_MAX_WORDS:
        return False
    return not HEAVY.search(_plain(text))
