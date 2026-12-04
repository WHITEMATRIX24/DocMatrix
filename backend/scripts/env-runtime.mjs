// Shared ESM runtime bridge for backend CLI scripts.
// Executes the single-source TypeScript policy directly on Node 22.18+/24+ and
// falls back to compiled dist/ on older runtimes without duplicating logic.
async function loadDatabaseEnvModule() {
  try {
    return await import('../src/common/config/database-env.config.ts');
  } catch {
    return await import('../dist/common/config/database-env.config.js');
  }
}

async function loadCloudPrivilegeModule() {
  try {
    return await import('../src/common/config/cloud-privilege.config.ts');
  } catch {
    return await import('../dist/common/config/cloud-privilege.config.js');
  }
}

async function loadAdminDebugModule() {
  try {
    return await import('../src/common/config/admin-debug-security.config.ts');
  } catch {
    return await import('../dist/common/config/admin-debug-security.config.js');
  }
}

async function loadRuntimeSecurityModule() {
  try {
    return await import('../src/common/config/runtime-security.config.ts');
  } catch {
    return await import('../dist/common/config/runtime-security.config.js');
  }
}

export const dbEnvModule = await loadDatabaseEnvModule();
export const cloudPrivilegeModule = await loadCloudPrivilegeModule();
export const adminDebugModule = await loadAdminDebugModule();
export const runtimeSecurityModule = await loadRuntimeSecurityModule();

export async function prepareScriptEnvironment({
  requireDbUrl = true,
  forbidProduction = false,
  requireConfirmFlag = false,
  confirmFlag = '--confirm-production',
  confirmEnvVar = 'CONFIRM_PRODUCTION_OPERATION',
  allowLoopbackOnly = false,
  logTarget = false,
} = {}) {
  const { loadEnvironmentFiles, assertDatabaseEnvironmentIsolation } = dbEnvModule;
  loadEnvironmentFiles(process.env);
  const report = assertDatabaseEnvironmentIsolation(process.env, {
    requireUrl: requireDbUrl,
  });

  if (forbidProduction && report.environment === 'production') {
    throw new Error('Refusing to run non-production script in production environment.');
  }

  if (
    allowLoopbackOnly &&
    process.env.DATABASE_URL?.trim() &&
    !report.isLoopback &&
    process.env.ALLOW_NONLOCAL_SCRIPT !== 'true'
  ) {
    throw new Error(
      `Refusing non-local database target (${report.targetSafe}) for localhost-only script.`,
    );
  }

  if (requireConfirmFlag && report.environment === 'production') {
    const confirmed =
      process.argv.includes(confirmFlag) || process.env[confirmEnvVar] === 'true';
    if (!confirmed) {
      throw new Error(
        `Refusing production operation without explicit ${confirmFlag} flag or ${confirmEnvVar}=true.`,
      );
    }
  }

  if (logTarget) {
    console.error(
      `[db-env] environment=${report.environment} databaseEnv=${report.declaredDatabaseEnv || 'unset'} target=${report.targetSafe || 'unconfigured'}`,
    );
  }

  return report;
}
