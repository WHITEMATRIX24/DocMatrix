/**
 * Scan tracked, staged, or working-tree files for exposed secrets or forbidden files
 * without ever printing secret values, tokens, or password-bearing URLs.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf',
  '.woff', '.woff2', '.ttf', '.eot', '.lock', '.zip', '.gz', '.mp4', '.webm',
]);

const SENSITIVE_EXTENSIONS = [
  '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.sql.enc',
];

const ALLOW_ENV_FILES = new Set(['.env.example', '.env.template']);
const ALLOW_ASSIGNMENT_FILES = new Set([
  'backend/src/common/config/jwt.config.ts',
  'backend/src/auth/jwt-startup.spec.ts',
]);

const SAFE_URL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  'host',
  '...',
  'db.internal',
  'db.example.internal',
  'db-staging.example.internal',
  'db-prod.example.internal',
  'redis.internal',
  'redis.example.internal',
  'redis-staging.example.internal',
  'redis-prod.example.internal',
  'mail.docmatrix.example',
  'mail.example.test',
  'storage.internal',
  'example.test',
  'api.docmatrix.example',
  'ep-cool-123-pooler.ap-south-1.aws.neon.tech',
  'ep-host.neon.tech',
]);

const SAFE_URL_PASSWORDS = new Set(['password', 'pass', 'username', 'build', 'postgres', 'synthetic', 'test', '***']);
const SYNTHETIC_AWS_KEY_RE = /^(?:AKIABACKUPIDENTITY01|AKIAPRIMRARYIDENTITY|AKIA.*(?:EXAMPLE|TEST|SYNTHETIC))$/;
const SYNTHETIC_SECRET_RE = /^(?:replace[-_]|docmatrix[-_]dev|docmatrix_jwt_development_secret_key_2026|staging[-_]test|synthetic|example|placeholder|test[-_]|dummy|changeme|change[-_]|your[-_]|strong[-_]|random[-_]|minimum[-_]|generated[-_]|<.*>)/i;

const PRIVATE_KEY_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g;
const AWS_ACCESS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const NEON_PASS_RE = /\bnpg_[A-Za-z0-9_-]{8,}\b/g;
const GITHUB_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}\b/g;
const PROVIDER_TOKEN_RE = /\b(?:re_[A-Za-z0-9_]{16,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9A-Za-z-]{10,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sk-proj-[A-Za-z0-9_-]{20,})\b/g;
const CREDENTIAL_URL_RE = /\b(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?|mysql|amqps?|smtps?):\/\/([^\s"'`<>@:/]+):([^\s"'`<>@]+)@([^\s"'`<>/?#:]+)/gi;
const SECRET_ASSIGN_RE = /\b(?:JWT_SECRET|AUTH_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY|AWS_SECRET_ACCESS_KEY|BACKUP_AWS_SECRET_ACCESS_KEY|PASSWORD_RESET_DELIVERY_KEY|ACCOUNT_EMAIL_DELIVERY_KEY|AUDIT_LOG_API_KEY|ALERT_WEBHOOK_API_KEY|SMTP_PASS|SMTP_PASSWORD)\s*[:=]\s*["']?([A-Za-z0-9+/=_-]{24,})["']?/g;

const SAFE_ENV_EXAMPLE_RE = /\.env(?:\.[A-Za-z0-9_-]+)?\.(?:example|template)$/;

export function isSensitivePath(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  const name = basename(norm);
  if (ALLOW_ENV_FILES.has(name) || SAFE_ENV_EXAMPLE_RE.test(name)) {
    return false;
  }
  if (name === '.env' || name.startsWith('.env.')) return true;
  if (name.endsWith('.credentials.json') || SENSITIVE_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return true;
  }
  return false;
}

export function scanText(relPath, text) {
  const norm = relPath.replace(/\\/g, '/');
  const findings = [];
  const allowPlaceholders =
    SAFE_ENV_EXAMPLE_RE.test(norm) ||
    ALLOW_ASSIGNMENT_FILES.has(norm);

  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const lineno = idx + 1;
    for (const [rule, re] of [
      ['PRIVATE_KEY', PRIVATE_KEY_RE],
      ['NEON_PASSWORD', NEON_PASS_RE],
      ['GITHUB_TOKEN', GITHUB_TOKEN_RE],
      ['PROVIDER_API_KEY', PROVIDER_TOKEN_RE],
    ]) {
      re.lastIndex = 0;
      if (re.test(line)) findings.push(`${norm}:${lineno} [${rule}]`);
    }

    AWS_ACCESS_KEY_RE.lastIndex = 0;
    let awsMatch;
    while ((awsMatch = AWS_ACCESS_KEY_RE.exec(line)) !== null) {
      if (!SYNTHETIC_AWS_KEY_RE.test(awsMatch[0])) {
        findings.push(`${norm}:${lineno} [AWS_ACCESS_KEY]`);
      }
    }

    CREDENTIAL_URL_RE.lastIndex = 0;
    let urlMatch;
    while ((urlMatch = CREDENTIAL_URL_RE.exec(line)) !== null) {
      const password = urlMatch[2];
      const rawHost = urlMatch[3].toLowerCase();
      const host = norm === '.gitleaks.toml' ? rawHost.replace(/\\\./g, '.') : rawHost;
      if (SAFE_URL_HOSTS.has(host) || SAFE_URL_PASSWORDS.has(password.toLowerCase())) continue;
      if (/synthetic/i.test(line) || host.endsWith('.example.test') || host.endsWith('.example.internal')) continue;
      findings.push(`${norm}:${lineno} [CREDENTIAL_URL:${host}]`);
    }

    if (!allowPlaceholders) {
      SECRET_ASSIGN_RE.lastIndex = 0;
      let assignMatch;
      while ((assignMatch = SECRET_ASSIGN_RE.exec(line)) !== null) {
        if (!SYNTHETIC_SECRET_RE.test(assignMatch[1])) {
          findings.push(`${norm}:${lineno} [SECRET_ASSIGNMENT]`);
        }
      }
    }
  });

  return findings;
}

function shouldSkipExt(relPath) {
  const lower = relPath.toLowerCase();
  for (const ext of SKIP_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function runScan({ staged = false } = {}) {
  const gitArgs = staged
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACM', '-z']
    : ['ls-files', '-z'];
  const raw = execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  const names = raw.split('\0').filter(Boolean);
  const violations = [];

  for (const relPath of names) {
    if (isSensitivePath(relPath)) {
      violations.push(`${relPath} [FORBIDDEN_SENSITIVE_FILE]`);
      continue;
    }
    if (shouldSkipExt(relPath)) continue;
    let content = '';
    if (staged) {
      content = execFileSync('git', ['show', `:${relPath}`], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    } else {
      if (!existsSync(relPath) || !statSync(relPath).isFile()) continue;
      content = readFileSync(relPath, 'utf8');
    }
    violations.push(...scanText(relPath, content));
  }

  return { scannedFiles: names.length, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const staged = process.argv.includes('--staged');
  const result = runScan({ staged });
  if (result.violations.length > 0) {
    console.error('Credential scan rejected these redacted locations:\n' + result.violations.join('\n'));
    process.exit(1);
  }
  console.log(`${staged ? 'Staged' : 'Tracked-file'} credential scan passed (${result.scannedFiles} files checked).`);
}
