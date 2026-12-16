import fs from 'node:fs';
import path from 'node:path';
import type { ExportFormat, Note } from '../../shared/types';
import { buildMarkdownExport, buildTxtExport, suggestedFileName, uniqueFilePath } from './format';
import { buildDocxBuffer } from './docx';
import { renderPdfBuffer } from './pdf';

export async function renderExportBuffer(note: Note, format: ExportFormat): Promise<Buffer> {
  switch (format) {
    case 'md':
      return Buffer.from(buildMarkdownExport(note), 'utf8');
    case 'txt':
      return Buffer.from(buildTxtExport(note), 'utf8');
    case 'docx':
      return buildDocxBuffer(note);
    case 'pdf':
      return renderPdfBuffer(note);
  }
}

export async function writeExportToDirectory(
  note: Note,
  format: ExportFormat,
  directory: string,
): Promise<string> {
  fs.mkdirSync(directory, { recursive: true });
  const destination = uniqueFilePath(directory, suggestedFileName(note, format));
  const buffer = await renderExportBuffer(note, format);
  fs.writeFileSync(destination, buffer);
  return path.resolve(destination);
}

export { buildMarkdownExport, buildTxtExport, suggestedFileName, sanitizeFileStem, uniqueFilePath } from './format';
export { buildPrintableHtml, markdownToSafeHtml, plainTextFromMarkdown } from './convert';
export { buildDocxBuffer } from './docx';
