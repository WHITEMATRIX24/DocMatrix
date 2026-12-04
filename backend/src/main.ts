import {
  assertDatabaseEnvironmentIsolation,
  loadEnvironmentFiles,
} from './common/config/database-env.config.js';
import { validateProductionSecurity } from './common/config/production-security.config.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { getCorsOptions } from './common/config/cors.config.js';
import {
  createProductionHttpsMiddleware,
  formatHstsHeader,
  resolveHstsOptions,
  resolveTrustProxySetting,
} from './common/config/https-enforcement.config.js';
import { getJwtSecret } from './common/config/jwt.config.js';
import { shouldEnableSwagger } from './common/config/admin-debug-security.config.js';

async function bootstrap() {
  // Load only environment-matched local env files (never .env* in production/test)
  const envLoad = loadEnvironmentFiles(process.env);
  const dbIsolation = assertDatabaseEnvironmentIsolation(process.env, {
    requireUrl: true,
  });
  for (const warning of dbIsolation.warnings) {
    Logger.warn(warning, 'DatabaseEnvironment');
  }
  if (envLoad.environment === 'production' && envLoad.skippedEnvFiles.length > 0) {
    Logger.warn(
      'Ignored local .env file(s) in production mode; only explicit runtime environment variables are accepted.',
      'DatabaseEnvironment',
    );
  }

  // Validate JWT Secret at startup before accepting traffic
  getJwtSecret();
  validateProductionSecurity();

  // Import modules only after local environment loading and signing-key validation.
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '2mb' });
  app.enableShutdownHooks();

  // Configure Trusted Proxy explicitly (Prevent header spoofing and respect reverse proxies)
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set(
    'trust proxy',
    resolveTrustProxySetting(process.env.TRUSTED_PROXIES, process.env.NODE_ENV),
  );

  // Enforce HTTPS on all production traffic before any security headers, auth, or body parsing.
  app.use(createProductionHttpsMiddleware());

  app.use((_req: any, res: any, next: any) => { res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Pragma', 'no-cache'); next(); });

  const hstsOptions = resolveHstsOptions();
  if (hstsOptions) {
    const hstsHeader = formatHstsHeader(hstsOptions);
    app.use((req: any, res: any, next: any) => {
      if (req.secure) {
        res.setHeader('Strict-Transport-Security', hstsHeader);
      }
      next();
    });
  }

  // Modern security headers via Helmet
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: ["'self'", 'https:'],
          fontSrc: ["'self'", 'data:', 'https:', 'https://fonts.gstatic.com'],
          objectSrc: ["'none'"],
          mediaSrc: ["'self'"],
          frameSrc: ["'self'"],
          ...(process.env.NODE_ENV === 'production' ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: { action: 'sameorigin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      xContentTypeOptions: true,
      hsts: false,
    }),
  );

  // Secure, explicit origin allowlist CORS
  app.enableCors(getCorsOptions());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  if (shouldEnableSwagger(process.env)) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('DocMatrix Clinic API')
      .setDescription('Live OpenAPI contract generated from DocMatrix controllers and DTOs.')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api-docs', app, document, {
      jsonDocumentUrl: 'api-docs-json',
    });
  }

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  console.log(
    process.env.NODE_ENV === 'production'
      ? `DocMatrix Backend listening on port ${port} (HTTPS enforced)`
      : `DocMatrix Backend running on http://localhost:${port}`,
  );
}
await bootstrap();
