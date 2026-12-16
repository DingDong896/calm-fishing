// Runs every test file in this folder against the project: npm test
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = pathToFileURL(path.resolve(here, '..')).href;
let failed = 0;
for (const f of readdirSync(here).filter((n) => n.endsWith('.mjs') && n !== 'run.mjs').sort()) {
  const r = spawnSync(process.execPath, [path.join(here, f), root], { encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  const ok = r.status === 0 && out.includes('ALL PASSED') && !/^FAIL/m.test(out);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${f}`);
  if (!ok) { failed++; console.log(out.split('\n').filter((l) => /FAIL|Error/.test(l)).join('\n')); }
}
console.log(failed ? `${failed} test file(s) failed` : 'All tests passed');
process.exit(failed ? 1 : 0);
