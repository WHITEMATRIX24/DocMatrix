import { readdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../dist');
async function check(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) await check(path);
    else {
      if (/\.(?:map|ts)$/.test(item.name) || /(?:\.spec\.|^test_|^verify_)/.test(item.name)) throw new Error('Production contains debug or source artifacts.');
      if (item.name.endsWith('.js') && /sourceMappingURL=/.test(await readFile(path, 'utf8'))) throw new Error('Production contains source map references.');
    }
  }
}
await check(root);
console.log('Production artifact checks passed.');
