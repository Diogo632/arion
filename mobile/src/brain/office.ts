// Leitura de Word (.docx), Excel (.xlsx), PowerPoint (.pptx) e ZIP no celular. Esses formatos são ZIPs
// com XML dentro: o JSZip abre e o texto é tirado das tags.
import JSZip from 'jszip';

import { decodeEntities, decodeText, humanSize, truncate } from './util';

const LIMIT = 150000;

function xmlText(xml: string): string {
  return decodeEntities(xml.replace(/<[^>]+>/g, ''));
}

async function docx(zip: JSZip): Promise<string> {
  const xml = (await zip.file('word/document.xml')?.async('string')) ?? '';
  return xml
    .split(/<\/w:p>/)
    .map((p) => [...p.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => xmlText(m[1])).join(''))
    .filter((line) => line.trim())
    .join('\n');
}

async function xlsx(zip: JSZip): Promise<string> {
  const shared = ((await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '')
    .split(/<\/si>/)
    .map((si) => [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join(''));
  const workbook = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const names = [...workbook.matchAll(/<sheet\b[^>]*name="([^"]*)"/g)].map((m) => decodeEntities(m[1]));
  const sheets = Object.keys(zip.files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b)?.[0]));
  const out: string[] = [];
  for (let s = 0; s < sheets.length; s++) {
    out.push(`## Planilha: ${names[s] ?? s + 1}`);
    const xml = (await zip.file(sheets[s])?.async('string')) ?? '';
    const rows = xml.split(/<\/row>/).slice(0, 2000);
    for (const row of rows) {
      const cells = [...row.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(([, attrs, inner]) => {
        const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '';
        return /t="s"/.test(attrs) ? (shared[Number(value)] ?? '') : xmlText(value);
      });
      if (cells.some((c) => c !== '')) out.push(cells.join('\t'));
    }
  }
  return out.join('\n');
}

async function pptx(zip: JSZip): Promise<string> {
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b)?.[0]));
  const out: string[] = [];
  for (let i = 0; i < slides.length; i++) {
    const xml = (await zip.file(slides[i])?.async('string')) ?? '';
    out.push(`## Slide ${i + 1}`);
    out.push(...[...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => xmlText(m[1])).filter((t) => t.trim()));
  }
  return out.join('\n');
}

async function plainZip(zip: JSZip): Promise<string> {
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const lines = [`Arquivo compactado com ${entries.length} itens:`];
  let budget = LIMIT;
  for (const entry of entries.slice(0, 300)) lines.push(`- ${entry.name}`);
  for (const entry of entries) {
    if (budget <= 0) break;
    const bytes = await entry.async('uint8array');
    if (bytes.length > 500000) continue;
    const text = decodeText(bytes);
    if (text) {
      const chunk = `\n--- ${entry.name} (${humanSize(bytes.length)}) ---\n${text.slice(0, budget)}`;
      lines.push(chunk);
      budget -= chunk.length;
    }
  }
  return lines.join('\n');
}

const READERS: Record<string, (zip: JSZip) => Promise<string>> = { docx, xlsx, xlsm: xlsx, pptx, zip: plainZip };

export function isOffice(name: string): boolean {
  return (name.split('.').pop()?.toLowerCase() ?? '') in READERS;
}

export async function readOffice(name: string, bytes: Uint8Array): Promise<string> {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const zip = await JSZip.loadAsync(bytes);
  return truncate(await READERS[ext](zip), LIMIT);
}
