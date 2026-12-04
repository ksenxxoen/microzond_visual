// Обертка над скомпилированным ядром: лицензия и расчеты.
import { createRequire } from 'node:module';

const native = createRequire(import.meta.url)('../../native/mz_core.node');

export class Core {
  constructor(baseDir) {
    this.baseDir = baseDir;
  }

  license() {
    return JSON.parse(native.licenseStatus(this.baseDir));
  }

  refresh() {
    native.licenseRefresh();
  }

  // Модель детали. machine: номер станка по порядку. null: тариф не позволяет.
  model(machine, text) {
    try {
      return JSON.parse(native.buildModel(this.baseDir, machine, text));
    } catch {
      return null;
    }
  }

  chart(machine, values) {
    try {
      return JSON.parse(native.chartStats(this.baseDir, machine, values));
    } catch {
      return null;
    }
  }
}
