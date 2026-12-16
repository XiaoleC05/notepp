// Verifies the live installed copy uses paths.json instead of env test overrides.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const executablePath = path.join(root, 'app', 'notepp.exe');
const appDataDir = path.join(process.env.APPDATA, 'note++');
const configPath = path.join(appDataDir, 'paths.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const dataDir = path.resolve(appDataDir, config.dataDir);
const exportDir = path.resolve(appDataDir, config.exportDir);
assert.ok(fs.existsSync(executablePath), `installed executable missing: ${executablePath}`);
assert.ok(fs.existsSync(dataDir), `configured dataDir missing: ${dataDir}`);
assert.ok(fs.existsSync(exportDir), `configured exportDir missing: ${exportDir}`);

const env = { ...process.env };
delete env.NOTEPP_DATA_DIR;
delete env.NOTEPP_EXPORT_DIR;
delete env.NOTEPP_TEST_EXPORT_DIR;
delete env.NOTEPP_TEST_AUDIO_FILE;
delete env.NOTEPP_DISABLE_VOICE;

const app = await electron.launch({ executablePath, args: [], cwd: path.dirname(executablePath), env });
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
await page.waitForSelector('.cm-content', { timeout: 15000 });
await page.waitForTimeout(350);
const beforeNotes = fs.readdirSync(path.join(dataDir, 'notes')).filter((name) => name.endsWith('.md'));
const marker = `路径验证-${Date.now()}`;
const testContent = `# ${marker}\n\n这条测试笔记写入配置目录，验证后删除。`;
await page.locator('.cm-content').click();
await page.keyboard.insertText(testContent);
await page.waitForFunction(() => document.querySelector('.save-orb')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
await page.waitForTimeout(300);
const summaries = await page.evaluate(() => window.notepp.notes.list());
const created = summaries.find((item) => item.title === marker);
assert.ok(created, 'test note was not indexed');
const filePath = path.join(dataDir, 'notes', `${created.id}.md`);
assert.ok(fs.existsSync(filePath), `note was not written into configured dataDir: ${filePath}`);
assert.ok(fs.readFileSync(filePath, 'utf8').includes(marker));
assert.equal(fs.existsSync(path.join(appDataDir, 'notes')), false, 'AppData must not receive notes when dataDir is configured');
assert.deepEqual(errors, []);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(root, 'artifacts', 'ui', 'installed-path.png') });
await app.close();
// Remove only the synthetic test note after the app is closed; the path config stays.
fs.rmSync(filePath, { force: true });
const afterNotes = fs.readdirSync(path.join(dataDir, 'notes')).filter((name) => name.endsWith('.md'));
assert.deepEqual(afterNotes, beforeNotes);
const evidence = {
  generatedAt: new Date().toISOString(),
  executablePath,
  configPath,
  config,
  dataDir,
  exportDir,
  noteWrittenToConfiguredData: filePath,
  noteCleanedUp: !fs.existsSync(filePath),
  appDataNotesDirAbsent: !fs.existsSync(path.join(appDataDir, 'notes')),
  windowStateInConfiguredData: fs.existsSync(path.join(dataDir, 'window-state.json')),
  pageErrors: errors,
  ok: true,
};
fs.writeFileSync(path.join(root, 'artifacts', 'acceptance', 'installed-path.json'), JSON.stringify(evidence, null, 2), 'utf8');
console.log(JSON.stringify(evidence, null, 2));
console.log('INSTALLED PATH TEST PASSED');
