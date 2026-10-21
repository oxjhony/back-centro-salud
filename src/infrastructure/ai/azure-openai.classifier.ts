import { Logger } from '@nestjs/common';
import {
  ClassifierInput,
  ClassifierOutput,
  MaterialClassifier,
} from '../../modules/materials/materials';
import {
  AzureOpenAiSettings,
  extractText,
  postResponses,
  responsesUrl,
} from './azure-openai.model';

const INSTRUCTIONS = `Eres bibliotecólogo de la Facultad de Ciencias para la Salud de la Universidad de Caldas.
Clasificas el material de un aula de Moodle para que los estudiantes lo encuentren por tema, tipo y unidad.

Recibes cada elemento con su nombre, la sección de Moodle donde está, el tipo de actividad y el formato del archivo.
Las secciones del aula están desordenadas y mal nombradas («Topic 3», «INGENIERÍA TEMA 11» antes de «TEMA 6»):
no copies su numeración.

Tareas:
1. Organiza el curso en 4 o 5 unidades temáticas, en orden pedagógico, con nombres cortos y claros.
   La unidad 1 es la introducción del curso. Cada unidad reúne temas afines: por ejemplo, todos los
   sistemas del cuerpo humano van juntos en una sola unidad de anatomía y fisiología. Ninguna unidad
   tiene un solo elemento.
2. Para cada elemento elige:
   - theme: el tema MÁS ESPECÍFICO de la lista, exactamente como está escrito. «Sistema Nervioso» va en
     «Sistema nervioso», no en «Anatomía y fisiología»; ese tema general es solo para material que cubre
     varios sistemas. Usa «General del curso» solo para foros, el programa o evaluaciones de todo el curso.
   - type: un tipo de material de la lista dada. Si el elemento trae «tipo por regla», usa ese.
   - unit: el número de la unidad a la que pertenece.
   - keywords: de 2 a 5 palabras clave en minúsculas que un estudiante usaría para buscarlo, con sinónimos
     o siglas útiles (por ejemplo «ecg», «electrocardiograma»). Corrige errores de escritura del nombre.
   - confidence: de 0 a 1. Alta (0.9 o más) si el nombre dice claramente el tema. Baja (0.4 a 0.7) si el
     nombre no lo dice y lo deduces por la sección o por los elementos vecinos, como «Taller - Viernes 27 de Marzo».
   - reason: una frase corta, en español, que explique la decisión.
3. Solo ves los nombres, no el contenido de los archivos: no inventes detalles del contenido.`;

/**
 * Clasificador real: Azure OpenAI con salida estructurada. El esquema cierra las listas de temas y
 * tipos, así el modelo solo puede elegir términos que ya existen en la taxonomía.
 */
export class AzureOpenAiClassifier implements MaterialClassifier {
  private readonly logger = new Logger('AzureOpenAI');
  private readonly url: string;

  constructor(private readonly settings: AzureOpenAiSettings) {
    this.url = responsesUrl(settings.endpoint);
  }

  async classify(input: ClassifierInput): Promise<ClassifierOutput | null> {
    const elements = input.elements
      .map(
        (e) =>
          `- cmid ${e.cmid} | «${e.name}» | sección «${e.sectionName}» | actividad ${e.moduleType}` +
          (e.format ? ` | archivo ${e.format}` : '') +
          (e.ruleType ? ` | tipo por regla: ${e.ruleType}` : ''),
      )
      .join('\n');

    const body = await postResponses(
      this.url,
      this.settings,
      this.logger,
      {
        model: this.settings.model,
        instructions: INSTRUCTIONS,
        input: `Curso: ${input.courseName}\n\nElementos del aula:\n${elements}`,
        reasoning: { effort: 'low' },
        max_output_tokens: 16000,
        store: false,
        text: {
          format: {
            type: 'json_schema',
            name: 'clasificacion',
            strict: true,
            schema: schema(input),
          },
        },
      },
      // Clasificar un aula entera toma más que una respuesta de la guía.
      Math.max(this.settings.timeoutMs, 180_000),
    );
    if (body === null) return null;

    const text = extractText(body);
    try {
      const parsed = JSON.parse(text ?? '') as ClassifierOutput;
      return Array.isArray(parsed.items) && Array.isArray(parsed.units)
        ? parsed
        : null;
    } catch {
      this.logger.warn('La clasificación no llegó en el formato esperado.');
      return null;
    }
  }
}

function schema(input: ClassifierInput) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['units', 'items'],
    properties: {
      units: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['number', 'name'],
          properties: { number: { type: 'integer' }, name: { type: 'string' } },
        },
      },
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'cmid',
            'theme',
            'type',
            'unit',
            'keywords',
            'confidence',
            'reason',
          ],
          properties: {
            cmid: { type: 'integer' },
            theme: { type: 'string', enum: input.themes },
            type: { type: 'string', enum: [...input.types] },
            unit: { type: 'integer' },
            keywords: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'number' },
            reason: { type: 'string' },
          },
        },
      },
    },
  };
}
