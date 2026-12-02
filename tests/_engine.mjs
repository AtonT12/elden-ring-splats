import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export function loadEngine(extraFiles = [], globals = {}) {
  const sandbox = Object.assign({
    setTimeout,
    clearTimeout,
    performance,
    console,
    ER: {}
  }, globals);
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const files = [
    'js/core.js',
    'js/geometry.js',
    'js/materials.js',
    'js/sdf.js',
    'js/sample.js',
    'js/camera.js',
    ...extraFiles
  ];
  for (const rel of files) {
    const abs = path.resolve(process.cwd(), rel);
    const code = fs.readFileSync(abs, 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }
  return sandbox.ER;
}
