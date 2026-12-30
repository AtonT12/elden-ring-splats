// `npm run lint` — syntax pass over every source file (no typecheck, no deps).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const roots = ['src', 'scripts', 'tests', 'dev'];
const files = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (/\.(m?js)$/.test(entry.name)) files.push(p);
  }
}

roots.forEach(walk);
files.push('vite.config.js');

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed++;
    process.stderr.write(String(err.stderr || err.message) + '\n');
  }
}

console.log(`lint: ${files.length - failed}/${files.length} files parse`);
process.exit(failed ? 1 : 0);
