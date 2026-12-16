import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteText } from './notes';
import { isExportFormat, type ExportFormat, type Settings } from '../shared/types';

export class SettingsService {
  private readonly filePath: string;
  private state: Settings = { defaultExportFormat: 'md' };

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'settings.json');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<Settings>;
      if (isExportFormat(parsed.defaultExportFormat)) {
        this.state.defaultExportFormat = parsed.defaultExportFormat;
      }
    } catch {
      // A malformed settings file falls back to the documented default.
      this.state = { defaultExportFormat: 'md' };
    }
  }

  get(): Settings {
    return { ...this.state };
  }

  setDefaultExportFormat(format: ExportFormat): Settings {
    if (!isExportFormat(format)) throw new Error('不支持的导出格式');
    this.state = { ...this.state, defaultExportFormat: format };
    atomicWriteText(this.filePath, `${JSON.stringify(this.state, null, 2)}\n`);
    return this.get();
  }
}
