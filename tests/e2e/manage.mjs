import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-manage-e2e-'));
const dataDir = path.join(profile, 'data');
const notesDir = path.join(dataDir, 'notes');
const uiDir = path.join(root, 'artifacts', 'ui');
const acceptanceDir = path.join(root, 'artifacts', 'acceptance');
fs.mkdirSync(notesDir, { recursive: true });
fs.mkdirSync(uiDir, { recursive: true });
fs.mkdirSync(acceptanceDir, { recursive: true });

const pad = (value) => String(value).padStart(2, '0');
function isoLocal(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.trunc(abs / 60))}:${pad(abs % 60)}`;
}
function parseNoteFile(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error('missing frontmatter');
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (item) fields[item[1]] = JSON.parse(item[2]);
  }
  return { fields, body: match[2].replace(/^\n/, '') };
}
function seedNote(id, title, body, createdAt, updatedAt) {
  const lines = [
    '---',
    `id: ${JSON.stringify(id)}`,
    `title: ${JSON.stringify(title)}`,
    'titleExplicit: true',
    `createdAt: ${JSON.stringify(isoLocal(createdAt))}`,
    `updatedAt: ${JSON.stringify(isoLocal(updatedAt))}`,
    '---',
    '',
    body,
  ];
  fs.writeFileSync(path.join(notesDir, `${id}.md`), lines.join('\n'), 'utf8');
}
function notePath(id) {
  return path.join(notesDir, `${id}.md`);
}

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const now = new Date();
const bodyA = '# 项目记录\n\n项目正文的第一行。\n\n需要更新的旧内容。';
const bodyB = '# 读书摘记\n\n摘记正文的原始段落。';
const bodyC = '# 周末清单\n\n周末要去散步。';
seedNote(ID_A, '项目记录', bodyA, new Date(now.getTime() - 4 * 60_000), new Date(now.getTime() - 60_000));
seedNote(ID_B, '读书摘记', bodyB, new Date(now.getTime() - 5 * 60_000), new Date(now.getTime() - 2 * 60_000));
seedNote(ID_C, '周末清单', bodyC, new Date(now.getTime() - 6 * 60_000), new Date(now.getTime() - 3 * 60_000));

const env = { ...process.env, NOTEPP_DATA_DIR: dataDir, NOTEPP_DISABLE_VOICE: '1' };
const results = { startedAt: new Date().toISOString(), checks: [] };
let app = null;
let page = null;
let pageErrors = [];
function check(name, detail = '') {
  results.checks.push({ name, detail });
  console.log('PASS ' + name + (detail ? ' — ' + detail : ''));
}
async function launch() {
  pageErrors = [];
  const launched = await electron.launch({ args: ['.'], cwd: root, env });
  const first = await launched.firstWindow();
  first.on('pageerror', (error) => pageErrors.push(error.message));
  await first.waitForSelector('.topbar', { state: 'attached', timeout: 15000 });
  await first.waitForSelector('.title-input', { timeout: 15000 });
  await first.waitForTimeout(300);
  return { launched, first };
}
async function waitSaved(target) {
  await target.waitForFunction(() => document.querySelector('.save-orb')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
  await target.waitForTimeout(180);
}
async function listNotes(target) {
  return target.evaluate(() => window.notepp.notes.list());
}
function mdFiles() {
  return fs.readdirSync(notesDir).filter((name) => name.endsWith('.md')).sort();
}
function actionButton(id, action) {
  return page.locator(`button[data-note-action="${action}"][data-note-id="${id}"]`);
}
function entryFor(id) {
  return page.locator('.note-entry').filter({ has: actionButton(id, 'edit') });
}
async function revealAction(id, action) {
  await entryFor(id).hover();
  await page.waitForTimeout(180);
  return actionButton(id, action);
}
async function clickAction(id, action) {
  const button = await revealAction(id, action);
  await button.click();
}
async function actionsOpacity(id) {
  return entryFor(id).locator('.note-row-actions').evaluate((element) => getComputedStyle(element).opacity);
}
async function openHistory() {
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(360);
}

try {
  ({ launched: app, first: page } = await launch());
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A, ID_B, ID_C]);
  assert.equal(await page.locator('.title-input').inputValue(), '项目记录');

  const invalidIdError = await page.evaluate(() => window.notepp.notes.remove('short').then(() => '', (error) => String(error?.message ?? error)));
  assert.match(invalidIdError, /无效的笔记编号/);
  const missingRemoved = await page.evaluate(() => window.notepp.notes.remove('00000000-0000-4000-8000-000000000000'));
  assert.equal(missingRemoved, false);
  assert.deepEqual(mdFiles(), [`${ID_A}.md`, `${ID_B}.md`, `${ID_C}.md`].sort());
  check('notes.remove rejects invalid ids and returns false for an unknown note without touching files');

  // AC-1: row actions exist, reveal on hover and keyboard focus, and Edit opens with focus in the body.
  await openHistory();
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['项目记录', '读书摘记', '周末清单']);
  assert.equal(await page.locator('.note-entry').count(), 3);
  for (const id of [ID_A, ID_B, ID_C]) {
    assert.equal(await actionButton(id, 'edit').getAttribute('aria-label'), `编辑「${await page.locator('.note-entry').filter({ has: actionButton(id, 'edit') }).locator('.note-row-title').innerText()}」`);
    assert.ok((await actionButton(id, 'delete').getAttribute('title')) === '删除笔记');
  }
  assert.equal(await actionsOpacity(ID_B), '0');
  await entryFor(ID_A).hover();
  await page.waitForTimeout(200);
  assert.equal(await actionsOpacity(ID_A), '1');
  const editIconCount = await actionButton(ID_A, 'edit').locator('svg').count();
  const deleteIconCount = await actionButton(ID_A, 'delete').locator('svg').count();
  assert.equal(editIconCount, 1);
  assert.equal(deleteIconCount, 1);
  await page.screenshot({ path: path.join(uiDir, 'manage-history-actions.png') });
  await actionButton(ID_B, 'delete').focus();
  await page.waitForTimeout(200);
  assert.equal(await actionsOpacity(ID_B), '1');
  check('history rows expose edit/delete icon buttons that reveal on hover and keyboard focus');

  const originalBounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  await app.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0].setBounds({ ...bounds, width: 380, height: 480 });
  }, originalBounds);
  await page.waitForTimeout(420);
  const narrow = await page.evaluate(() => {
    const rect = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width, height: box.height };
    };
    return {
      innerWidth,
      drawer: rect('.history-drawer'),
      entry: rect('.note-entry'),
      title: rect('.note-entry .note-row-title'),
      dates: rect('.note-entry .note-row-dates'),
      actions: rect('.note-entry .note-row-actions'),
    };
  });
  assert.ok(narrow.drawer.left >= 0 && narrow.drawer.right <= narrow.innerWidth);
  assert.ok(narrow.entry.right <= narrow.drawer.right + 0.5);
  assert.ok(narrow.actions.right <= narrow.entry.right + 0.5);
  assert.ok(narrow.actions.width > 40 && narrow.actions.height > 0);
  assert.ok(narrow.title.width >= 160, `title too narrow at 380px: ${narrow.title.width}`);
  assert.ok(narrow.dates.width > 40 && narrow.dates.right <= narrow.actions.left + 0.5, 'dates overlap actions');
  await page.screenshot({ path: path.join(uiDir, 'manage-history-narrow.png') });
  await clickAction(ID_B, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  const narrowConfirm = await page.evaluate(() => {
    const rect = (selector) => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width, height: box.height };
    };
    return {
      innerWidth,
      drawer: rect('.history-drawer'),
      confirm: rect('.note-delete-confirm'),
      question: rect('.note-delete-question'),
      actions: rect('.note-delete-actions'),
    };
  });
  assert.ok(narrowConfirm.drawer.left >= 0 && narrowConfirm.drawer.right <= narrowConfirm.innerWidth);
  assert.ok(narrowConfirm.confirm.left >= narrowConfirm.drawer.left && narrowConfirm.confirm.right <= narrowConfirm.drawer.right + 0.5);
  assert.ok(narrowConfirm.actions.right <= narrowConfirm.confirm.right + 0.5);
  assert.ok(narrowConfirm.actions.width > 80 && narrowConfirm.actions.height > 0);
  assert.ok(narrowConfirm.question.width >= 80 && narrowConfirm.question.right <= narrowConfirm.actions.left + 0.5);
  await page.screenshot({ path: path.join(uiDir, 'manage-delete-confirm-narrow.png') });
  await page.locator('.note-cancel-delete').click();
  await page.waitForFunction(() => !document.querySelector('.note-delete-confirm'));
  await page.waitForTimeout(140);
  await app.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0].setBounds(bounds);
  }, originalBounds);
  await page.waitForTimeout(450);
  check('row title, dates, actions, and confirmation fit inside a 380px-wide drawer', `title=${Math.round(narrow.title.width)}px question=${Math.round(narrowConfirm.question.width)}px`);

  await clickAction(ID_B, 'edit');
  await page.waitForFunction(() => {
    const title = document.querySelector('.title-input');
    const active = document.activeElement;
    return title && title.value === '读书摘记' && !document.querySelector('.history-drawer')?.classList.contains('open') && active?.classList.contains('cm-content');
  }, null, { timeout: 8000 });
  assert.match(await page.locator('.cm-content').innerText(), /摘记正文的原始段落/);
  check('Edit opens the chosen note, closes history, and focuses the body editor');

  const appended = '\n\n编辑后的补充。';
  await page.keyboard.insertText(appended);
  await waitSaved(page);
  let savedB = parseNoteFile(fs.readFileSync(notePath(ID_B), 'utf8'));
  assert.equal(savedB.body, bodyB + appended);
  assert.equal(savedB.fields.title, '读书摘记');
  await page.locator('.title-input').fill('读书摘记（修订）');
  await waitSaved(page);
  savedB = parseNoteFile(fs.readFileSync(notePath(ID_B), 'utf8'));
  assert.equal(savedB.fields.title, '读书摘记（修订）');
  assert.equal(savedB.fields.titleExplicit, true);
  assert.equal(savedB.body, bodyB + appended);
  assert.equal((await page.evaluate((id) => window.notepp.notes.get(id), ID_B)).title, '读书摘记（修订）');
  check('editing after Edit saves both the appended body and the revised title to disk');

  // AC-3: deleting the current note stops at the confirmation gate and falls back to the most recent remaining note.
  await openHistory();
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['读书摘记（修订）', '项目记录', '周末清单']);
  await clickAction(ID_B, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  await page.waitForTimeout(100);
  assert.match(await page.locator('.note-delete-question').innerText(), /^删除「读书摘记（修订）」？$/);
  assert.equal(await page.locator('.note-confirm-delete').innerText(), '确认删除');
  assert.equal(await page.locator('.note-cancel-delete').innerText(), '取消');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('note-confirm-delete')), true);
  assert.equal(fs.existsSync(notePath(ID_B)), true, 'the file must remain until confirmation');
  await page.screenshot({ path: path.join(uiDir, 'manage-delete-confirm.png') });
  await page.locator('.note-confirm-delete').click();
  const unlinkDeadline = Date.now() + 3000;
  while (fs.existsSync(notePath(ID_B)) && Date.now() < unlinkDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(fs.existsSync(notePath(ID_B)), false, 'the file is unlinked before the fallback editor swaps in');
  const titleAtLateEdit = await page.evaluate(() => {
    document.querySelector('.cm-content')?.focus();
    return document.querySelector('.title-input')?.value;
  });
  assert.equal(titleAtLateEdit, '读书摘记（修订）', 'late input should target the draft that is still on screen');
  await page.keyboard.insertText('LATE-INPUT');
  await page.waitForFunction(() => {
    const title = document.querySelector('.title-input');
    return title?.value === '项目记录' && !document.querySelector('.history-drawer')?.classList.contains('open') && document.activeElement?.classList.contains('cm-content');
  }, null, { timeout: 8000 });
  assert.match(await page.locator('.cm-content').innerText(), /项目正文的第一行/);
  assert.equal(fs.existsSync(notePath(ID_B)), false);
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A, ID_C]);
  check('confirming delete on the current note removes its file and opens the latest remaining note');

  await page.waitForTimeout(700);
  assert.equal(fs.existsSync(notePath(ID_B)), false, 'late typing must not recreate the deleted file');
  assert.equal(await page.evaluate((id) => window.notepp.notes.get(id), ID_B), null);
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A, ID_C]);
  assert.equal(parseNoteFile(fs.readFileSync(notePath(ID_A), 'utf8')).body, bodyA);
  const lateChange = await page.evaluate((id) => window.notepp.notes.change(id, 'LATE-IPC'), ID_B);
  assert.deepEqual(lateChange, { summary: null, created: false });
  const lateTitle = await page.evaluate((id) => window.notepp.notes.setTitle(id, '迟到标题'), ID_B);
  assert.deepEqual(lateTitle, { summary: null, created: false });
  await page.waitForTimeout(550);
  assert.equal(fs.existsSync(notePath(ID_B)), false, 'late IPC edits must not recreate the deleted file');
  assert.equal(await page.evaluate((id) => window.notepp.notes.get(id), ID_B), null);
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A, ID_C]);
  check('late typing and late IPC edits cannot resurrect a deleted current note');

  // AC-2 / AC-3: cancel and Esc never delete; confirming an older note keeps the current draft intact.
  await openHistory();
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['项目记录', '周末清单']);
  await clickAction(ID_C, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  assert.match(await page.locator('.note-delete-question').innerText(), /^删除「周末清单」？$/);
  assert.equal(fs.existsSync(notePath(ID_C)), true);
  await page.locator('.note-cancel-delete').click();
  await page.waitForFunction(() => !document.querySelector('.note-delete-confirm'));
  await page.waitForTimeout(120);
  assert.equal(fs.existsSync(notePath(ID_C)), true);
  assert.equal(await page.locator('.note-row').count(), 2);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-note-action')), 'delete');
  assert.equal(await actionsOpacity(ID_C), '1');
  check('cancel in the inline confirmation restores the row and keeps the file');

  await clickAction(ID_C, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.note-delete-confirm'));
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.history-drawer').evaluate((element) => element.classList.contains('open')), true);
  assert.equal(fs.existsSync(notePath(ID_C)), true);
  assert.equal(await page.locator('.note-row').count(), 2);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-note-action')), 'delete');
  check('Esc cancels a pending delete without closing history or touching the file');

  await clickAction(ID_C, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  await page.locator('.note-confirm-delete').click();
  await page.waitForFunction(() => !document.querySelector('.note-delete-confirm') && document.querySelectorAll('.note-row').length === 1);
  assert.equal(fs.existsSync(notePath(ID_C)), false);
  assert.equal(fs.existsSync(notePath(ID_A)), true);
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A]);
  assert.equal(await page.locator('.history-drawer').evaluate((element) => element.classList.contains('open')), true);
  assert.equal(await page.locator('.title-input').inputValue(), '项目记录');
  assert.match(await page.locator('.cm-content').innerText(), /项目正文的第一行/);
  await page.locator('.search-input').fill('周末要去散步');
  await page.waitForFunction(() => document.querySelector('.history-empty')?.textContent?.includes('没有找到'));
  assert.equal(await page.locator('.note-row').count(), 0);
  await page.locator('.search-input').fill('');
  await page.waitForFunction(() => document.querySelectorAll('.note-row').length === 1);
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['项目记录']);
  check('confirming delete removes the note from history, search, and disk while the current note stays open');

  // AC-4: a disk removal failure keeps the note, its search entry, and focus on the confirmation.
  const savedAContent = fs.readFileSync(notePath(ID_A), 'utf8');
  fs.unlinkSync(notePath(ID_A));
  fs.mkdirSync(notePath(ID_A));
  fs.writeFileSync(path.join(notePath(ID_A), 'blocker'), 'x', 'utf8');
  await clickAction(ID_A, 'delete');
  await page.waitForSelector('.note-delete-confirm');
  await page.locator('.note-confirm-delete').click();
  await page.waitForSelector('.error-pill', { timeout: 6000 });
  assert.match(await page.locator('.error-pill').innerText(), /删除失败/);
  await page.waitForFunction(() => document.activeElement?.classList.contains('note-confirm-delete'), null, { timeout: 2000 });
  assert.equal(await page.locator('.note-confirm-delete').innerText(), '确认删除');
  assert.equal(await page.locator('.note-cancel-delete').isEnabled(), true);
  assert.deepEqual((await listNotes(page)).map((note) => note.id), [ID_A]);
  assert.deepEqual(await page.evaluate(() => window.notepp.notes.search('项目正文').then((items) => items.map((item) => item.id))), [ID_A]);
  assert.equal(await page.locator('.title-input').inputValue(), '项目记录');
  await page.screenshot({ path: path.join(uiDir, 'manage-delete-error.png') });
  await page.locator('button[aria-label="关闭提示"]').click();
  await page.waitForFunction(() => !document.querySelector('.error-pill'));
  fs.rmSync(notePath(ID_A), { recursive: true, force: true });
  fs.writeFileSync(notePath(ID_A), savedAContent, 'utf8');
  check('a failed disk deletion shows an error, keeps the note searchable, and returns focus to confirmation');

  // AC-3: deleting the last note yields a fresh blank draft that is not resurrected by debounce or relaunch.
  await page.locator('.note-confirm-delete').click();
  await page.waitForFunction(() => {
    const title = document.querySelector('.title-input');
    return title?.value === '' && !document.querySelector('.history-drawer')?.classList.contains('open') && document.activeElement?.classList.contains('title-input');
  }, null, { timeout: 8000 });
  assert.deepEqual(await listNotes(page), []);
  assert.deepEqual(mdFiles(), []);
  assert.equal(await page.locator('.error-pill').count(), 0);
  assert.equal((await page.locator('.cm-placeholder').textContent())?.trim(), '此刻，想记下什么？');
  await page.waitForTimeout(650);
  assert.deepEqual(mdFiles(), []);
  assert.deepEqual(await listNotes(page), []);
  check('deleting the last note opens a blank draft, focuses the title, and leaves no file behind');

  await app.close();
  app = null;
  ({ launched: app, first: page } = await launch());
  assert.deepEqual(await listNotes(page), []);
  assert.deepEqual(mdFiles(), []);
  assert.equal(await page.locator('.title-input').inputValue(), '');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('title-input')), true);
  assert.equal(await page.locator('.note-row').count(), 0);
  check('relaunch after deleting every note starts from an empty unwritten draft');

  await page.keyboard.insertText('重新开始');
  await waitSaved(page);
  const created = await listNotes(page);
  assert.equal(created.length, 1);
  assert.equal(created[0].title, '重新开始');
  assert.ok(![ID_A, ID_B, ID_C].includes(created[0].id));
  assert.deepEqual(mdFiles(), [`${created[0].id}.md`]);
  assert.deepEqual(pageErrors, []);
  check('the post-delete blank draft can be written and saved as a new note', created[0].id);

  results.ok = true;
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'manage-e2e-results.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log('MANAGE E2E PASSED (' + results.checks.length + ' checks). Profile: ' + profile);
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack || error);
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, 'manage-e2e-results.json'), JSON.stringify(results, null, 2), 'utf8');
  if (page) {
    try { await page.screenshot({ path: path.join(uiDir, 'manage-e2e-failure.png') }); } catch {}
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) { try { await app.close(); } catch {} }
}
