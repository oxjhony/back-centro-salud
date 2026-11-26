export interface Range {
  start: number;
  end: number;
}

/** Marcas de Markdown que la IA suele omitir al citar: no cuentan al comparar. */
const MARKDOWN_MARKS = /[\s*_#`>]/;
const MARKDOWN_MARKS_AND_DASH = /[\s*_#`>-]/;

/**
 * Compara sin espacios, saltos de línea, mayúsculas ni marcas de Markdown. Devuelve, por cada
 * carácter que se conserva, su posición en el texto original: así un fragmento recuperado con los
 * saltos de línea cambiados por espacios se ubica igual en el documento.
 */
function fold(text: string, ignored: RegExp): { folded: string; at: number[] } {
  let folded = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (ignored.test(text[i])) continue;
    folded += text[i].toLowerCase();
    at.push(i);
  }
  return { folded, at };
}

/** Posición de `needle` dentro de `text`, o null si no aparece (ni siquiera ignorando guiones). */
export function locate(text: string, needle: string): Range | null {
  for (const ignored of [MARKDOWN_MARKS, MARKDOWN_MARKS_AND_DASH]) {
    const target = fold(needle, ignored).folded;
    if (target.length < 8) return null;

    const source = fold(text, ignored);
    const index = source.folded.indexOf(target);
    if (index >= 0) {
      return { start: source.at[index], end: source.at[index + target.length - 1] + 1 };
    }
  }
  return null;
}

const WINDOW = 120;

/**
 * Como `locate`, pero si el texto completo no aparece tal cual (por ejemplo, el fragmento cruza el
 * salto de una página con su encabezado) busca por tramos y devuelve el primero que encuentre.
 */
export function locateLoose(text: string, needle: string): Range | null {
  const exact = locate(text, needle);
  if (exact || needle.length <= WINDOW) return exact;
  for (let from = 0; from < needle.length; from += WINDOW / 2) {
    const found = locate(text, needle.slice(from, from + WINDOW));
    if (found) return found;
  }
  return null;
}

/** Une los rangos que se tocan o se solapan y los devuelve ordenados. */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/** Título de la sección (encabezado Markdown) en la que cae una posición del texto. */
export function sectionAt(text: string, position: number): string | null {
  // Hasta el final de la línea: si la posición cae dentro de un encabezado, ese encabezado va completo.
  const lineEnd = text.indexOf('\n', position);
  const before = lineEnd < 0 ? text : text.slice(0, lineEnd);
  const headings = [...before.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*$/gm)];
  return headings.length > 0 ? headings[headings.length - 1][1] : null;
}

/** Título del documento: su primer encabezado, o el nombre del archivo sin extensión. */
export function titleOf(text: string, fileName: string): string {
  const first = text.match(/^#[ \t]+(.+?)[ \t]*$/m);
  return first ? first[1] : fileName.replace(/\.[^.]+$/, '');
}
