import { BrowserWindow } from 'electron';
import type { Note } from '../../shared/types';
import { buildPdfFooterTemplate, buildPrintableHtml } from './convert';

export async function renderPdfBuffer(note: Note): Promise<Buffer> {
  const html = buildPrintableHtml(note);
  const pdfWindow = new BrowserWindow({
    show: false,
    width: 820,
    height: 1120,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  try {
    const dataUrl = `data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`;
    await pdfWindow.loadURL(dataUrl);
    const pdf = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: false,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: buildPdfFooterTemplate(note),
      margins: { top: 0.56, bottom: 0.76, left: 0.72, right: 0.72 },
      preferCSSPageSize: false,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });
    return pdf;
  } finally {
    if (!pdfWindow.isDestroyed()) pdfWindow.destroy();
  }
}
