// Download budget check for the web build. Run after `npm run build`:
//   node tools/check-budget.mjs [distDir] [--limit-mb 40]
// Prints the total size of dist/ and the biggest files, and exits 1 when the total is over the
// limit (default 40 MB), so CI stops before publishing a build that got too heavy.
// The KTX2 (Basis) transcoder that Vite bundles into assets/ is counted too (only fetched when used).
import { readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const li = args.indexOf('--limit-mb');
const LIMIT_MB = li >= 0 ? Number(args[li + 1]) : 40;
const dir = args.find((a, i) => !a.startsWith('--') && (li < 0 || i !== li + 1)) || 'dist';

if (!Number.isFinite(LIMIT_MB) || LIMIT_MB <= 0) { console.error('check-budget: bad --limit-mb'); process.exit(2); }
if (!existsSync(dir)) { console.error(`check-budget: ${dir}/ not found (run npm run build first)`); process.exit(2); }

const files = [];
(function walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else files.push({ p: path.relative(dir, p).replaceAll('\\', '/'), size: statSync(p).size });
  }
})(dir);

const MB = 1024 * 1024;
const fmt = (b) => `${(b / MB).toFixed(2).padStart(7)} MB`;
const total = files.reduce((s, f) => s + f.size, 0);

// per top-level folder (assets/, models/, ...) and the ten biggest files
const groups = new Map();
for (const f of files) {
  const g = f.p.includes('/') ? f.p.split('/')[0] + '/' : '(root)';
  groups.set(g, (groups.get(g) || 0) + f.size);
}
console.log(`Build size of ${dir}/ (${files.length} files)`);
for (const [g, s] of [...groups].sort((a, b) => b[1] - a[1])) console.log(`  ${fmt(s)}  ${g}`);
console.log('Biggest files:');
for (const f of [...files].sort((a, b) => b.size - a.size).slice(0, 10)) console.log(`  ${fmt(f.size)}  ${f.p}`);
console.log(`Total ${fmt(total).trim()} of ${LIMIT_MB} MB budget (${Math.round((total / (LIMIT_MB * MB)) * 100)}%)`);

if (total > LIMIT_MB * MB) {
  console.error(`OVER BUDGET by ${((total - LIMIT_MB * MB) / MB).toFixed(2)} MB`);
  process.exit(1);
}
console.log('Within budget');
