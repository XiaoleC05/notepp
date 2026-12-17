import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-clear-e2e-'));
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
const results = { startedAt: new Date().toISOString(), checks: [], runs: [] };
const checks = [];
let app = null;
let page = null;

function parseNote(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error('missing frontmatter');
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (item) fields[item[1]] = JSON.parse(item[2]);
  }
  return { fields, body: match[2].replace(/^\n/, '') };
}
async function waitFor(predicate, timeout = 8000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await predicate();
    if (value) return value;
    await page.waitForTimeout(60);
  }
  throw new Error('Timed out waiting for ' + label);
}
function check(name, detail = '') {
  results.checks.push({ name, detail });
  console.log('PASS ' + name + (detail ? ' — ' + detail : ''));
}
async function waitSaved() {
  await page.waitForFunction(() => document.querySelector('[data-save-state]')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
  await page.waitForTimeout(150);
}
async function liveContent(id) {
  return page.evaluate(async (noteId) => {
    const note = await window.notepp.notes.get(noteId);
    return note ? note.content : null;
  }, id);
}
async function launch() {
  const launched = await electron.launch({ args: ['.'], cwd: root, env });
  const first = await launched.firstWindow();
  first.on('pageerror', (error) => console.log('[pageerror]', error.message));
  await first.waitForSelector('.title-input', { timeout: 15000 });
  await first.waitForSelector('.cm-content', { timeout: 15000 });
  await first.waitForTimeout(350);
  return { launched, first };
}
async function noteFile(id) {
  return parseNote(fs.readFileSync(path.join(notesDir, id + '.md'), 'utf8'));
}
async function currentNoteId() {
  const notes = await page.evaluate(() => window.notepp.notes.list());
  assert.equal(notes.length, 1, 'exactly one current note');
  return notes[0].id;
}

try {
  ({ launched: app, first: page } = await launch());
  const title = '一键清空的标题';
  const body = '第一段：保留标题时只清空正文。\n\n第二段：清空标题时正文必须原样保留。';
  await page.locator('.title-input').fill(title);
  await waitSaved();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(body);
  await waitSaved();
  const id = await currentNoteId();
  let saved = await noteFile(id);
  assert.equal(saved.fields.title, title);
  assert.equal(saved.body, body);
  assert.equal(await liveContent(id), body);
  check('seeded one note with explicit title and two-paragraph body', id);

  assert.equal(await page.locator('button[aria-label="清空正文"]').count(), 1);
  assert.equal(await page.locator('button[aria-label="清空标题"]').count(), 1);
  const geometry = await page.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const row = document.querySelector('.title-row');
    const input = document.querySelector('.title-input');
    const titleButton = document.querySelector('.title-clear');
    const bodyButton = document.querySelector('button[aria-label="清空正文"]');
    return {
      row: box(row),
      input: box(input),
      titleButton: box(titleButton),
      bodyButton: box(bodyButton),
      dock: box(document.querySelector('.dock-right')),
      clearOrder: [...document.querySelectorAll('.dock-right button')].map((button) => button.getAttribute('aria-label')),
    };
  });
  assert.ok(Math.abs(geometry.titleButton.right - (geometry.row.right - 34)) <= 1.5, '标题清空按钮贴着标题行右侧内边距');
  const titleCenter = (geometry.titleButton.top + geometry.titleButton.bottom) / 2;
  const inputCenter = (geometry.input.top + geometry.input.bottom) / 2;
  assert.ok(Math.abs(titleCenter - inputCenter) <= 2, '标题清空按钮与标题同一行、垂直居中');
  assert.ok(geometry.bodyButton.right <= geometry.dock.right && geometry.bodyButton.left >= geometry.dock.left);
  assert.ok(geometry.clearOrder[0] === '清空正文', '清空正文位于右下角工具区');
  check('clear buttons: title clear at the far right of the title row, body clear in the bottom-right dock', JSON.stringify({ titleRight: geometry.titleButton.right, rowRight: geometry.row.right, order: geometry.clearOrder }));
  await page.screenshot({ path: path.join(uiDir, 'clear-buttons.png') });

  // 1. Clear body only, keep title, toast offers undo, and the cleared body is persisted.
  await page.locator('button[aria-label="清空正文"]').click();
  await waitFor(async () => (await liveContent(id)) === '', 3000, 'editor body becomes empty');
  assert.equal(await page.locator('.title-input').inputValue(), title);
  assert.equal(await page.locator('.undo-toast').count(), 1);
  assert.match(await page.locator('.undo-toast').innerText(), /正文已清空/);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cm-content')), true);
  assert.equal(await page.locator('button[aria-label="清空标题"]').count(), 1, '标题清空入口不受正文清空影响');
  assert.equal(await page.locator('button[aria-label="清空正文"]').isDisabled(), true);
  await waitFor(async () => (await noteFile(id)).body === '', 8000, 'cleared body persisted');
  saved = await noteFile(id);
  assert.equal(saved.fields.title, title);
  assert.equal(saved.fields.titleExplicit, true);
  check('clearing body empties only the body, keeps the title and focus, and persists', 'toast=' + (await page.locator('.undo-toast').innerText()).replace(/\s+/g, ' '));

  // 2. Toast undo restores the exact previous body and persists it again.
  await page.locator('.undo-action').click();
  await page.waitForFunction(() => (document.querySelector('.cm-content')?.innerText ?? '').includes('第二段'), null, { timeout: 3000 });
  assert.equal(await liveContent(id), body);
  assert.equal(await page.locator('.undo-toast').count(), 0);
  await waitSaved();
  await waitFor(async () => (await noteFile(id)).body === body, 8000, 'undone body persisted');
  assert.equal((await noteFile(id)).fields.title, title);
  check('undo from the toast restores the complete previous body', 'chars=' + body.length);

  // 3. Editor Ctrl+Z also restores a cleared body (the clear stays in CodeMirror history).
  await page.locator('button[aria-label="清空正文"]').click();
  await waitFor(async () => (await liveContent(id)) === '', 3000, 'editor body becomes empty');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => (document.querySelector('.cm-content')?.innerText ?? '').includes('第一段'), null, { timeout: 3000 });
  assert.equal(await liveContent(id), body);
  assert.equal(await page.locator('.undo-toast').count(), 0, 'manual edit/undo dismisses the clear toast');
  await waitSaved();
  check('Ctrl+Z in the editor restores a cleared body and dismisses the stale toast');

  // 4. Clear title only, keep body; title clear button disappears when empty.
  await page.locator('button[aria-label="清空标题"]').click();
  await page.waitForFunction(() => document.querySelector('.title-input')?.value === '', null, { timeout: 3000 });
  assert.equal(await liveContent(id), body);
  assert.equal(await page.locator('.title-clear').count(), 0);
  assert.match(await page.locator('.undo-toast').innerText(), /标题已清空/);
  assert.equal(await page.locator('button[aria-label="清空正文"]').isDisabled(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('title-input')), true);
  await waitFor(async () => (await noteFile(id)).fields.title === '', 8000, 'cleared title persisted');
  assert.equal((await noteFile(id)).body, body);
  assert.equal((await noteFile(id)).fields.titleExplicit, false);
  saved = await noteFile(id);
  const notesAfterTitleClear = await page.evaluate(() => window.notepp.notes.list());
  assert.ok(notesAfterTitleClear[0].title.includes('第一段'), 'clearing the explicit title falls back to the first body line');
  check('clearing title empties only the explicit title, keeps the body and the clear button disappears', 'fallback=' + notesAfterTitleClear[0].title);

  // 5. Undo restores the title exactly and brings its clear button back.
  await page.locator('.undo-action').click();
  await page.waitForFunction((expected) => document.querySelector('.title-input')?.value === expected, title, { timeout: 3000 });
  assert.equal(await page.locator('.title-clear').count(), 1);
  assert.equal(await liveContent(id), body);
  assert.equal(await page.locator('.undo-toast').count(), 0);
  await waitFor(async () => (await noteFile(id)).fields.title === title, 8000, 'undone title persisted');
  assert.equal((await noteFile(id)).fields.titleExplicit, true);
  check('undo restores the exact title and its clear control', title);

  // 6. Clear both independently and relaunch: the empty fields stay saved and both controls are disabled/hidden.
  await page.locator('button[aria-label="清空正文"]').click();
  await waitFor(async () => (await liveContent(id)) === '', 3000, 'editor body becomes empty');
  await page.locator('button[aria-label="清空标题"]').click();
  await page.waitForFunction(() => document.querySelector('.title-input')?.value === '', null, { timeout: 3000 });
  await waitSaved();
  await waitFor(async () => { const current = await noteFile(id); return current.body === '' && current.fields.title === ''; }, 8000, 'both cleared fields persisted');
  assert.equal(await page.locator('button[aria-label="清空正文"]').isDisabled(), true);
  assert.equal(await page.locator('.title-clear').count(), 0);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(uiDir, 'clear-empty.png') });
  await app.close();
  app = null;
  ({ launched: app, first: page } = await launch());
  assert.equal(await page.locator('.title-input').inputValue(), '');
  assert.equal(await liveContent(id), '');
  assert.equal(await page.locator('.cm-placeholder').count(), 1, '空正文显示占位提示');
  assert.equal(await page.locator('button[aria-label="清空正文"]').isDisabled(), true);
  assert.equal(await page.locator('.title-clear').count(), 0);
  assert.equal(await page.locator('.undo-toast').count(), 0);
  assert.equal((await page.evaluate(() => window.notepp.notes.list())).length, 1);
  check('cleared body and title persist across relaunch; empty controls stay disabled/hidden');

  await app.close();
  app = null;
  results.ok = true;
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'clear-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log('CLEAR E2E PASSED (' + results.checks.length + ' checks). Profile: ' + profile);
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack || error);
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'clear-e2e.json'), JSON.stringify(results, null, 2), 'utf8');
  if (page) { try { await page.screenshot({ path: path.join(uiDir, 'clear-e2e-failure.png') }); } catch {} }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) { try { await app.close(); } catch {} }
}
