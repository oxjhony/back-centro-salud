import { DataSource } from 'typeorm';
import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { MulterModule } from '@nestjs/platform-express';
import { DatabaseModule } from './infrastructure/database/database.module';
import { PgCourseRepository } from './infrastructure/database/repositories/pg-course.repository';
import { PgEditorialStore } from './infrastructure/database/repositories/pg-editorial.store';
import { PgInitiativeRepository } from './infrastructure/database/repositories/pg-initiative.repository';
import { PgNotificationStore } from './infrastructure/database/repositories/pg-notification.store';
import { PgAuditLog, PgIntegrationLog } from './infrastructure/database/repositories/pg-operation-logs';
import { PgResourceRepository } from './infrastructure/database/repositories/pg-resource.repository';
import { PgSearchIndex } from './infrastructure/database/repositories/pg-search.index';
import { PgMaterialRepository } from './infrastructure/database/repositories/pg-materials';
import { PgStudyMaterial } from './infrastructure/database/repositories/pg-study-material';
import { PgTaxonomyRepository } from './infrastructure/database/repositories/pg-taxonomy.repository';
import { PgUserRepository } from './infrastructure/database/repositories/pg-user.repository';
import { BULK_ACCOUNTS } from './infrastructure/identity/bulk-accounts';
import { CredentialIdentityProvider } from './infrastructure/identity/credential-identity.provider';
import { DEV_ACCOUNTS } from './infrastructure/identity/dev-accounts';
import { LocalIdentityProvider } from './infrastructure/identity/local-identity.provider';
import { MoodleWsGateway } from './infrastructure/moodle/moodle-ws.gateway';
import { LocalFileStorage } from './infrastructure/storage/local-file.storage';
import { CoursesService } from './modules/courses/application/courses.service';
import { LmsLinkService } from './modules/courses/application/lms-link.service';
import { COURSE_REPOSITORY, MOODLE_GATEWAY } from './modules/courses/application/ports';
import {
  CoursesController,
  MoodleAdminController,
  PublicCoursesController,
} from './modules/courses/http/courses.controller';
import { EditorialService } from './modules/editorial/application/editorial.service';
import { EDITORIAL_STORE } from './modules/editorial/application/ports';
import { EditorialController } from './modules/editorial/http/editorial.controller';
import { AuthService } from './modules/identity/application/auth.service';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from './modules/identity/application/ports';
import { ProfileService } from './modules/identity/application/profile.service';
import { UsersAdminService } from './modules/identity/application/users-admin.service';
import { AccessGuard } from './modules/identity/http/access';
import { AuthController, ProfileController } from './modules/identity/http/auth.controller';
import { UsersAdminController } from './modules/identity/http/users-admin.controller';
import { INITIATIVE_REPOSITORY, InitiativesService } from './modules/initiatives/application/initiatives.service';
import {
  InitiativesController,
  PublicInitiativesController,
} from './modules/initiatives/http/initiatives.controller';
import {
  NOTIFICATION_STORE,
  NotificationsController,
  NotificationsService,
} from './modules/notifications/notifications';
import { HealthController, OperationsAdminController } from './modules/operations/operations.controller';
import { AUDIT_LOG, INTEGRATION_LOG } from './modules/operations/ports';
import { FILE_STORAGE, RESOURCE_REPOSITORY } from './modules/resources/application/ports';
import { ResourcesService } from './modules/resources/application/resources.service';
import { PublicResourcesController, ResourcesController } from './modules/resources/http/resources.controller';
import { BedrockClassifier } from './infrastructure/ai/bedrock-classifier';
import { BedrockLanguageModel } from './infrastructure/ai/bedrock-guide';
import { BedrockDocumentAnswerer, BedrockDocumentSearch } from './infrastructure/ai/bedrock-documents';
import {
  MATERIAL_CLASSIFIER,
  MATERIAL_REPOSITORY,
  MATERIAL_SOURCE,
  MaterialsController,
  MaterialsService,
  NoMaterialClassifier,
} from './modules/materials/materials';
import { MoodleSnapshotSource } from './modules/materials/moodle-snapshot.source';
import {
  DOCUMENT_ANSWERER,
  DOCUMENT_SEARCH,
  DocumentChatController,
  DocumentChatService,
} from './modules/document-chat/document-chat';
import { SEARCH_INDEX, SearchController } from './modules/search/search';
import {
  LANGUAGE_MODEL,
  NoLanguageModel,
  STUDY_MATERIAL,
  StudyGuideController,
  StudyGuideService,
} from './modules/study-guide/study-guide';
import { TAXONOMY_REPOSITORY, TaxonomyService } from './modules/taxonomy/application/taxonomy.service';
import { CatalogsController, TaxonomyAdminController } from './modules/taxonomy/http/taxonomy.controller';
import { APP_CONFIG, AppConfig, loadConfig } from './shared/config';
import { DomainErrorFilter } from './shared/errors';

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
  exports: [APP_CONFIG],
})
class ConfigModule {}

/**
 * Monolito modular. Este archivo es el unico lugar donde un puerto se une con su adaptador:
 * cambiar de proveedor de identidad, de LMS, de almacenamiento o de base de datos se resuelve
 * aqui, sin tocar los casos de uso ni el dominio.
 */
@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    JwtModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        secret: config.session.secret,
        signOptions: { expiresIn: config.session.ttlSeconds },
      }),
    }),
    // Los archivos se leen en memoria con un tope: lo que lo supera se rechaza con 413 antes de procesarlo.
    MulterModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({ limits: { fileSize: config.storage.maxUploadBytes, files: 1 } }),
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    ProfileController,
    NotificationsController,
    UsersAdminController,
    CatalogsController,
    TaxonomyAdminController,
    EditorialController,
    InitiativesController,
    PublicInitiativesController,
    ResourcesController,
    PublicResourcesController,
    CoursesController,
    PublicCoursesController,
    MoodleAdminController,
    SearchController,
    StudyGuideController,
    DocumentChatController,
    MaterialsController,
    OperationsAdminController,
  ],
  providers: [
    // Casos de uso
    AuthService,
    ProfileService,
    UsersAdminService,
    NotificationsService,
    TaxonomyService,
    EditorialService,
    InitiativesService,
    ResourcesService,
    CoursesService,
    LmsLinkService,
    StudyGuideService,
    {
      provide: DocumentChatService,
      inject: [DOCUMENT_SEARCH, DOCUMENT_ANSWERER, APP_CONFIG],
      useFactory: (search, answerer, config: AppConfig) =>
        new DocumentChatService(search, answerer, config.rag?.minScore ?? 0.6),
    },
    MaterialsService,

    // Adaptadores de persistencia
    { provide: USER_REPOSITORY, useClass: PgUserRepository },
    { provide: TAXONOMY_REPOSITORY, useClass: PgTaxonomyRepository },
    { provide: EDITORIAL_STORE, useClass: PgEditorialStore },
    { provide: NOTIFICATION_STORE, useClass: PgNotificationStore },
    { provide: INITIATIVE_REPOSITORY, useClass: PgInitiativeRepository },
    { provide: RESOURCE_REPOSITORY, useClass: PgResourceRepository },
    { provide: COURSE_REPOSITORY, useClass: PgCourseRepository },
    { provide: SEARCH_INDEX, useClass: PgSearchIndex },
    { provide: STUDY_MATERIAL, useClass: PgStudyMaterial },
    { provide: MATERIAL_REPOSITORY, useClass: PgMaterialRepository },
    { provide: AUDIT_LOG, useClass: PgAuditLog },
    { provide: INTEGRATION_LOG, useClass: PgIntegrationLog },

    // Adaptadores de sistemas externos
    {
      provide: IDENTITY_PROVIDER,
      inject: [APP_CONFIG, DataSource],
      useFactory: (config: AppConfig, dataSource: DataSource) =>
        new CredentialIdentityProvider(
          dataSource,
          new LocalIdentityProvider([...DEV_ACCOUNTS, ...BULK_ACCOUNTS], config.identity.localPassword),
        ),
    },
    {
      provide: MOODLE_GATEWAY,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new MoodleWsGateway(config.moodle.baseUrl, config.moodle.token, config.moodle.timeoutMs),
    },
    // Bedrock redacta las respuestas de la guia; sin configurarlo, responde con los extractos.
    {
      provide: LANGUAGE_MODEL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (
        config.ai ? new BedrockLanguageModel({ ...config.ai, modelId: config.ai.guideModelId }) : new NoLanguageModel()),
    },
    // Chat con documentos: Bedrock (base de conocimiento + Nova). Sin configurar, responde que no esta disponible.
    {
      provide: DOCUMENT_SEARCH,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.rag
          ? new BedrockDocumentSearch(config.rag)
          : { retrieve: () => Promise.reject(new Error('RAG sin configurar')), load: async () => null },
    },
    {
      provide: DOCUMENT_ANSWERER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.rag ? new BedrockDocumentAnswerer(config.rag) : { answer: async () => null },
    },
    // La misma IA propone la clasificación del material; sin ella, solo se aplican las reglas.
    {
      provide: MATERIAL_CLASSIFIER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => (
        config.ai ? new BedrockClassifier({ ...config.ai, modelId: config.ai.classifierModelId }) : new NoMaterialClassifier()),
    },
    // Copia del aula analizada en la semana 7, mientras no haya acceso al Moodle institucional.
    { provide: MATERIAL_SOURCE, useClass: MoodleSnapshotSource },
    {
      provide: FILE_STORAGE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new LocalFileStorage(config.storage.dir),
    },

    // Transversales: toda ruta pasa por el control de acceso y por el traductor de errores de dominio.
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_FILTER, useClass: DomainErrorFilter },
  ],
})
export class AppModule {}
