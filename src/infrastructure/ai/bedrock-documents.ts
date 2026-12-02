import { BedrockAgentRuntimeClient, RetrieveCommand } from '@aws-sdk/client-bedrock-agent-runtime';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  DocumentAnswerer,
  DocumentSearch,
  Fragment,
  ModelAnswer,
  RetrievedChunk,
} from '../../modules/document-chat/document-chat';
import { PageStart, pageAt, readPdf, titleFromFileName } from './pdf-text';

export interface BedrockConnection {
  region: string;
  /** Perfil de ~/.aws/config. Vacío = la cadena normal de credenciales (variables, rol, etc.). */
  profile: string;
  timeoutMs: number;
}

export interface BedrockSettings extends BedrockConnection {
  knowledgeBaseId: string;
  /** Modelo o perfil de inferencia de Bedrock, por ejemplo us.amazon.nova-lite-v1:0. */
  modelId: string;
  /** Carpeta con los documentos en este equipo; se lee primero y S3 queda de respaldo. Vacío = siempre S3. */
  localDir?: string;
}

export function clientConfig(settings: BedrockConnection) {
  return {
    region: settings.region,
    credentials: fromNodeProviderChain(settings.profile ? { profile: settings.profile } : {}),
    requestHandler: { requestTimeout: settings.timeoutMs },
  };
}

const S3_URI = /^s3:\/\/([^/]+)\/(.+)$/;
const PDF_FILE = /\.pdf$/i;
const LOCAL_FILE = /\.(md|txt|pdf)$/i;

/** Búsqueda semántica con una base de conocimiento de Bedrock; el texto completo sale de S3. */
export class BedrockDocumentSearch implements DocumentSearch {
  private readonly logger = new Logger('BedrockSearch');
  private readonly agent: BedrockAgentRuntimeClient;
  private readonly s3: S3Client;
  /** Textos ya leídos: un documento se baja o se lee del disco una sola vez por arranque. */
  private readonly cache = new Map<string, string>();
  private readonly pages = new Map<string, PageStart[]>();

  constructor(private readonly settings: BedrockSettings) {
    this.agent = new BedrockAgentRuntimeClient(clientConfig(settings));
    this.s3 = new S3Client(clientConfig(settings));
  }

  async retrieve(question: string, limit: number): Promise<RetrievedChunk[]> {
    const result = await this.agent.send(
      new RetrieveCommand({
        knowledgeBaseId: this.settings.knowledgeBaseId,
        retrievalQuery: { text: question },
        retrievalConfiguration: { vectorSearchConfiguration: { numberOfResults: limit } },
      }),
    );

    const chunks: RetrievedChunk[] = [];
    for (const hit of result.retrievalResults ?? []) {
      const uri = hit.location?.s3Location?.uri;
      const text = hit.content?.text;
      if (!uri || !text) continue;
      // Un libro largo se indexa en partes («01-libro.pdf», «02-libro.pdf»): para el lector es un solo documento.
      const local = this.localPath(uri);
      const documentId = local ? `s3://local/${basename(local)}` : uri;
      chunks.push({ documentId, fileName: basename(documentId), text, score: hit.score ?? 0 });
    }
    return chunks;
  }

  /**
   * Ruta del documento en la carpeta local. En S3 el archivo puede llevar un prefijo de orden
   * («04-principios.pdf»), que en el disco no está: se prueban ambos nombres.
   */
  private localPath(documentId: string): string | null {
    if (!this.settings.localDir || !S3_URI.test(documentId)) return null;
    const name = basename(documentId);
    if (!LOCAL_FILE.test(name)) return null;
    for (const candidate of new Set([name, name.replace(/^\d+[-_ ]+/, '')])) {
      const path = join(this.settings.localDir, candidate);
      if (existsSync(path)) return path;
    }
    return null;
  }

  source(documentId: string): 'local' | 'memoria' | 'S3' {
    if (this.cache.has(documentId)) return 'memoria';
    return this.localPath(documentId) || PDF_FILE.test(documentId) ? 'local' : 'S3';
  }

  /** Página en la que cae una posición del texto (solo PDF leídos del disco). */
  pageAt(documentId: string, position: number): { label: number; num: number } | null {
    const pages = this.pages.get(documentId);
    const page = pages ? pageAt(pages, position) : null;
    return page ? { label: page.label, num: page.num } : null;
  }

  /** Ruta de un PDF de la carpeta local, para abrirlo en el navegador. Solo nombres sueltos de PDF. */
  pdfPath(fileName: string): string | null {
    if (fileName !== basename(fileName) || !PDF_FILE.test(fileName)) return null;
    return this.localPath(`s3://local/${fileName}`);
  }

  async load(documentId: string): Promise<string | null> {
    // Solo se leen los identificadores que devolvió la base de conocimiento.
    const match = S3_URI.exec(documentId);
    if (!match) return null;

    const cached = this.cache.get(documentId);
    if (cached !== undefined) return cached;

    const local = this.localPath(documentId);
    if (local) {
      try {
        const bytes = await readFile(local);
        if (PDF_FILE.test(local)) {
          const pdf = await readPdf(bytes, titleFromFileName(basename(local)));
          this.pages.set(documentId, pdf.pages);
          this.cache.set(documentId, pdf.text);
          return pdf.text;
        }
        const text = bytes.toString('utf-8');
        this.cache.set(documentId, text);
        return text;
      } catch (error) {
        this.logger.warn(`No se pudo leer el archivo local: ${(error as Error).name}.`);
      }
    }

    // Un PDF solo se lee del disco: bajarlo de S3 de nuevo es justo lo que se evita.
    if (PDF_FILE.test(documentId)) return null;

    try {
      const object = await this.s3.send(new GetObjectCommand({ Bucket: match[1], Key: match[2] }));
      const text = (await object.Body?.transformToString('utf-8')) ?? null;
      if (text !== null) this.cache.set(documentId, text);
      return text;
    } catch (error) {
      this.logger.warn(`No se pudo leer el documento: ${(error as Error).name}.`);
      return null;
    }
  }
}

const RULES = `Eres el asistente de estudio del Centro Virtual de Salud Pública. Respondes preguntas usando únicamente los fragmentos numerados de documentos que recibes.

Reglas:
- Usa solo la información de los fragmentos. No agregues conocimiento general.
- Si los fragmentos no contienen la respuesta, responde con "found": false.
- Conversa de forma natural y cercana, como un colega que ya leyó los documentos: en 3 a 5 frases cuentas, con tus palabras, qué encontraste. No copies listas ni pasos completos: el lector los leerá en el documento.
- No nombres documentos, archivos ni secciones. Justo después de cada afirmación escribe el número del fragmento que la respalda entre corchetes, por ejemplo [1]. El lector verá ese número como un botón que lo lleva a la parte exacta del documento. Si una frase se apoya en dos fragmentos, escribe [1][2].
- Escribe en español y en texto plano (sin Markdown). Si el tema da pie, cierra con una pregunta corta que invite a seguir (por ejemplo, si quiere ver las causas o los síntomas), sin inventar información.
- En "evidence" copia, carácter por carácter, la frase o las frases del fragmento que respaldan la respuesta (máximo 2 frases por cita y 6 citas en total; incluye todas las que haga falta para respaldar cada parte de la respuesta). No resumas ni cambies palabras: la cita debe poder encontrarse tal cual en el documento.

Responde SOLO con un objeto JSON, sin texto antes ni después, con esta forma:
{"found": true, "answer": "Para medir bien la presión importan las condiciones previas, como el reposo y el tamaño del brazalete [1]. También conviene repetir la medición si el valor sale alto [2]. ¿Quieres que te cuente cómo se interpretan los resultados?", "evidence": [{"fragment": 1, "quote": "frase exacta copiada del fragmento 1"}]}
La respuesta del ejemplo es el estilo esperado: natural, sin enumerar los pasos ni las cifras una por una, y con el número de fragmento pegado a cada afirmación.
o, si no hay información: {"found": false, "answer": "", "evidence": []}`;

/** Redacta una respuesta conversada con un modelo de Bedrock (API Converse). Nunca lanza: ante una falla devuelve null. */
export class BedrockDocumentAnswerer implements DocumentAnswerer {
  private readonly logger = new Logger('BedrockAnswer');
  private readonly runtime: BedrockRuntimeClient;

  constructor(private readonly settings: BedrockSettings) {
    this.runtime = new BedrockRuntimeClient(clientConfig(settings));
  }

  async answer(question: string, fragments: Fragment[]): Promise<ModelAnswer | null> {
    const context = fragments.map((f) => `[${f.number}] (${f.fileName})\n${f.text}`).join('\n\n');
    try {
      const response = await this.runtime.send(
        new ConverseCommand({
          modelId: this.settings.modelId,
          system: [{ text: RULES }],
          messages: [{ role: 'user', content: [{ text: `Fragmentos:\n\n${context}\n\nPregunta: ${question}` }] }],
          // El tope de salida se fija siempre: sin él se reserva la cuota máxima del modelo.
          inferenceConfig: { maxTokens: 1400, temperature: 0.3 },
        }),
      );
      const text = response.output?.message?.content?.map((part) => part.text ?? '').join('') ?? '';
      const parsed = parseModelAnswer(text, fragments.length);
      if (!parsed) this.logger.warn(`El modelo no devolvió un JSON válido: ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
      return parsed;
    } catch (error) {
      this.logger.warn(`Bedrock no respondió: ${(error as Error).name}.`);
      return null;
    }
  }
}

/** Lee la respuesta JSON del modelo, aunque venga envuelta en texto o en un bloque de código. */
export function parseModelAnswer(text: string, fragmentCount: number): ModelAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  const json = text.slice(start, end + 1);
  let raw: { found?: unknown; answer?: unknown; evidence?: unknown } | null;
  try {
    raw = JSON.parse(json);
  } catch {
    // Los modelos pequeños a veces cierran mal el JSON (un «]» de más, comillas sin escapar): se rescata lo que se pueda.
    raw = rescue(json);
  }
  if (!raw) return null;

  const answer = typeof raw.answer === 'string' ? raw.answer.trim() : '';
  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : [])
    .map((item: { fragment?: unknown; quote?: unknown }) => ({
      fragment: Number(item?.fragment),
      quote: typeof item?.quote === 'string' ? item.quote.trim() : '',
    }))
    .filter((item) => Number.isInteger(item.fragment) && item.fragment >= 1 && item.fragment <= fragmentCount && item.quote);

  return { found: raw.found === true && answer.length > 0, answer, evidence };
}

/** Saca la respuesta y las citas de un JSON mal formado, sin depender de que se pueda leer entero. */
function rescue(json: string): { found: boolean; answer: string; evidence: { fragment: number; quote: string }[] } | null {
  const answer = /"answer"\s*:\s*"([\s\S]*?)"\s*,\s*"evidence"/.exec(json)?.[1];
  if (answer === undefined) return null;
  // Se deshacen los escapes más comunes: «\n» (salto de línea escrito), «\"» (comilla) y «\\» (barra).
  const clean = (value: string) => value.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const evidence = [...json.matchAll(/"fragment"\s*:\s*(\d+)\s*,\s*"quote"\s*:\s*"([\s\S]*?)"\s*\}/g)].map((m) => ({
    fragment: Number(m[1]),
    quote: clean(m[2]),
  }));
  return { found: /"found"\s*:\s*true/.test(json), answer: clean(answer), evidence };
}
