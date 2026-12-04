// Environment-locked Prisma CLI wrapper preventing cross-environment migrations or resets.
import { spawn } from 'node:child_process';
import { prepareScriptEnvironment, dbEnvModule } from './env-runtime.mjs';

const subcommand = process.argv[2];
const extraArgs = process.argv.slice(3);

const COMMANDS = {
  'migrate:dev': {
    env: 'development',
    prismaArgs: ['migrate', 'dev'],
    forbidProduction: true,
    allowRemotePrompt: false,
  },
  'migrate:staging': {
    env: 'staging',
    prismaArgs: ['migrate', 'deploy'],
    forbidProduction: true,
  },
  'migrate:prod': {
    env: 'production',
    prismaArgs: ['migrate', 'deploy'],
    requireProductionConfirm: true,
  },
  'migrate:status': {
    env: null,
    prismaArgs: ['migrate', 'status'],
  },
  'reset:dev': {
    env: 'development',
    prismaArgs: ['migrate', 'reset'],
    forbidProduction: true,
    loopbackOnly: true,
  },
};

const spec = COMMANDS[subcommand];
if (!spec) {
  console.error(
    `Usage: node scripts/db-env-exec.mjs <${Object.keys(COMMANDS).join('|')}> [extra prisma args]`,
  );
  process.exit(1);
}

if (spec.env) {
  if (process.env.NODE_ENV && process.env.NODE_ENV !== spec.env) {
    throw new Error(
      `Command "${subcommand}" requires NODE_ENV="${spec.env}" (received "${process.env.NODE_ENV}").`,
    );
  }
  if (process.env.APP_ENV && process.env.APP_ENV !== spec.env) {
    throw new Error(
      `Command "${subcommand}" requires APP_ENV="${spec.env}" (received "${process.env.APP_ENV}").`,
    );
  }
  process.env.NODE_ENV = spec.env;
  process.env.APP_ENV = spec.env;
}

if (subcommand === 'migrate:prod') {
  const confirmed =
    extraArgs.includes('--confirm-production-migration') ||
    process.env.CONFIRM_PRODUCTION_MIGRATION === 'true';
  if (!confirmed) {
    throw new Error(
      'Refusing production database migration without --confirm-production-migration or CONFIRM_PRODUCTION_MIGRATION=true.',
    );
  }
  const report = await prepareScriptEnvironment({ requireDbUrl: true, logTarget: true });
  if (report.declaredDatabaseEnv !== 'production') {
    throw new Error(
      'Production migrations require explicit DATABASE_ENV=production matching production credentials.',
    );
  }
} else if (subcommand === 'reset:dev') {
  const runtimeEnv = dbEnvModule.resolveRuntimeEnvironment(process.env);
  if (runtimeEnv !== 'development' && runtimeEnv !== 'test') {
    throw new Error(`db:reset:dev is forbidden in "${runtimeEnv}" environment.`);
  }
  await prepareScriptEnvironment({
    requireDbUrl: true,
    forbidProduction: true,
    allowLoopbackOnly: true,
    logTarget: true,
  });
} else {
  await prepareScriptEnvironment({
    requireDbUrl: true,
    forbidProduction: Boolean(spec.forbidProduction),
    logTarget: true,
  });
}

const forwardedArgs = extraArgs.filter((arg) => arg !== '--confirm-production-migration');
const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(
    process.execPath,
    ['node_modules/prisma/build/index.js', ...spec.prismaArgs, ...forwardedArgs],
    {
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  child.once('error', reject);
  child.once('exit', (code) => resolve(code ?? 1));
});

process.exit(exitCode);
