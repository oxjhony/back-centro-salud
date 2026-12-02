import { PDFParse } from 'pdf-parse';

/** Dónde empieza cada página dentro del texto, con el número impreso en el libro. */
export interface PageStart {
  offset: number;
  /** Número impreso en el libro. */
  label: number;
  /** Número de página del visor de PDF (el que usa `#page=`). */
  num: number;
}

export interface PdfText {
  /** Texto en Markdown ligero: encabezados `#` para el título, los capítulos y las secciones. */
  text: string;
  pages: PageStart[];
}

interface Line {
  heading: boolean;
  text: string;
}

const DOT_LEADERS = /\.{4,}/;
const CHAPTER = /^CAP[ÍI]TULO\s+[IVXLC\d]+\.?$/i;
const NUMBERED = /^\d+(?:\.\d+)+\.?\s+\p{Lu}.{2,90}$/u;
/** Subtítulo corto sin punto final («Complicaciones», «Tratamiento»). */
const SUBTITLE = /^\p{Lu}[\p{L}\s,\-–]{2,44}$/u;

function isUpper(line: string): boolean {
  return line.length >= 4 && line.length <= 90 && line === line.toUpperCase() && /\p{Lu}{3}/u.test(line);
}

/** «04-principios-basicos-de-medicina.pdf» → «Principios basicos de medicina». */
export function titleFromFileName(fileName: string): string {
  const words = fileName.replace(/\.[^.]+$/, '').replace(/^\d+[-_ ]+/, '').replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : fileName;
}

/**
 * Lee el PDF del disco y lo deja como texto con encabezados, listo para ubicar citas.
 * Quita lo que se repite en cada página (encabezado y número) para que no corte las frases.
 */
export async function readPdf(data: Uint8Array, title: string): Promise<PdfText> {
  const parser = new PDFParse({ data });
  try {
    const { pages: raw } = await parser.getText();
    const pages = raw.map((page) => ({
      num: page.num,
      lines: page.text
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    }));

    // Líneas de cabecera o pie que salen en gran parte de las páginas.
    const seen = new Map<string, number>();
    for (const page of pages) {
      const edge = new Set([...page.lines.slice(0, 3), ...page.lines.slice(-2)]);
      for (const line of edge) seen.set(line, (seen.get(line) ?? 0) + 1);
    }
    const repeated = new Set([...seen].filter(([line, n]) => n >= pages.length * 0.4 && !/^\d+$/.test(line)).map(([line]) => line));

    // Número impreso = número de visor menos un desfase constante; se toma el más común.
    const offsets = new Map<number, number>();
    for (const page of pages) {
      const printed = Number(page.lines[0]);
      if (/^\d+$/.test(page.lines[0] ?? '') && page.lines.length > 1 && repeated.has(page.lines[1])) {
        const shift = page.num - printed;
        offsets.set(shift, (offsets.get(shift) ?? 0) + 1);
      }
    }
    const shift = [...offsets].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

    const out: string[] = [`# ${title}`, ''];
    let parent = '';
    const starts: PageStart[] = [];
    let length = out.join('\n').length + 1;

    for (const page of pages) {
      starts.push({ offset: length, label: Math.max(1, page.num - shift), num: page.num });
      const lines: Line[] = [];
      const kept = page.lines.filter((line, i) => !repeated.has(line) && !(i === 0 && /^\d+$/.test(line)));

      for (let i = 0; i < kept.length; i++) {
        const line = kept[i];
        const previous = lines[lines.length - 1];
        if (DOT_LEADERS.test(line)) {
          // El índice se omite: una cita debe ubicarse donde se explica el tema, no donde se enumera.
          continue;
        } else if (CHAPTER.test(line)) {
          // El título del capítulo puede ir antes o después de «CAPÍTULO I».
          const parts: string[] = [];
          while (lines.length > 0 && lines[lines.length - 1].heading && isUpper(lines[lines.length - 1].text)) {
            parts.unshift(lines.pop()!.text.replace(/^#+\s*/, ''));
          }
          const label = line;
          while (kept[i + 1] && isUpper(kept[i + 1]) && !CHAPTER.test(kept[i + 1])) parts.push(kept[++i]);
          lines.push({ heading: true, text: `## ${[label, ...parts].join(' — ')}` });
          parent = '';
        } else if (NUMBERED.test(line)) {
          parent = line;
          lines.push({ heading: true, text: `### ${line}` });
        } else if (isUpper(line)) {
          lines.push({ heading: true, text: `## ${line}` });
          parent = '';
        } else if (SUBTITLE.test(line) && (!previous || previous.heading || /[.:;]$/.test(previous.text))) {
          // Con la sección numerada a la que pertenece: «1.6. Hipertiroidismo › Complicaciones».
          lines.push({ heading: true, text: `#### ${parent ? `${parent} › ` : ''}${line}` });
        } else {
          lines.push({ heading: false, text: line });
        }
      }

      const block = lines.map((line) => line.text).join('\n');
      out.push(block);
      length += block.length + 1;
    }

    return { text: out.join('\n'), pages: starts };
  } finally {
    await parser.destroy();
  }
}

/** Página (impresa y de visor) en la que cae una posición del texto. */
export function pageAt(pages: PageStart[], position: number): PageStart | null {
  let found: PageStart | null = null;
  for (const page of pages) {
    if (page.offset > position) break;
    found = page;
  }
  return found;
}
