import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const executablePath = process.env.NOTEPP_PACKAGED_EXE
  ? path.resolve(process.env.NOTEPP_PACKAGED_EXE)
  : path.join(root, 'release', 'win-unpacked', 'notepp.exe');
const outputName = process.env.NOTEPP_SMOKE_OUT || 'packaged-smoke.json';
if (!fs.existsSync(executablePath)) throw new Error(`Packaged app missing: ${executablePath}`);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-packaged-'));
const exportsDir = path.join(profile, 'exports');
const app = await electron.launch({
  executablePath,
  args: [],
  cwd: path.dirname(executablePath),
  env: {
    ...process.env,
    NOTEPP_DATA_DIR: path.join(profile, 'data'),
    NOTEPP_TEST_EXPORT_DIR: exportsDir,
    NOTEPP_TEST_AUDIO_FILE: path.join(root, 'artifacts', 'asr', 'audio', 'zh_daily.wav'),
  },
});
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
await page.waitForSelector('.cm-content', { timeout: 20000 });
const packagedInfo = await app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, path: app.getAppPath(), resources: process.resourcesPath, version: app.getVersion() }));
console.log('packaged', packagedInfo);
assert.equal(packagedInfo.isPackaged, true);
let voiceState = null;
for (let i = 0; i < 120; i += 1) {
  voiceState = await page.evaluate(() => window.notepp.voice.getState());
  if (voiceState.status === 'ready' || voiceState.status === 'error') break;
  await page.waitForTimeout(500);
}
assert.equal(voiceState.status, 'ready', `Packaged voice not ready: ${JSON.stringify(voiceState)}`);
console.log('PASS packaged voice worker ready with bundled 0.6B and embedded Python');
await page.locator('.mic-control').click();
for (let i = 0; i < 80; i += 1) {
  voiceState = await page.evaluate(() => window.notepp.voice.getState());
  if (voiceState.status === 'recording') break;
  await page.waitForTimeout(200);
}
assert.equal(voiceState.status, 'recording');
await page.waitForFunction(() => /报告/.test(document.querySelector('.cm-content')?.innerText || ''), null, { timeout: 25000 });
await page.locator('.mic-control').click();
for (let i = 0; i < 80; i += 1) {
  voiceState = await page.evaluate(() => window.notepp.voice.getState());
  if (voiceState.status === 'idle' || voiceState.status === 'error') break;
  await page.waitForTimeout(200);
}
assert.equal(voiceState.status, 'idle');
await page.waitForTimeout(700);
const transcript = await page.locator('.cm-content').innerText();
assert.ok(transcript.includes('今天下午三点开会'));
assert.ok(transcript.includes('请提前准备好项目进度报告'));
console.log('PASS packaged Chinese dictation:', transcript);
await page.locator('button[aria-label="导出当前笔记"]').click();
let exported = null;
for (let i = 0; i < 80; i += 1) {
  if (fs.existsSync(exportsDir)) {
    const files = fs.readdirSync(exportsDir).filter((name) => name.endsWith('.md'));
    if (files.length) { exported = path.join(exportsDir, files[0]); break; }
  }
  await page.waitForTimeout(150);
}
assert.ok(exported, 'packaged export did not appear');
assert.ok(fs.readFileSync(exported, 'utf8').includes(transcript));
console.log('PASS packaged export:', exported);
await page.screenshot({ path: path.join(root, 'artifacts', 'ui', 'packaged-voice.png') });
assert.deepEqual(errors, []);
const result = {
  generatedAt: new Date().toISOString(),
  executablePath: path.relative(root, executablePath),
  packagedInfo,
  voiceState,
  transcript,
  exported: path.relative(root, exported),
  pageErrors: errors,
  ok: true,
};
fs.writeFileSync(path.join(root, 'artifacts', 'acceptance', outputName), JSON.stringify(result, null, 2), 'utf8');
await app.close();
console.log('PACKAGED SMOKE PASSED');
