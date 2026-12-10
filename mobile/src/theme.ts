import { Platform } from 'react-native';

// Tema claro: branco-azulado frio com o turquesa do robozinho como destaque (botões em gradiente, brilho suave).
export const light = {
  bg: '#f5f8f9', // fundo da conversa
  sidebar: '#ecf2f3', // barra lateral
  surface: '#ffffff', // caixa de mensagem, cartões
  userBubble: '#d9f3ee', // fala do usuário (turquesa bem clarinho)
  hover: 'rgba(15,60,70,0.06)', // fundo ao passar o mouse
  hoverClear: 'rgba(15,60,70,0)',
  hoverSolid: '#eef4f5',
  line: '#dbe5e7',
  lineStrong: '#bccbcf',
  ink: '#10292e', // texto principal
  muted: '#55696e',
  faint: '#93a5a9',
  accent: '#0d9488', // turquesa: preenchimento de botões e marcas (enviar, "+")
  accentHover: '#0f766e',
  accentEdge: '#0d9488', // borda dos botões de destaque
  accentEdgeHover: '#0f766e',
  accentText: '#0f766e', // textos e ícones de destaque
  accentLine: '#0d9488', // borda de opção escolhida e campo em foco
  accentSoft: '#d5f2ec', // fundo de opção escolhida e ícone de anexo
  onAccent: '#ffffff',
  danger: '#dc2626',
  ok: '#059669', // bolinha verde: pronto
  warn: '#d97706', // bolinha âmbar: sem cota
  errorBg: '#fdecec',
  codeBg: '#10292e',
  codeText: '#e8f1f0',
  inlineCode: '#e3eef0',
  backdrop: 'rgba(16,41,46,0.35)',
  shadow: '#0b3a40',
  avatar: '#0d9488',
  avatarText: '#ffffff',
  // efeitos (CSS: funcionam no navegador e no celular com a nova arquitetura do React Native)
  gradient: 'linear-gradient(135deg, #0d9488 0%, #0891b2 100%)', // botões de destaque
  accentGlow: '0px 6px 18px rgba(13,148,136,0.28)', // brilho embaixo dos botões de destaque
  cardShadow: '0px 6px 20px rgba(11,58,64,0.07)', // profundidade dos cartões
  heroGlow: 'linear-gradient(180deg, rgba(13,148,136,0.10) 0%, rgba(8,145,178,0.04) 45%, rgba(13,148,136,0) 75%)', // tela inicial
};

export type Palette = typeof light;

// Tema escuro: azul-petróleo bem escuro com o turquesa do robozinho aceso (o mesmo brilho dos olhos dele).
export const dark: Palette = {
  bg: '#0e1316',
  sidebar: '#0a0e11',
  surface: '#151c20',
  userBubble: '#123a37', // fala do usuário: turquesa escuro
  hover: 'rgba(148,233,220,0.07)',
  hoverClear: 'rgba(148,233,220,0)',
  hoverSolid: '#1b2428',
  line: '#232e34',
  lineStrong: '#34444c',
  ink: '#e8f1f0',
  muted: '#93a4a8',
  faint: '#5d6e73',
  // no escuro o turquesa fica claro e o texto em cima dele, escuro (branco sobre turquesa claro não daria para ler)
  accent: '#2dd4bf',
  accentHover: '#5eead4',
  accentEdge: '#2dd4bf',
  accentEdgeHover: '#5eead4',
  accentText: '#5eead4',
  accentLine: '#2dd4bf',
  accentSoft: '#12302e',
  onAccent: '#04201c',
  danger: '#f87171',
  ok: '#34d399',
  warn: '#fbbf24',
  errorBg: '#3a1f22',
  codeBg: '#0a0e11',
  codeText: '#e8f1f0',
  inlineCode: '#1d282d',
  backdrop: 'rgba(0,0,0,0.6)',
  shadow: '#000000',
  avatar: '#2dd4bf',
  avatarText: '#04201c',
  gradient: 'linear-gradient(135deg, #2dd4bf 0%, #22d3ee 100%)',
  accentGlow: '0px 6px 20px rgba(45,212,191,0.30)',
  cardShadow: '0px 8px 24px rgba(0,0,0,0.35)',
  heroGlow: 'linear-gradient(180deg, rgba(45,212,191,0.13) 0%, rgba(34,211,238,0.05) 45%, rgba(45,212,191,0) 75%)',
};

export const fonts = {
  // fonte sem serifa do sistema: Segoe UI no Windows, San Francisco no iPhone/Mac, Roboto no Android
  sans: Platform.select({
    web: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    default: undefined,
  }),
};

// Animações de entrada usam o driver nativo no celular; no navegador ele não existe.
export const nativeDriver = Platform.OS !== 'web';

export const layout = { column: 768, sidebar: 272, wideBreakpoint: 900 };
