// Read-only, explicitly targeted deployment checks. No user credentials or clinical data.
const target = new URL(process.env.SECURITY_SMOKE_API_URL || '');
if (target.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(target.hostname)) throw new Error('HTTPS deployment URL required.');
const checks = [];
for (const [path, status] of [['/health/ready', 200], ['/auth/me', 401], ['/patients', 401], ['/admin/clinics', 401]]) {
  const result = await fetch(new URL(path, target), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  checks.push({ path, passed: result.status === status });
  if (path === '/health/ready') for (const header of ['x-content-type-options', 'content-security-policy', 'cache-control']) checks.push({ header, passed: !!result.headers.get(header) });
}
const cors = await fetch(new URL('/auth/me', target), { headers: { Origin: 'https://untrusted.invalid' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
checks.push({ check: 'untrusted CORS origin denied', passed: !cors.headers.get('access-control-allow-origin') });
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), checks }, null, 2));
if (checks.some(check => !check.passed)) process.exitCode = 1;
