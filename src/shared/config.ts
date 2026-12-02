import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';

loadDotenv({ quiet: true });

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  port: number;
  production: boolean;
  /** Documentacion OpenAPI en /docs. Por defecto, encendida salvo en produccion (SWAGGER_ENABLED la fuerza). */
  docs: boolean;
  databaseUrl: string;
  frontendOrigins: string[];
  session: { secret: string; ttlSeconds: number };
  identity: { provider: 'local'; localPassword: string };
  moodle: { baseUrl: string; token: string; timeoutMs: number };
  /** Archivos de los recursos. En desarrollo, una carpeta local; en produccion, almacenamiento de objetos. */
  storage: { dir: string; maxUploadBytes: number };
  /** Guia de estudio y clasificador (Amazon Bedrock). Sin configurar: extractos y solo reglas. */
  ai: { region: string; profile: string; guideModelId: string; classifierModelId: string; timeoutMs: number } | null;
  /** Chat con documentos (Amazon Bedrock). Sin RAG_KNOWLEDGE_BASE_ID, la funcion queda apagada. */
  rag: {
    region: string;
    profile: string;
    knowledgeBaseId: string;
    modelId: string;
    /** Puntaje minimo (0 a 1) para considerar que un fragmento se parece a la pregunta. */
    minScore: number;
    timeoutMs: number;
    /** Carpeta local con los documentos (RAG_LOCAL_DIR); se lee antes que S3. */
    localDir: string;
  } | null;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}. Revisa el archivo .env (ver .env.example).`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const provider = env.IDENTITY_PROVIDER?.trim() || 'local';
  if (provider !== 'local') {
    throw new Error(`IDENTITY_PROVIDER="${provider}" no tiene adaptador. Disponible: local.`);
  }

  return {
    port: Number(env.PORT) || 3000,
    production: env.NODE_ENV === 'production',
    docs: env.SWAGGER_ENABLED?.trim() ? env.SWAGGER_ENABLED.trim() === 'true' : env.NODE_ENV !== 'production',
    databaseUrl: required(env, 'DATABASE_URL'),
    frontendOrigins: (env.FRONTEND_ORIGIN || 'http://localhost:4200').split(',').map((o) => o.trim()),
    session: {
      secret: required(env, 'SESSION_SECRET'),
      ttlSeconds: (Number(env.SESSION_TTL_HOURS) || 8) * 3600,
    },
    identity: { provider, localPassword: env.LOCAL_IDENTITY_PASSWORD ?? '' },
    moodle: {
      baseUrl: (env.MOODLE_BASE_URL || 'http://127.0.0.1:8090').replace(/\/+$/, ''),
      token: env.MOODLE_WS_TOKEN ?? '',
      timeoutMs: Number(env.MOODLE_TIMEOUT_MS) || 5000,
    },
    storage: {
      dir: resolve(env.STORAGE_DIR?.trim() || 'storage'),
      maxUploadBytes: Math.floor((Number(env.RESOURCE_MAX_MB) || 20) * 1024 * 1024),
    },
    ai: loadAi(env),
    rag: loadRag(env),
  };
}

function loadAi(env: NodeJS.ProcessEnv): AppConfig['ai'] {
  // Comparte la cuenta y la region con el chat: si el chat esta configurado, esto tambien.
  const guide = env.AI_GUIDE_MODEL_ID?.trim();
  const classifier = env.AI_CLASSIFIER_MODEL_ID?.trim();
  if (!guide && !classifier && !env.RAG_KNOWLEDGE_BASE_ID?.trim()) return null;

  return {
    region: env.RAG_AWS_REGION?.trim() || env.AWS_REGION?.trim() || 'us-east-2',
    profile: env.RAG_AWS_PROFILE?.trim() ?? '',
    // Nova Pro se cine mejor a las fuentes; Nova 2 Lite clasifica mejor y mas rapido.
    guideModelId: guide || 'us.amazon.nova-pro-v1:0',
    classifierModelId: classifier || 'us.amazon.nova-2-lite-v1:0',
    timeoutMs: Number(env.AI_TIMEOUT_MS) || 30000,
  };
}

function loadRag(env: NodeJS.ProcessEnv): AppConfig['rag'] {
  const knowledgeBaseId = env.RAG_KNOWLEDGE_BASE_ID?.trim();
  if (!knowledgeBaseId) return null;

  return {
    region: env.RAG_AWS_REGION?.trim() || env.AWS_REGION?.trim() || 'us-east-2',
    profile: env.RAG_AWS_PROFILE?.trim() ?? '',
    knowledgeBaseId,
    modelId: env.RAG_MODEL_ID?.trim() || 'us.amazon.nova-lite-v1:0',
    minScore: Number(env.RAG_MIN_SCORE) || 0.58,
    timeoutMs: Number(env.RAG_TIMEOUT_MS) || 30000,
    localDir: resolve(env.RAG_LOCAL_DIR?.trim() || '../DOCUMENTOS_RAG'),
  };
}
