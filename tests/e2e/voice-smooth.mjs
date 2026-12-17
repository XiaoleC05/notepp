import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-voice-smooth-e2e-'));
const dataDir = path.join(profile, 'data');
const notesDir = path.join(dataDir, 'notes');
const exportsDir = path.join(profile, 'exports');
const uiDir = path.join(root, 'artifacts', 'ui');
const acceptanceDir = path.join(root, 'artifacts', 'acceptance');
fs.mkdirSync(notesDir, { recursive: true });
fs.mkdirSync(exportsDir, { recursive: true });
fs.mkdirSync(uiDir, { recursive: true });
fs.mkdirSync(acceptanceDir, { recursive: true });

const env = { ...process.env, NOTEPP_DATA_DIR: dataDir, NOTEPP_TEST_EXPORT_DIR: exportsDir, NOTEPP_DISABLE_VOICE: '1' };
const results = { startedAt: new Date().toISOString(), checks: [] };
let app = null;
let page = null;

function check(name, detail = '') {
  results.checks.push({ name, detail });
  console.log('PASS ' + name + (detail ? ' — ' + detail : ''));
}
function parseNote(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error('missing frontmatter');
  return match[2].replace(/^\n/, '');
}
async function send(event) {
  await app.evaluate(({ BrowserWindow }, payload) => {
    BrowserWindow.getAllWindows()[0].webContents.send('voice:event', payload);
  }, event);
}
async function editorText() {
  return (await page.locator('.cm-content').innerText()).replace(/\s+$/, '');
}
async function waitForText(fragment, timeout = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const text = await editorText();
    if (text.includes(fragment)) return text;
    await page.waitForTimeout(40);
  }
  throw new Error('Timed out waiting for editor text fragment: ' + fragment + '\nactual: ' + (await editorText()));
}

try {
  app = await electron.launch({ args: ['.'], cwd: root, env });
  page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForSelector('.cm-content', { timeout: 15000 });
  await page.waitForTimeout(350);
  await page.locator('.cm-content').click();
  await page.waitForTimeout(120);

  // Same recording session: four finals, the measured pause decides period vs comma.
  await send({ type: 'status', status: 'recording' });
  await send({ type: 'final', text: '今天下午三点开会。', segmentId: 'segment-1' });
  await waitForText('今天下午三点开会。');
  await send({ type: 'final', text: '请提前准备好项目进度报告。', segmentId: 'segment-2', pauseMs: 500 });
  let text = await waitForText('今天下午三点开会，请提前准备好项目进度报告。');
  assert.equal(text, '今天下午三点开会，请提前准备好项目进度报告。');
  check('a 500ms pause inside one recording softens the seam period into a comma', text);

  await send({ type: 'final', text: '如果时间允许，我们还可以讨论一下预算。', segmentId: 'segment-3', pauseMs: 1100 });
  text = await waitForText('如果时间允许，我们还可以讨论一下预算。');
  assert.ok(text.endsWith('项目进度报告。如果时间允许，我们还可以讨论一下预算。'), 'long pause keeps a proper sentence boundary before 如果: ' + text);
  check('a 1100ms pause before a fresh clause keeps the period');

  await send({ type: 'final', text: '并且安排后续的负责人。', segmentId: 'segment-4', pauseMs: 900 });
  text = await waitForText('并且安排后续的负责人。');
  assert.ok(text.endsWith('讨论一下预算，并且安排后续的负责人。'), 'a strong connective bridges a long 900ms pause: ' + text);
  check('a strong connective (并且) still bridges the seam even after a 900ms pause');

  // Manual typing at the seam invalidates the dictation anchor; older text must stay untouched and the new final starts a fresh span.
  await page.keyboard.insertText('【手动】');
  await waitForText('【手动】');
  await send({ type: 'final', text: '下一段。', segmentId: 'segment-5', pauseMs: 500 });
  text = await waitForText('【手动】下一段。');
  assert.ok(text.endsWith('负责人。【手动】下一段。'), 'manual edit is not rewritten; new dictation starts at its caret: ' + text);
  check('manual typing between finals invalidates the anchor: earlier punctuation is untouched and new dictation starts raw');

  // A new recording resets the session: no smoothing across recordings.
  await send({ type: 'status', status: 'idle' });
  await page.waitForTimeout(80);
  await send({ type: 'status', status: 'recording' });
  await send({ type: 'final', text: '这是另一次录音。', segmentId: 'segment-1' });
  await waitForText('这是另一次录音。');
  await send({ type: 'final', text: '嗯，这个功能可以用。', segmentId: 'segment-2', pauseMs: 1200 });
  text = await waitForText('这个功能可以用。');
  const expected = '今天下午三点开会，请提前准备好项目进度报告。如果时间允许，我们还可以讨论一下预算，并且安排后续的负责人。【手动】下一段。这是另一次录音。这个功能可以用。';
  assert.equal(text, expected, 'final editor text');
  assert.ok(!text.includes('嗯'), 'standalone hesitation filler was removed');
  check('a restarted recording begins a new session and standalone hesitation fillers are removed', 'chars=' + text.length);

  await send({ type: 'status', status: 'idle' });
  await page.waitForFunction(() => document.querySelector('.brand')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(uiDir, 'voice-smooth.png') });
  const notes = await page.evaluate(() => window.notepp.notes.list());
  assert.equal(notes.length, 1);
  await page.evaluate(() => window.notepp.notes.flush());
  const raw = fs.readFileSync(path.join(notesDir, notes[0].id + '.md'), 'utf8');
  assert.equal(parseNote(raw), expected, 'smoothed transcript is persisted exactly');
  assert.equal(pageErrors.length, 0, 'no renderer errors: ' + pageErrors.join('; '));
  check('the smoothed transcript is committed to the note file and no renderer errors occurred', notes[0].id);

  results.ok = true;
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'voice-smooth-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log('VOICE SMOOTH E2E PASSED (' + results.checks.length + ' checks).');
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack || error);
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'voice-smooth-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  if (page) { try { console.error('ACTUAL EDITOR:', await editorText()); await page.screenshot({ path: path.join(uiDir, 'voice-smooth-e2e-failure.png') }); } catch {} }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) { try { await app.close(); } catch {} }
}
