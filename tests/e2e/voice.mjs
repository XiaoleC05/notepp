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
function writePausedWav(sourcePath, targetPath, silenceSeconds) {
  const buf = fs.readFileSync(sourcePath);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  let pos = 12;
  let fmt = null;
  let dataHeader = -1;
  let dataOffset = -1;
  let dataSize = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { sampleRate: buf.readUInt32LE(pos + 12), channels: buf.readUInt16LE(pos + 10), bits: buf.readUInt16LE(pos + 22) };
    if (id === 'data') { dataHeader = pos; dataOffset = pos + 8; dataSize = size; break; }
    pos += 8 + size + (size % 2);
  }
  assert.ok(fmt && dataHeader > 0 && dataOffset + dataSize === buf.length, 'expected a plain WAV with a trailing data chunk');
  const extra = Buffer.alloc(Math.round(fmt.sampleRate * silenceSeconds) * fmt.channels * (fmt.bits / 8));
  const out = Buffer.concat([buf.subarray(0, dataOffset + dataSize), extra]);
  out.writeUInt32LE(dataSize + extra.length, dataHeader + 4);
  out.writeUInt32LE(out.length - 8, 4);
  fs.writeFileSync(targetPath, out);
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
      NOTEPP_TEST_AUDIO_FILE: path.isAbsolute(audioFile) ? audioFile : path.join(root, 'artifacts', 'asr', 'audio', audioFile),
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
  assert.equal(finalEvents.length, 1, 'the 500ms pause must stay inside one utterance, not become two finals: ' + JSON.stringify(finalEvents));
  assert.equal(finalEvents[0].pauseMs, undefined, 'no separate pause boundary is expected inside a single utterance');
  assert.ok(editorText.includes('今天下午三点开会，请提前准备好项目进度报告。'), 'real zh_daily dictation should end with natural comma punctuation: ' + editorText);
  assert.ok(!editorText.includes('今天下午三点开会。请提前'), 'the old fragmented period must be gone: ' + editorText);
  record('real zh_daily dictation keeps its 500ms pause inside one utterance and returns natural comma punctuation', 'finals=1');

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
  const mixedEvents = await page.evaluate(() => window.__voiceEvents);
  results.runs.push({
    id: 'mixed_meeting',
    finalText: mixedText,
    foundEnglishTerms: foundTerms,
    events: mixedEvents,
  });
  await app.close();
  app = null;
  record('Mixed Chinese–English dictation keeps English terms and Chinese prose', `terms=${foundTerms.join(', ')}`);
  assert.match(mixedText, /发给我，并且抄送/, 'real mixed_meeting dictation should join 并且 with a comma: ' + mixedText);
  assert.ok(!mixedText.includes('发给我。并且'), 'the fragmented period before 并且 must be gone: ' + mixedText);
  const mixedFinals = mixedEvents.filter((event) => event.type === 'final');
  assert.equal(mixedFinals.length, 1, 'mixed_meeting must be one utterance: ' + JSON.stringify(mixedFinals));
  record('real mixed dictation keeps its 500ms pause in one utterance and joins the 并且 clause with a comma', 'finals=1');

  // A 24.7s clip with 500–1100ms pauses inside the sentence. Append silence so the fake microphone does not restart the clip before we stop.
  const profilePauses = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-voice-pauses-'));
  const pausedAudio = path.join(profilePauses, 'zh_dictation_padded.wav');
  writePausedWav(path.join(root, 'artifacts', 'asr', 'audio', 'zh_dictation.wav'), pausedAudio, 4);
  run = await launch(pausedAudio, profilePauses);
  app = run.app;
  page = run.page;
  await page.locator('.mic-control').click();
  await waitForState(page, ['recording'], 15000);
  await page.waitForFunction(() => /不需要切换窗口/.test(document.querySelector('.cm-content')?.innerText || ''), null, { timeout: 45000 });
  await page.locator('.mic-control').click();
  const pauseIdle = await waitForState(page, ['idle', 'error'], 15000);
  assert.equal(pauseIdle.status, 'idle');
  await page.waitForTimeout(500);
  const pauseText = (await page.locator('.cm-content').innerText()).trim();
  const expectedPauseText = '离线语音输入的好处是，网络断开的时候也能继续工作。我们打开悬浮笔记，按住快捷键开始说话，松开以后，文字就会出现在当前的光标位置。如果识别有误，可以直接修改，不需要切换窗口。';
  assert.equal(pauseText, expectedPauseText, 'a 25s pause-rich dictation should keep sentence punctuation coherent');
  assert.equal(await page.locator('.cm-voice-ghost').count(), 0);
  const pauseEvents = await page.evaluate(() => window.__voiceEvents);
  const pauseFinals = pauseEvents.filter((event) => event.type === 'final');
  assert.equal(pauseFinals.length, 1, 'the 25s dictation stays one utterance: ' + JSON.stringify(pauseFinals));
  assert.ok(pauseEvents.some((event) => event.type === 'partial'), 'preview ghost events are still emitted while speaking');
  assert.ok(!(await run.pageErrors).length, `pause clip page errors: ${run.pageErrors.join('; ')}`);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(uiDir, 'voice-pauses.png') });
  results.runs.push({ id: 'zh_dictation_pauses', finalText: pauseText, events: pauseEvents });
  await app.close();
  app = null;
  record('real 25s pause-rich dictation is transcribed as one coherent utterance with source-like punctuation', `chars=${pauseText.length}`);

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
