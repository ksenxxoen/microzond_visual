// Сборка ядра и утилиты лицензий, копирование ядра в native/mz_core.node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'native');
execSync('cargo build --release -p mz_core -p mz_license', { cwd: dir, stdio: 'inherit' });
const lib = process.platform === 'win32' ? 'mz_core.dll' : process.platform === 'darwin' ? 'libmz_core.dylib' : 'libmz_core.so';
fs.copyFileSync(path.join(dir, 'target', 'release', lib), path.join(dir, 'mz_core.node'));
console.log('native/mz_core.node готов');
