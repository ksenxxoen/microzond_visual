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

  // Модель детали. null: нет лицензии или возможности тарифа.
  model(text) {
    try {
      return JSON.parse(native.buildModel(this.baseDir, text));
    } catch {
      return null;
    }
  }

  chart(values) {
    try {
      return JSON.parse(native.chartStats(this.baseDir, values));
    } catch {
      return null;
    }
  }
}
