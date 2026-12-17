import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const uiDir = path.join(root, 'artifacts', 'ui');
const acceptanceDir = path.join(root, 'artifacts', 'acceptance');
fs.mkdirSync(uiDir, { recursive: true });
fs.mkdirSync(acceptanceDir, { recursive: true });
const results = { startedAt: new Date().toISOString(), runs: [], checks: [] };

function record(name, detail = '') {
  results.checks.push({ name, detail });
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
}
async function waitForState(page, wanted, timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await page.evaluate(() => window.notepp.voice.getState());
    if (wanted.includes(state.status)) return state;
    if (state.status === 'error') throw new Error(`Voice worker error: ${state.message}`);
    await page.waitForTimeout(250);
  }
  throw new Error(`Timed out waiting for voice state ${wanted.join('/')}`);
}
async function launch(audioFile, profile) {
  const app = await electron.launch({
    args: ['.'],
    cwd: root,
    env: {
      ...process.env,
      NOTEPP_DATA_DIR: path.join(profile, 'data'),
      NOTEPP_TEST_EXPORT_DIR: path.join(profile, 'exports'),
      NOTEPP_TEST_AUDIO_FILE: path.join(root, 'artifacts', 'asr', 'audio', audioFile),
      NOTE_ASR_PYTHON: path.join(root, 'artifacts', 'packaging', 'python-embed', 'python.exe'),
    },
  });
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForSelector('.cm-content', { timeout: 15000 });
  await page.evaluate(() => {
    window.__voiceEvents = [];
    window.notepp.voice.onEvent((event) => window.__voiceEvents.push({ ...event, at: Date.now() }));
  });
  const ready = await waitForState(page, ['ready']);
  return { app, page, ready, pageErrors };
}

let app = null;
try {
  // Chinese primary dictation, fake microphone at the Chromium media layer.
  const profileZh = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-voice-zh-'));
  let run = await launch('zh_daily.wav', profileZh);
  app = run.app;
  let page = run.page;
  record('voice worker loads Qwen3-ASR on CUDA with embedded Python', `${run.ready.status} in profile ${path.basename(profileZh)}`);
  assert.equal(await page.locator('.mic-control').isDisabled(), false);
  const startedAt = Date.now();
  await page.locator('.mic-control').click();
  await waitForState(page, ['recording'], 15000);
  await page.waitForFunction(() => document.querySelector('.mic-control')?.classList.contains('recording'), null, { timeout: 8000 });
  // Wait for a provisional ghost and confirm the placeholder is no longer shown beside it.
  await page.waitForSelector('.cm-voice-ghost', { timeout: 15000 });
  const ghostText = await page.locator('.cm-voice-ghost').innerText();
  assert.ok(ghostText.length >= 2, 'partial text appears while speaking');
  const placeholderDisplay = await page.locator('.cm-placeholder').evaluate((el) => {
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' ? 'hidden' : 'visible';
  }).catch(() => 'hidden');
  assert.equal(placeholderDisplay, 'hidden');
  const ghostRect = await page.locator('.cm-voice-ghost').boundingBox();
  const lineRect = await page.locator('.cm-line').first().boundingBox();
  assert.ok(ghostRect && lineRect && Math.abs(ghostRect.x - lineRect.x) <= 1, 'ghost starts at the same left edge as normal text');
  assert.equal(await page.locator('.mic-control.recording .mic-time').innerText().then((text) => /^\d{2}:\d{2}$/.test(text)), true);
  await page.screenshot({ path: path.join(uiDir, 'voice-recording.png') });
  const firstPartialMs = Date.now() - startedAt;
  await page.waitForFunction(() => /报告/.test(document.querySelector('.cm-content')?.innerText || ''), null, { timeout: 25000 });
  const spokenDetectedMs = Date.now() - startedAt;
  // Confirm a prose-final request completes, then stop the session from the mic button.
  await page.locator('.mic-control').click();
  const idle = await waitForState(page, ['idle', 'error'], 15000);
  assert.equal(idle.status, 'idle');
  await page.waitForFunction(() => document.querySelector('.brand')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(350);
  const editorText = await page.locator('.cm-content').innerText();
  assert.ok(editorText.includes('今天下午三点开会'));
  assert.ok(editorText.includes('请提前准备好项目进度报告'));
  assert.ok(!editorText.includes('想记下什么'));
  assert.equal(await page.locator('.cm-voice-ghost').count(), 0);
  const notes = await page.evaluate(() => window.notepp.notes.list());
  assert.equal(notes.length, 1);
  assert.ok(notes[0].title.includes('今天下午三点开会'));
  const savedPath = path.join(profileZh, 'data', 'notes', `${notes[0].id}.md`);
  const fileText = fs.readFileSync(savedPath, 'utf8');
  assert.ok(fileText.includes('请提前准备好项目进度报告'));
  assert.ok(fileText.includes('createdAt:') && fileText.includes('updatedAt:'));
  const events = await page.evaluate(() => window.__voiceEvents);
  const types = events.map((event) => event.type === 'status' ? `status:${event.status}` : event.type);
  assert.ok(types.includes('partial') && types.includes('final') && types.includes('status:recording') && types.includes('status:idle'));
  assert.ok(!(await run.pageErrors).length, `page errors: ${run.pageErrors.join('; ')}`);
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(uiDir, 'voice-result.png') });
  // Check the saved Markdown body is the committed transcript only.
  const body = fileText.replace(/^---[\s\S]*?---\n\n/, '');
  assert.equal(body, editorText);
  await app.close();
  app = null;
  results.runs.push({
    id: 'zh_daily',
    modelLoadState: run.ready.status,
    firstPartialMs,
    finalTextObservedMs: spokenDetectedMs,
    finalText: editorText,
    savedPath: path.relative(root, savedPath),
    events,
  });
  record('Chinese voice input: partial ghost, final insertion, stop and autosave', `partial=${firstPartialMs}ms final≈${spokenDetectedMs}ms`);
  const finalEvents = events.filter((event) => event.type === 'final');
  assert.ok(finalEvents.some((event) => event.pauseMs === 500), 'final event carries the measured 500ms pause: ' + JSON.stringify(finalEvents));
  assert.ok(editorText.includes('今天下午三点开会，请提前准备好项目进度报告。'), 'real zh_daily dictation should smooth the seam period into a comma: ' + editorText);
  assert.ok(!editorText.includes('今天下午三点开会。请提前'), 'the old fragmented period must be gone: ' + editorText);
  record('real zh_daily dictation smooths its 500ms cross-pause period into a comma', 'pauseMs=500');

  // English terms inside Mandarin, a fresh profile and fresh worker load.
  const profileMixed = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-voice-mixed-'));
  run = await launch('mixed_meeting.wav', profileMixed);
  app = run.app;
  page = run.page;
  await page.locator('.mic-control').click();
  await waitForState(page, ['recording'], 15000);
  // Wait for the final phrase of the 10-second fake microphone clip before ending capture.
  await page.waitForFunction(() => /(同事|marketing)/i.test(document.querySelector('.cm-content')?.innerText || ''), null, { timeout: 30000 });
  await page.locator('.mic-control').click();
  const mixedIdle = await waitForState(page, ['idle', 'error'], 15000);
  assert.equal(mixedIdle.status, 'idle');
  await page.waitForTimeout(500);
  const mixedText = await page.locator('.cm-content').innerText();
  const foundTerms = ['report', 'Friday', 'design', 'marketing'].filter((term) => new RegExp(term, 'i').test(mixedText));
  assert.ok(foundTerms.length >= 3, `recognized English terms: ${foundTerms.join(', ')}; text=${mixedText}`);
  assert.match(mixedText, /[\u4e00-\u9fff]{4,}/);
  assert.equal(await page.locator('.cm-voice-ghost').count(), 0);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(uiDir, 'voice-mixed.png') });
  results.runs.push({
    id: 'mixed_meeting',
    finalText: mixedText,
    foundEnglishTerms: foundTerms,
    events: await page.evaluate(() => window.__voiceEvents),
  });
  await app.close();
  app = null;
  record('Mixed Chinese–English dictation keeps English terms and Chinese prose', `terms=${foundTerms.join(', ')}`);
  assert.match(mixedText, /发给我，并且抄送/, 'real mixed_meeting dictation should join 并且 with a comma: ' + mixedText);
  assert.ok(!mixedText.includes('发给我。并且'), 'the fragmented period before 并且 must be gone: ' + mixedText);
  record('real mixed dictation joins the 并且 clause with a comma instead of a period', 'pauseMs=500');

  results.ok = true;
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'voice-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nVOICE E2E PASSED (${results.checks.length} checks)`);
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack || error);
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'voice-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) {
    try {
      await app.close();
    } catch {
      // App may already be closed.
    }
  }
}
