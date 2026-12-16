import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { Note } from '../../shared/types';
import { formatMinute } from '../../shared/time';
import { displayTitle } from '../../shared/title';

type AnyToken = Record<string, any> & { type?: string };
type InlineChild = TextRun | ExternalHyperlink;

const BODY_FONT = 'Microsoft YaHei';
const MONO_FONT = 'Cascadia Mono';
const INK = '1D1D1F';
const MUTED = '7C7972';
const ACCENT = '2F6BFF';

function safeLink(href: unknown): string {
  const value = String(href ?? '').trim();
  return /^(https?:|mailto:)/i.test(value) ? value : '#';
}

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, '');
}

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
  underline?: { color?: string };
}

function inlineRuns(tokens: AnyToken[] | undefined, style: RunStyle = {}, fallback = ''): InlineChild[] {
  if (!tokens || tokens.length === 0) {
    return fallback ? [new TextRun({ text: fallback, ...style })] : [];
  }
  const result: InlineChild[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'escape':
        if (token.tokens?.length) result.push(...inlineRuns(token.tokens, style, token.text ?? ''));
        else result.push(new TextRun({ text: token.text ?? '', ...style }));
        break;
      case 'strong':
        result.push(...inlineRuns(token.tokens, { ...style, bold: true }, token.text ?? ''));
        break;
      case 'em':
        result.push(...inlineRuns(token.tokens, { ...style, italics: true }, token.text ?? ''));
        break;
      case 'del':
        result.push(...inlineRuns(token.tokens, { ...style, strike: true }, token.text ?? ''));
        break;
      case 'link':
        result.push(
          new ExternalHyperlink({
            link: safeLink(token.href),
            children: inlineRuns(
              token.tokens,
              { ...style, color: '255FDD', underline: { color: '255FDD' } },
              token.text ?? '',
            ) as TextRun[],
          }),
        );
        break;
      case 'codespan':
        result.push(
          new TextRun({
            text: token.text ?? '',
            font: MONO_FONT,
            size: 18,
            color: '8A4726',
            shading: { type: ShadingType.CLEAR, fill: 'F5F2EC', color: 'auto' },
          }),
        );
        break;
      case 'image':
        result.push(new TextRun({ text: token.text ? `[图片：${token.text}]` : '[图片]', color: MUTED, italics: true, ...style }));
        break;
      case 'br':
        result.push(new TextRun({ text: '', break: 1 }));
        break;
      case 'html':
        result.push(new TextRun({ text: stripHtml(token.text ?? ''), ...style }));
        break;
      default:
        if (token.tokens?.length) result.push(...inlineRuns(token.tokens, style));
        else if (typeof token.text === 'string') result.push(new TextRun({ text: token.text, ...style }));
    }
  }
  return result;
}

function alignFor(align: unknown): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  return undefined;
}

function codeBlock(token: AnyToken): Paragraph {
  const lines = String(token.text ?? '').replace(/\n$/, '').split('\n');
  const children: TextRun[] = [];
  lines.forEach((line, index) => {
    children.push(new TextRun({ text: line || ' ', font: MONO_FONT, size: 18, color: '2B2A27' }));
    if (index < lines.length - 1) children.push(new TextRun({ text: '', break: 1 }));
  });
  return new Paragraph({
    children,
    spacing: { before: 120, after: 180, line: 300 },
    indent: { left: 160, right: 120 },
    shading: { type: ShadingType.CLEAR, fill: 'F4F2ED', color: 'auto' },
    border: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'E6E1D8' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'E6E1D8' },
      left: { style: BorderStyle.SINGLE, size: 4, color: 'E6E1D8' },
      right: { style: BorderStyle.SINGLE, size: 4, color: 'E6E1D8' },
    },
  });
}

function headingSize(depth: number): number {
  if (depth === 1) return 38;
  if (depth === 2) return 32;
  if (depth === 3) return 27;
  return 23;
}

function headingLevel(depth: number): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  switch (depth) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    case 4:
      return HeadingLevel.HEADING_4;
    case 5:
      return HeadingLevel.HEADING_5;
    default:
      return HeadingLevel.HEADING_6;
  }
}

function renderList(token: AnyToken, depth = 0): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  const items = (token.items ?? []) as AnyToken[];
  items.forEach((item, index) => {
    const prefix = token.ordered
      ? `${Number(token.start) || 1}+${index}. `
      : item.task
        ? `${item.checked ? '✓' : '○'} `
        : '• ';
    const itemTokens = (item.tokens ?? []) as AnyToken[];
    const firstContentIndex = itemTokens.findIndex((child) => child.type === 'paragraph' || child.type === 'text');
    const firstContent = firstContentIndex >= 0 ? itemTokens[firstContentIndex] : null;
    const contentTokens = firstContent?.tokens ?? [{ type: 'text', text: firstContent?.text ?? item.text ?? '' }];
    paragraphs.push(
      new Paragraph({
        children: [
          new TextRun({ text: prefix, color: token.ordered ? MUTED : ACCENT, bold: !token.ordered }),
          ...inlineRuns(contentTokens, { size: 21 }),
        ],
        spacing: { after: 80, line: 330 },
        indent: { left: 360 + depth * 320, hanging: 230 },
      }),
    );
    itemTokens.forEach((child, childIndex) => {
      if (childIndex === firstContentIndex) return;
      if (child.type === 'list') {
        paragraphs.push(...renderList(child, depth + 1));
      } else if (child.type === 'paragraph' || child.type === 'text') {
        paragraphs.push(
          new Paragraph({
            children: inlineRuns(child.tokens, { size: 21 }, child.text ?? ''),
            spacing: { after: 70, line: 330 },
            indent: { left: 360 + (depth + 1) * 320 },
          }),
        );
      }
    });
  });
  return paragraphs;
}

function renderTable(token: AnyToken): Table {
  const headers = (token.header ?? []) as AnyToken[];
  const rows = (token.rows ?? []) as AnyToken[][];
  const columns = Math.max(1, headers.length);
  const width = Math.floor(100 / columns);
  const makeCell = (cell: AnyToken, header: boolean, index: number): TableCell => {
    const tokens = cell.tokens ?? [{ type: 'text', text: cell.text ?? '' }];
    return new TableCell({
      width: { size: width, type: WidthType.PERCENTAGE },
      shading: header ? { type: ShadingType.CLEAR, fill: 'F4F1EA', color: 'auto' } : undefined,
      margins: { top: 90, bottom: 90, left: 110, right: 110 },
      children: [
        new Paragraph({
          alignment: alignFor(token.align?.[index]),
          spacing: { after: 0, line: 300 },
          children: inlineRuns(tokens, { bold: header, size: 19 }),
        }),
      ],
    });
  };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: headers.map((cell, index) => makeCell(cell, true, index)) }),
      ...rows.map(
        (row) => new TableRow({ children: row.map((cell, index) => makeCell(cell, false, index)) }),
      ),
    ],
  });
}

function renderBlocks(tokens: AnyToken[], context: 'normal' | 'quote' = 'normal', depth = 0): (Paragraph | Table)[] {
  const elements: (Paragraph | Table)[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'heading': {
        const headingDepth = Math.min(6, Math.max(1, Number(token.depth) || 1));
        elements.push(
          new Paragraph({
            heading: headingLevel(headingDepth),
            spacing: { before: headingDepth === 1 ? 320 : 260, after: 130, line: 320 },
            keepNext: true,
            children: inlineRuns(token.tokens, {
              bold: true,
              color: INK,
              size: headingSize(headingDepth),
              font: BODY_FONT,
            }, token.text ?? ''),
          }),
        );
        break;
      }
      case 'paragraph':
      case 'text':
        elements.push(
          new Paragraph({
            spacing: { after: context === 'quote' ? 80 : 160, line: 350 },
            indent: context === 'quote' ? { left: 380 } : undefined,
            border:
              context === 'quote'
                ? { left: { style: BorderStyle.SINGLE, size: 14, color: ACCENT, space: 14 } }
                : undefined,
            shading:
              context === 'quote'
                ? { type: ShadingType.CLEAR, fill: 'F7F5F0', color: 'auto' }
                : undefined,
            children: inlineRuns(token.tokens, { size: 21 }, token.text ?? ''),
          }),
        );
        break;
      case 'blockquote':
        elements.push(...renderBlocks(token.tokens ?? [], 'quote', depth + 1));
        break;
      case 'list':
        elements.push(...renderList(token, depth));
        break;
      case 'code':
        elements.push(codeBlock(token));
        break;
      case 'table':
        elements.push(renderTable(token));
        elements.push(new Paragraph({ spacing: { after: 100 }, children: [] }));
        break;
      case 'hr':
        elements.push(
          new Paragraph({
            spacing: { before: 120, after: 180 },
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'DDD8CE' } },
            children: [],
          }),
        );
        break;
      case 'html': {
        const text = stripHtml(String(token.text ?? '')).trim();
        if (text) {
          elements.push(
            new Paragraph({
              spacing: { after: 140, line: 340 },
              children: [new TextRun({ text, size: 21, color: INK })],
            }),
          );
        }
        break;
      }
      default:
        if (Array.isArray(token.tokens)) elements.push(...renderBlocks(token.tokens, context, depth));
        else if (typeof token.text === 'string' && token.text.trim()) {
          elements.push(
            new Paragraph({
              spacing: { after: 140, line: 340 },
              children: [new TextRun({ text: token.text, size: 21, color: INK })],
            }),
          );
        }
    }
  }
  return elements;
}

export async function buildDocxBuffer(note: Note): Promise<Buffer> {
  const tokens = (await import('marked')).marked.lexer(note.content ?? '', { gfm: true }) as unknown as AnyToken[];
  const title = displayTitle(note.title, note.content);
  const created = formatMinute(note.createdAt);
  const updated = formatMinute(note.updatedAt);
  const metadataText = `创建于 ${created}  ·  最后修改于 ${updated}`;
  const doc = new Document({
    creator: 'note++',
    lastModifiedBy: 'note++',
    title,
    description: `note++ 导出于 ${updated}`,
    customProperties: [
      { name: 'notepp_created_at', value: created },
      { name: 'notepp_updated_at', value: updated },
    ],
    styles: {
      default: {
        document: {
          run: { font: BODY_FONT, size: 21, color: INK },
          paragraph: { spacing: { line: 350, after: 160 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1080, right: 1080, bottom: 1080, left: 1080 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 80 },
                children: [new TextRun({ text: metadataText, size: 16, color: MUTED, font: BODY_FONT })],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({
            spacing: { after: 90 },
            children: [new TextRun({ text: 'note++', bold: true, color: ACCENT, size: 17, characterSpacing: 24 })],
          }),
          new Paragraph({
            spacing: { after: 130, line: 330 },
            children: [new TextRun({ text: title, bold: true, color: INK, size: 48, font: BODY_FONT })],
          }),
          new Paragraph({
            spacing: { after: 280, line: 300 },
            border: { bottom: { style: BorderStyle.SINGLE, size: 5, color: 'D9D5CC', space: 14 } },
            children: [new TextRun({ text: metadataText, size: 17, color: MUTED, font: BODY_FONT })],
          }),
          ...(renderBlocks(tokens).length
            ? renderBlocks(tokens)
            : [new Paragraph({ children: [new TextRun({ text: '这则笔记没有正文。', italics: true, color: MUTED })] })]),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}
