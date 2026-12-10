// Cores para blocos de código, sem biblioteca: um tokenizador simples que reconhece comentários, textos,
// números, palavras-chave e chamadas de função na maioria das linguagens (Python, JavaScript/TypeScript,
// Java, C/C#, Go, Rust, SQL, Bash, PowerShell, JSON, YAML, HTML/CSS).

export type TokenKind = 'plain' | 'comment' | 'string' | 'number' | 'keyword' | 'func' | 'type' | 'tag';
export type Token = { text: string; kind: TokenKind };

const KEYWORDS = new Set(
  `
  if else elif for while do break continue return function def class import from export default as with try
  except catch finally raise throw new delete in of is not and or let const var async await yield lambda pass
  switch case public private protected static void int float double bool boolean string char long short byte
  struct enum interface type implements extends package namespace using fn mut pub impl match use mod trait
  where go func chan defer select range map true false null none undefined nil self this super typeof instanceof
  select insert update delete into values set create table drop alter join left right inner outer on group by
  order having limit as distinct union then end begin echo fi done esac local readonly param foreach
  `
    .split(/\s+/)
    .filter(Boolean),
);
const CASE_KEYWORDS = new Set(['True', 'False', 'None', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN', 'ORDER', 'GROUP', 'BY', 'AND', 'OR', 'NOT', 'NULL', 'AS', 'ON', 'INTO', 'VALUES', 'CREATE', 'TABLE', 'LIMIT']);

const HASH_COMMENT = /^(py|python|sh|bash|shell|zsh|ps1|powershell|yaml|yml|toml|rb|ruby|r|dockerfile|ini|conf|makefile)$/i;
const DASH_COMMENT = /^(sql|lua|hs|haskell)$/i;

// ordem importa: comentário e texto antes de qualquer outra coisa
function pattern(lang: string): RegExp {
  const comments = [String.raw`\/\*[\s\S]*?\*\/`, String.raw`<!--[\s\S]*?-->`];
  if (HASH_COMMENT.test(lang)) comments.push(String.raw`#[^\n]*`);
  else if (DASH_COMMENT.test(lang)) comments.push(String.raw`--[^\n]*`);
  else comments.push(String.raw`\/\/[^\n]*`);
  if (!lang) comments.push(String.raw`#(?![\w{])[^\n]*`); // sem linguagem: "# comentário" também
  return new RegExp(
    [
      `(${comments.join('|')})`, // 1 comentário
      String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\`(?:[^\`\\]|\\.)*\`)`, // 2 texto
      String.raw`(\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?\b|\b0x[\da-f]+\b)`, // 3 número
      String.raw`(<\/?[A-Za-z][\w-]*|\/?>)`, // 4 tag HTML/JSX
      String.raw`([A-Za-z_$][\w$]*)(?=\s*\()`, // 5 chamada de função
      String.raw`([A-Za-z_$][\w$]*)`, // 6 palavra
    ].join('|'),
    'gi',
  );
}

export function highlight(code: string, lang = ''): Token[] {
  const tokens: Token[] = [];
  const re = pattern(lang.trim().toLowerCase());
  let last = 0;
  const push = (text: string, kind: TokenKind) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ text, kind });
  };
  for (const m of code.matchAll(re)) {
    const index = m.index ?? 0;
    push(code.slice(last, index), 'plain');
    if (m[1]) push(m[1], 'comment');
    else if (m[2]) push(m[2], 'string');
    else if (m[3]) push(m[3], 'number');
    else if (m[4]) push(m[4], 'tag');
    else if (m[5]) push(m[5], KEYWORDS.has(m[5]) ? 'keyword' : 'func');
    else if (m[6]) {
      const w = m[6];
      const kind: TokenKind = KEYWORDS.has(w) || CASE_KEYWORDS.has(w) ? 'keyword' : /^[A-Z][a-z]\w*$/.test(w) ? 'type' : 'plain';
      push(w, kind);
    }
    last = index + m[0].length;
  }
  push(code.slice(last), 'plain');
  return tokens;
}

// Cores pensadas para o fundo escuro dos blocos de código (nos dois temas)
export const TOKEN_COLORS: Record<TokenKind, string | undefined> = {
  plain: undefined,
  comment: '#8f877a',
  string: '#a8d08d',
  number: '#f0a07a',
  keyword: '#e8b96a',
  func: '#82c6e8',
  type: '#d6a4e0',
  tag: '#e88f8f',
};
