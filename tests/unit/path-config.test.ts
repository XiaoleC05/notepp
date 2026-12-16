import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvePaths } from '../../src/main/path-config';

const cleanup: string[] = [];

function tempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-paths-'));
  cleanup.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of cleanup.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('paths.json resolution', () => {
  it('uses AppData and Documents defaults when no file or overrides exist', () => {
    const root = tempDir();
    const appDataDir = path.join(root, 'roaming', 'note++');
    const documentsDir = path.join(root, 'documents');
    const result = resolvePaths({ appDataDir, documentsDir });
    expect(result.configLoaded).toBe(false);
    expect(result.configFile).toBe(path.join(appDataDir, 'paths.json'));
    expect(result.dataDir).toBe(path.resolve(appDataDir));
    expect(result.exportDir).toBe(path.resolve(documentsDir));
  });

  it('loads absolute dataDir and exportDir from AppData paths.json', () => {
    const root = tempDir();
    const appDataDir = path.join(root, 'roaming', 'note++');
    const dataDir = path.join(root, 'portable', 'data');
    const exportDir = path.join(dataDir, 'exports');
    fs.mkdirSync(appDataDir, { recursive: true });
    fs.writeFileSync(path.join(appDataDir, 'paths.json'), JSON.stringify({ dataDir, exportDir }), 'utf8');
    const result = resolvePaths({ appDataDir, documentsDir: path.join(root, 'documents') });
    expect(result.configLoaded).toBe(true);
    expect(result.configDir).toBe(path.resolve(appDataDir));
    expect(result.dataDir).toBe(path.resolve(dataDir));
    expect(result.exportDir).toBe(path.resolve(exportDir));
  });

  it('resolves relative paths against the folder that contains paths.json', () => {
    const root = tempDir();
    const appDataDir = path.join(root, 'roaming', 'note++');
    fs.mkdirSync(appDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDataDir, 'paths.json'),
      JSON.stringify({ dataDir: '../shared-data', exportDir: '../shared-data/out' }),
      'utf8',
    );
    const result = resolvePaths({ appDataDir, documentsDir: path.join(root, 'documents') });
    expect(result.dataDir).toBe(path.resolve(appDataDir, '../shared-data'));
    expect(result.exportDir).toBe(path.resolve(appDataDir, '../shared-data/out'));
  });

  it('lets environment overrides win and reads the config inside the overridden data folder', () => {
    const root = tempDir();
    const appDataDir = path.join(root, 'roaming', 'note++');
    const envData = path.join(root, 'isolated');
    const envExport = path.join(root, 'isolated-exports');
    fs.mkdirSync(envData, { recursive: true });
    fs.writeFileSync(path.join(envData, 'paths.json'), JSON.stringify({ dataDir: 'ignored', exportDir: 'from-env-dir' }), 'utf8');
    const result = resolvePaths({
      appDataDir,
      documentsDir: path.join(root, 'documents'),
      envDataDir: envData,
      envExportDir: envExport,
    });
    expect(result.dataDir).toBe(path.resolve(envData));
    expect(result.exportDir).toBe(path.resolve(envExport));
    expect(result.configFile).toBe(path.join(path.resolve(envData), 'paths.json'));
  });

  it('falls back safely for malformed JSON or non-string directory values', () => {
    const root = tempDir();
    const appDataDir = path.join(root, 'roaming', 'note++');
    const documentsDir = path.join(root, 'documents');
    fs.mkdirSync(appDataDir, { recursive: true });
    fs.writeFileSync(path.join(appDataDir, 'paths.json'), '{broken', 'utf8');
    let result = resolvePaths({ appDataDir, documentsDir });
    expect(result.configLoaded).toBe(false);
    expect(result.dataDir).toBe(path.resolve(appDataDir));
    expect(result.exportDir).toBe(path.resolve(documentsDir));

    fs.writeFileSync(path.join(appDataDir, 'paths.json'), JSON.stringify({ dataDir: 42, exportDir: '  ' }), 'utf8');
    result = resolvePaths({ appDataDir, documentsDir });
    expect(result.dataDir).toBe(path.resolve(appDataDir));
    expect(result.exportDir).toBe(path.resolve(documentsDir));
  });
});
