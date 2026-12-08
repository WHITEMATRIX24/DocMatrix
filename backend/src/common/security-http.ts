import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request } from 'node:https';

const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(ip, bits, 'ipv6');
const mappedAddresses = new BlockList();
mappedAddresses.addSubnet('::ffff:0:0', 96, 'ipv6');
export function isPublicAddress(address: string) {
  const family = isIP(address);
  return !!family && !(family === 6 && mappedAddresses.check(address, 'ipv6')) && !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Production delivery uses a validated, pinned DNS answer. TLS still verifies the original hostname. Redirects are never followed. */
export async function securityPost(endpoint: string | URL, options: RequestInit): Promise<{ ok: boolean; status: number }> {
  if (process.env.NODE_ENV !== 'production') return fetch(endpoint, { ...options, redirect: 'error' });
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('Secure public delivery endpoint required.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const answers = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!answers.length || answers.some(answer => !isPublicAddress(answer.address))) throw new Error('Private delivery address rejected.');
  const pinned = answers[0]!;
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', family: pinned.family, headers: Object.fromEntries(new Headers(options.headers)),
      signal: options.signal || undefined,
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
    }, response => {
      response.resume();
      resolve({ ok: !!response.statusCode && response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode || 0 });
    });
    req.on('error', () => reject(new Error('Secure delivery failed.')));
    req.end(typeof options.body === 'string' ? options.body : undefined);
  });
}
