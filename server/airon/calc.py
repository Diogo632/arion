"""Calculadora segura para o agente (ferramenta calcular).

Os modelos rápidos erram contas quando pulam o raciocínio (teste de 28/11/2026: (539,35 + 360) / 4 virou 222,08).
Aqui a conta é feita de verdade, com Decimal (sem os erros de arredondamento do float), e nada além de
aritmética é executado: o texto vira uma árvore (ast) e só números, operadores e algumas funções passam.

Aceita o jeito brasileiro de escrever ("1.234,56", "27%", "3 × 4", "10 ÷ 4", "2^3") e várias contas de uma
vez, uma por linha ou separadas por ";".
"""
from __future__ import annotations

import ast
import re
from decimal import ROUND_HALF_UP, Decimal, DecimalException, DivisionByZero, InvalidOperation, getcontext, localcontext

MAX_LEN = 500
MAX_EXP = 1000

_BR_NUMBER = re.compile(r"(?<![\w.])(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+,\d+)(?![\w])")
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*%")


class CalcError(ValueError):
    pass


def _normalize(expr: str) -> str:
    s = expr.strip().rstrip("=").strip()
    s = s.replace("×", "*").replace("·", "*").replace("÷", "/").replace("−", "-").replace("^", "**")
    s = re.sub(r"(?<=\d)\s*[xX]\s*(?=[\d(])", "*", s)  # "3 x 4"
    # números no formato brasileiro: 1.234,56 → 1234.56 ; 539,35 → 539.35
    s = _BR_NUMBER.sub(lambda m: m.group(1).replace(".", "").replace(",", "."), s)
    s = _PERCENT.sub(r"(\1/100)", s)  # 27% → (27/100)
    return s


def _round(value: Decimal, places: Decimal | int = 0) -> Decimal:
    q = Decimal(1).scaleb(-int(places))
    return value.quantize(q, rounding=ROUND_HALF_UP)


_FUNCS = {
    "round": _round,
    "arredondar": _round,
    "abs": lambda x: abs(x),
    "sqrt": lambda x: x.sqrt(),
    "raiz": lambda x: x.sqrt(),
    "min": lambda *xs: min(xs),
    "max": lambda *xs: max(xs),
}


def _eval(node: ast.AST) -> Decimal:
    if isinstance(node, ast.Expression):
        return _eval(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return Decimal(str(node.value))
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        v = _eval(node.operand)
        return v if isinstance(node.op, ast.UAdd) else -v
    if isinstance(node, ast.BinOp):
        a, b = _eval(node.left), _eval(node.right)
        if isinstance(node.op, ast.Add):
            return a + b
        if isinstance(node.op, ast.Sub):
            return a - b
        if isinstance(node.op, ast.Mult):
            return a * b
        if isinstance(node.op, ast.Div):
            return a / b
        if isinstance(node.op, ast.FloorDiv):
            return a // b
        if isinstance(node.op, ast.Mod):
            return a % b
        if isinstance(node.op, ast.Pow):
            if abs(b) > MAX_EXP:
                raise CalcError("expoente grande demais")
            return a**b
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id.lower() in _FUNCS and not node.keywords:
        return _FUNCS[node.func.id.lower()](*[_eval(arg) for arg in node.args])
    raise CalcError("só aceito números, + - * / ** %, parênteses e round/abs/sqrt/min/max")


def evaluate(expr: str) -> Decimal:
    if len(expr) > MAX_LEN:
        raise CalcError("conta longa demais")
    text = _normalize(expr)
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise CalcError(f"não entendi a conta \"{expr.strip()}\"") from exc
    with localcontext() as ctx:
        ctx.prec = 34
        try:
            value = _eval(tree)
        except (DivisionByZero, ZeroDivisionError) as exc:
            raise CalcError("divisão por zero") from exc
        except InvalidOperation as exc:
            raise CalcError("operação inválida") from exc
        except (DecimalException, OverflowError, RecursionError, TypeError) as exc:
            raise CalcError("número grande demais ou conta inválida") from exc
        if not value.is_finite():
            raise CalcError("resultado infinito ou inválido")
        return value


def format_br(value: Decimal, places: int = 10) -> str:
    """1234.5 → "1.234,5" (até `places` casas, sem zeros sobrando)."""
    if value == value.to_integral_value():
        q = value.quantize(Decimal(1))
    else:
        q = value.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP).normalize()
    sign = "-" if q < 0 else ""
    text = format(abs(q), "f")
    whole, _, frac = text.partition(".")
    whole = f"{int(whole):,}".replace(",", ".")
    return sign + whole + ("," + frac if frac else "")


def calculate(expressions: str) -> str:
    """Resolve uma ou várias contas (uma por linha ou separadas por ";") e devolve "conta = resultado"."""
    getcontext().prec = 34
    items = [e.strip() for e in re.split(r"[;\n]+", expressions or "") if e.strip()]
    if not items:
        return "Nenhuma conta informada."
    lines = []
    for item in items[:20]:
        try:
            lines.append(f"{item} = {format_br(evaluate(item))}")
        except CalcError as exc:
            lines.append(f"{item} → erro: {exc}")
    return "\n".join(lines)
