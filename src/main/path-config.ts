import fs from 'node:fs';
import path from 'node:path';

export interface PathConfigFile {
  dataDir?: string;
  exportDir?: string;
}

export interface ResolvedPaths {
  configDir: string;
  configFile: string;
  dataDir: string;
  exportDir: string;
  configLoaded: boolean;
}

export interface ResolvePathsOptions {
  appDataDir: string;
  documentsDir: string;
  envDataDir?: string;
  envExportDir?: string;
}

function cleanDirectoryValue(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  return trimmed;
}

/**
 * Reads paths.json from the bootstrap directory (normally %APPDATA%\note++).
 * Relative paths are resolved against that directory. Environment overrides
 * win over file values so tests and portable launches stay isolated.
 */
export function resolvePaths(options: ResolvePathsOptions): ResolvedPaths {
  const envDataDir = cleanDirectoryValue(options.envDataDir);
  const configDir = envDataDir ? path.resolve(envDataDir) : path.resolve(options.appDataDir);
  const configFile = path.join(configDir, 'paths.json');
  let config: PathConfigFile = {};
  let configLoaded = false;
  try {
    if (fs.existsSync(configFile)) {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        config = parsed as PathConfigFile;
        configLoaded = true;
      }
    }
  } catch {
    // A typo in the optional path file must not stop the notebook from opening.
    configLoaded = false;
  }

  const configuredDataDir = cleanDirectoryValue(config.dataDir);
  const configuredExportDir = cleanDirectoryValue(config.exportDir);
  const dataDir = envDataDir
    ? path.resolve(envDataDir)
    : configuredDataDir
      ? path.resolve(configDir, configuredDataDir)
      : configDir;
  const envExportDir = cleanDirectoryValue(options.envExportDir);
  const exportDir = envExportDir
    ? path.resolve(envExportDir)
    : configuredExportDir
      ? path.resolve(configDir, configuredExportDir)
      : path.resolve(options.documentsDir);

  return { configDir, configFile, dataDir, exportDir, configLoaded };
}
