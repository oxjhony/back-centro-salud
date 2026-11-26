import { Logger } from '@nestjs/common';
import {
  GuideMode,
  GuideSource,
  LanguageModel,
} from '../../modules/study-guide/study-guide';

export interface AzureOpenAiSettings {
  /** URL de la API de respuestas: .../openai/v1/responses (si falta el final, se agrega). */
  endpoint: string;
  apiKey: string;
  /** Nombre del despliegue en Azure, por ejemplo gpt-5-mini. */
  model: string;
  reasoningEffort: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs: number;
}

const RULES = `Eres la guía de estudio del Centro Virtual de Salud Pública de la Universidad de Caldas (Colombia).
Ayudas a estudiantes de ciencias de la salud a entender el material publicado en el portal.

Reglas:
- Usa solo la información de las fuentes numeradas que recibes. No agregues datos de conocimiento general.
- Si las fuentes no alcanzan para responder, dilo con claridad y sugiere qué material revisar.
- Cita las fuentes con su número entre corchetes, por ejemplo [1] o [2].
- Escribe en español de Colombia, con lenguaje claro y cercano, en texto plano: sin Markdown, sin asteriscos ni almohadillas.
- Separa las ideas en párrafos cortos. Para listas, empieza cada línea con un guion.
- Si no recibes fuentes: si el mensaje es un saludo, un agradecimiento o una duda sobre cómo usar la guía, responde con calidez y brevedad e invita a preguntar por un tema de salud pública del portal. Si es una pregunta de contenido, di que no encontraste ese tema en el material publicado y sugiere reformularlo; no la respondas con conocimiento general ni cites fuentes.`;

const TASKS: Record<GuideMode, string> = {
  ask: 'Responde la pregunta del estudiante en dos o tres párrafos cortos.',
  explain:
    'Explica el tema como lo haría un buen profesor: primero la idea central en palabras sencillas, luego por qué importa en salud pública y, si las fuentes lo permiten, un ejemplo aplicado a un territorio.',
  quiz: 'Prepara tres preguntas de repaso de opción múltiple (A, B, C) sobre el tema, basadas solo en las fuentes. Al final, en un bloque titulado «Respuestas», da la letra correcta de cada una con una frase que explique por qué y la fuente.',
};

const LABELS: Record<GuideSource['type'], string> = {
  resources: 'Recurso',
  initiatives: 'Iniciativa',
  courses: 'Curso',
};

/**
 * Adaptador real del modelo de lenguaje: Azure OpenAI (Microsoft Foundry), API de respuestas v1.
 *
 * Nunca lanza: ante cualquier falla devuelve null y la guía responde con los extractos. La clave
 * viaja solo en la cabecera y no aparece en los mensajes del registro.
 */
export class AzureOpenAiModel implements LanguageModel {
  private readonly logger = new Logger('AzureOpenAI');
  private readonly url: string;

  constructor(private readonly settings: AzureOpenAiSettings) {
    this.url = responsesUrl(settings.endpoint);
  }

  async answer(input: {
    question: string;
    mode: GuideMode;
    sources: GuideSource[];
  }): Promise<string | null> {
    const sources = input.sources
      .map(
        (source, i) =>
          `[${i + 1}] ${LABELS[source.type]}: «${source.title}»\n${source.excerpt}`,
      )
      .join('\n\n');

    const body = await postResponses(this.url, this.settings, this.logger, {
      model: this.settings.model,
      instructions: `${RULES}\n\nTarea: ${TASKS[input.mode]}`,
      input: `Fuentes:\n\n${sources || '(ninguna: no hay material publicado que coincida)'}\n\nMensaje del estudiante: ${input.question}`,
      reasoning: { effort: this.settings.reasoningEffort },
      max_output_tokens: 2000,
      store: false,
    });
    return body === null ? null : extractText(body);
  }
}

export function responsesUrl(endpoint: string): string {
  const base = endpoint.replace(/\/+$/, '');
  return base.endsWith('/responses') ? base : `${base}/responses`;
}

/**
 * Llamada a la API de respuestas. Nunca lanza: ante cualquier falla registra un aviso sin la clave
 * y devuelve null, para que quien llama siga sin la IA.
 */
export async function postResponses(
  url: string,
  settings: Pick<AzureOpenAiSettings, 'apiKey' | 'timeoutMs'>,
  logger: Logger,
  payload: Record<string, unknown>,
  timeoutMs = settings.timeoutMs,
): Promise<unknown | null> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'api-key': settings.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = (error as Error)?.name === 'TimeoutError';
    logger.warn(
      timedOut
        ? `Sin respuesta en ${timeoutMs} ms.`
        : 'No fue posible conectar.',
    );
    return null;
  }

  if (!response.ok) {
    const code = await response
      .json()
      .then((body: { error?: { code?: unknown } }) =>
        String(body?.error?.code ?? ''),
      )
      .catch(() => '');
    logger.warn(
      `Respondió HTTP ${response.status}${code ? ` (${code.replace(/[^\w.-]/g, '')})` : ''}.`,
    );
    return null;
  }

  try {
    return await response.json();
  } catch {
    logger.warn('La respuesta no es JSON.');
    return null;
  }
}

/** Texto de la respuesta: los bloques output_text de los mensajes, sin el razonamiento. */
export function extractText(body: unknown): string | null {
  const output = (body as { output?: unknown })?.output;
  if (!Array.isArray(output)) return null;

  const text = output
    .filter((item) => item?.type === 'message' && Array.isArray(item.content))
    .flatMap((item) => item.content)
    .filter(
      (part) => part?.type === 'output_text' && typeof part.text === 'string',
    )
    .map((part) => part.text as string)
    .join('\n')
    .trim();
  return text || null;
}
