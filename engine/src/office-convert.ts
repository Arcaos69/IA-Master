// Conversion Word / Excel / PowerPoint (et OpenDocument) en texte Markdown, pour que l'IA puisse les lire.
// Fonctions pures et synchrones : elles tournent dans un Worker (voir office.ts) qui borne leur durée.
//
// Bibliothèques : fflate 0.8.2 (dézippage, sans dépendance) pour Word / PowerPoint / OpenDocument, lus à la main ;
// SheetJS 0.20.3 (version officielle du CDN SheetJS, la 0.18.5 de npm a des failles connues) pour Excel, ODS et .xls.
// Aucune macro n'est jamais exécutée ni lue : seuls les textes et les valeurs sont extraits.
import { unzipSync } from 'fflate';
import * as XLSX from 'xlsx';

import { descendants, elements, firstElement, parseXml, type XNode } from './office-xml.ts';

/** Taille décompressée maximale (contre les bombes zip). */
export const MAX_UNZIPPED_BYTES = 100 * 1024 * 1024;
/** Lignes lues par feuille Excel. */
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLS = 200;
/** Texte converti maximal (en caractères) : au-delà, « … tronqué ». */
export const MAX_OUTPUT_CHARS = 2_000_000;

const TRUNCATED = '\n\n… tronqué';

export type OfficeExt = 'docx' | 'odt' | 'xlsx' | 'xlsm' | 'xls' | 'ods' | 'pptx' | 'odp';

// ───────────── Zip ─────────────

/** Ouvre une archive zip en ne décompressant que les entrées voulues, avec un plafond de taille. */
function unzip(data: Uint8Array, wanted: (name: string) => boolean): Record<string, Uint8Array> {
  let total = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      if (!wanted(f.name)) return false;
      total += f.originalSize;
      if (f.originalSize > MAX_UNZIPPED_BYTES || total > MAX_UNZIPPED_BYTES) {
        throw new Error('Archive trop volumineuse une fois décompressée');
      }
      return true;
    },
  });
  let real = 0;
  for (const d of Object.values(files)) real += d.length;
  if (real > MAX_UNZIPPED_BYTES) throw new Error('Archive trop volumineuse une fois décompressée');
  return files;
}

/** Vérifie les tailles annoncées d'une archive sans rien décompresser (pour les formats lus par SheetJS). */
function checkZipSize(data: Uint8Array) {
  unzipSync(data, {
    filter: (f) => {
      if (f.originalSize > MAX_UNZIPPED_BYTES) throw new Error('Archive trop volumineuse une fois décompressée');
      return false;
    },
  });
}

const decoder = new TextDecoder('utf-8');
const text = (d: Uint8Array | undefined): string => (d ? decoder.decode(d) : '');

function xmlOf(files: Record<string, Uint8Array>, name: string): XNode {
  const d = files[name];
  if (!d) throw new Error(`« ${name} » est introuvable : ce n'est pas un fichier valide`);
  return parseXml(text(d));
}

// ───────────── Markdown ─────────────

const cleanCell = (s: string) => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

/** Tableau Markdown ; la première ligne sert d'en-tête. */
function markdownTable(rows: string[][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cleanCell(r[i] ?? '')).join(' | ')} |`;
  if (rows.length === 0) return '';
  return [line(rows[0]), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

function finish(parts: string[]): string {
  const out = parts.filter((p) => p !== '').join('\n\n').trim();
  return out.length > MAX_OUTPUT_CHARS ? out.slice(0, MAX_OUTPUT_CHARS) + TRUNCATED : out;
}

/** Nom affiché dans le texte : sur une seule ligne, sans caractère de mise en forme. */
const label = (s: string) => s.replace(/[\r\n\t`|#*]+/g, ' ').trim().slice(0, 100) || 'sans nom';

// ───────────── Word (.docx) ─────────────

function docxRuns(n: XNode): string {
  let s = '';
  for (const c of n.children) {
    if (typeof c === 'string') continue;
    switch (c.name) {
      case 'w:t':
        s += c.children.filter((x): x is string => typeof x === 'string').join('');
        break;
      case 'w:tab':
        s += '\t';
        break;
      case 'w:br':
      case 'w:cr':
        s += ' ';
        break;
      case 'w:pPr':
      case 'w:rPr':
      case 'w:delText':
      case 'w:instrText':
      case 'mc:Fallback':
        break;
      default:
        s += docxRuns(c);
    }
  }
  return s;
}

function headingLevel(p: XNode): number {
  const pPr = firstElement(p, 'w:pPr');
  if (!pPr) return 0;
  const style = firstElement(pPr, 'w:pStyle')?.attrs['w:val'] ?? '';
  const m = /^(?:heading|titre|titel|t[ií]tulo|rubrik)\s*([1-9])$/i.exec(style);
  if (m) return Number(m[1]);
  if (/^(title|titre|subtitle|sous-?titre)$/i.test(style)) return 1;
  const outline = firstElement(pPr, 'w:outlineLvl')?.attrs['w:val'];
  if (outline !== undefined && /^[0-8]$/.test(outline)) return Number(outline) + 1;
  return 0;
}

function docxParagraph(p: XNode): string {
  const t = docxRuns(p).replace(/[ \t]+/g, ' ').trim();
  if (!t) return '';
  const level = headingLevel(p);
  if (level) return `${'#'.repeat(Math.min(level, 6))} ${t}`;
  const numPr = firstElement(firstElement(p, 'w:pPr') ?? p, 'w:numPr');
  if (numPr) {
    const lvl = Number(firstElement(numPr, 'w:ilvl')?.attrs['w:val'] ?? 0) || 0;
    return `${'  '.repeat(Math.min(lvl, 8))}- ${t}`;
  }
  return t;
}

function docxTable(tbl: XNode): string {
  const rows = elements(tbl, 'w:tr').map((tr) =>
    elements(tr, 'w:tc').map((tc) =>
      descendants(tc, 'w:p')
        .map((p) => docxRuns(p))
        .filter((x) => x.trim())
        .join(' '),
    ),
  );
  return markdownTable(rows);
}

function docxBlocks(container: XNode, out: string[]) {
  for (const c of container.children) {
    if (typeof c === 'string') continue;
    if (c.name === 'w:p') out.push(docxParagraph(c));
    else if (c.name === 'w:tbl') out.push(docxTable(c));
    else if (c.name === 'w:sdt') {
      const content = firstElement(c, 'w:sdtContent');
      if (content) docxBlocks(content, out);
    } else if (c.name === 'w:customXml' || c.name === 'w:ins' || c.name === 'w:smartTag') docxBlocks(c, out);
  }
}

/** Fusionne les paragraphes de liste consécutifs (une seule ligne vide entre blocs, pas entre éléments de liste). */
function joinBlocks(blocks: string[]): string {
  let out = '';
  let prev = '';
  for (const b of blocks) {
    if (b === '') continue;
    const item = /^ *- /.test(b);
    out += out === '' ? b : item && /^ *- /.test(prev) ? `\n${b}` : `\n\n${b}`;
    prev = b;
  }
  return out;
}

function convertDocx(data: Uint8Array): string {
  const files = unzip(data, (n) => n === 'word/document.xml');
  const body = firstElement(xmlOf(files, 'word/document.xml'), 'w:document');
  const b = body && firstElement(body, 'w:body');
  if (!b) throw new Error('Document Word illisible');
  const blocks: string[] = [];
  docxBlocks(b, blocks);
  return finish([joinBlocks(blocks)]);
}

// ───────────── OpenDocument (.odt, .odp) ─────────────

function odfInline(n: XNode): string {
  let s = '';
  for (const c of n.children) {
    if (typeof c === 'string') {
      s += c;
      continue;
    }
    switch (c.name) {
      case 'text:s':
        s += ' '.repeat(Math.min(Number(c.attrs['text:c'] ?? 1) || 1, 50));
        break;
      case 'text:tab':
        s += '\t';
        break;
      case 'text:line-break':
        s += ' ';
        break;
      case 'office:annotation':
      case 'text:note':
        break;
      default:
        s += odfInline(c);
    }
  }
  return s;
}

function odfBlocks(container: XNode, out: string[], depth = 0) {
  for (const c of container.children) {
    if (typeof c === 'string') continue;
    switch (c.name) {
      case 'text:h': {
        const t = odfInline(c).trim();
        if (t) out.push(`${'#'.repeat(Math.min(Number(c.attrs['text:outline-level'] ?? 1) || 1, 6))} ${t}`);
        break;
      }
      case 'text:p': {
        const t = odfInline(c).trim();
        if (t) out.push(depth > 0 ? `${'  '.repeat(Math.min(depth - 1, 8))}- ${t}` : t);
        break;
      }
      case 'text:list':
      case 'text:list-item':
      case 'text:list-header':
        odfBlocks(c, out, c.name === 'text:list' ? depth + 1 : depth);
        break;
      case 'table:table': {
        const rows = descendants(c, 'table:table-row').map((tr) =>
          elements(tr, 'table:table-cell').map((tc) => {
            const cell: string[] = [];
            odfBlocks(tc, cell);
            return cell.join(' ');
          }),
        );
        out.push(markdownTable(rows));
        break;
      }
      case 'office:text':
      case 'text:section':
      case 'text:table-of-content':
      case 'text:index-body':
        odfBlocks(c, out, depth);
        break;
      default:
    }
  }
}

function convertOdt(data: Uint8Array): string {
  const files = unzip(data, (n) => n === 'content.xml');
  const doc = xmlOf(files, 'content.xml');
  const body = descendants(doc, 'office:text', true)[0];
  if (!body) throw new Error('Document OpenDocument illisible');
  const blocks: string[] = [];
  odfBlocks(body, blocks);
  return finish([joinBlocks(blocks)]);
}

function convertOdp(data: Uint8Array): string {
  const files = unzip(data, (n) => n === 'content.xml');
  const doc = xmlOf(files, 'content.xml');
  const pres = descendants(doc, 'office:presentation', true)[0];
  if (!pres) throw new Error('Présentation OpenDocument illisible');
  const parts: string[] = [];
  for (const [i, page] of elements(pres, 'draw:page').entries()) {
    const slide: string[] = [`## Diapositive ${i + 1}`];
    const notes: string[] = [];
    const visit = (n: XNode, inNotes: boolean) => {
      for (const c of n.children) {
        if (typeof c === 'string') continue;
        if (c.name === 'presentation:notes') visit(c, true);
        else if (c.name === 'text:p' || c.name === 'text:h') {
          const t = odfInline(c).trim();
          if (t) (inNotes ? notes : slide).push(t);
        } else visit(c, inNotes);
      }
    };
    visit(page, false);
    if (notes.length) slide.push('**Notes du présentateur :**', ...notes);
    parts.push(slide.join('\n\n'));
  }
  return finish(parts);
}

// ───────────── PowerPoint (.pptx) ─────────────

function pptxParagraph(p: XNode): string {
  let s = '';
  const visit = (n: XNode) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.name === 'a:t') s += c.children.filter((x): x is string => typeof x === 'string').join('');
      else if (c.name === 'a:br') s += ' ';
      else if (c.name !== 'a:pPr' && c.name !== 'a:rPr') visit(c);
    }
  };
  visit(p);
  return s.replace(/[ \t]+/g, ' ').trim();
}

/** Textes d'une diapositive (ou de ses notes) : paragraphes et tableaux, dans l'ordre du document. */
function pptxLines(root: XNode, skipPlaceholders: string[] = []): { title: string; lines: string[] } {
  const lines: string[] = [];
  let title = '';
  const visit = (n: XNode) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.name === 'p:sp') {
        const ph = descendants(c, 'p:ph', true)[0]?.attrs.type ?? '';
        if (skipPlaceholders.includes(ph)) continue;
        const paras = descendants(c, 'a:p').map(pptxParagraph).filter((x) => x);
        if ((ph === 'title' || ph === 'ctrTitle') && !title) title = paras.join(' ');
        else lines.push(...paras);
      } else if (c.name === 'a:tbl') {
        lines.push(
          markdownTable(
            elements(c, 'a:tr').map((tr) =>
              elements(tr, 'a:tc').map((tc) => descendants(tc, 'a:p').map(pptxParagraph).filter((x) => x).join(' ')),
            ),
          ),
        );
      } else visit(c);
    }
  };
  visit(root);
  return { title, lines };
}

const num = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0);

type Rel = { id: string; type: string; path: string };

function relationships(files: Record<string, Uint8Array>, relsPath: string, baseDir: string): Rel[] {
  const list: Rel[] = [];
  const d = files[relsPath];
  if (!d) return list;
  for (const r of descendants(parseXml(text(d)), 'Relationship')) {
    const target = r.attrs.Target ?? '';
    // Chemins relatifs au dossier de la partie ; les liens externes sont ignorés.
    if (!target || r.attrs.TargetMode === 'External') continue;
    const parts = (target.startsWith('/') ? target.slice(1) : `${baseDir}/${target}`).split('/');
    const norm: string[] = [];
    for (const part of parts) {
      if (part === '..') norm.pop();
      else if (part && part !== '.') norm.push(part);
    }
    list.push({ id: r.attrs.Id ?? '', type: r.attrs.Type ?? '', path: norm.join('/') });
  }
  return list;
}

function convertPptx(data: Uint8Array): string {
  const files = unzip(data, (n) => /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(n) || /^ppt\/(_rels\/presentation\.xml|slides\/_rels\/[^/]+\.xml)\.rels$/.test(n) || n === 'ppt/presentation.xml');
  // Ordre des diapositives : celui de presentation.xml, sinon l'ordre numérique des fichiers.
  let slidePaths = Object.keys(files).filter((n) => /^ppt\/slides\/[^/]+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  if (slidePaths.length === 0) throw new Error('Aucune diapositive trouvée : ce n\'est pas un fichier PowerPoint valide');
  if (files['ppt/presentation.xml']) {
    const rels = relationships(files, 'ppt/_rels/presentation.xml.rels', 'ppt');
    const byId = new Map(rels.map((r) => [r.id, r.path]));
    const ordered = descendants(parseXml(text(files['ppt/presentation.xml'])), 'p:sldId')
      .map((s) => byId.get(s.attrs['r:id'] ?? ''))
      .filter((p): p is string => !!p && !!files[p]);
    if (ordered.length) slidePaths = ordered;
  }
  const parts: string[] = [];
  for (const [i, path] of slidePaths.entries()) {
    const { title, lines } = pptxLines(parseXml(text(files[path])), ['sldNum', 'dt', 'ftr', 'hdr']);
    const slide = [`## Diapositive ${i + 1}`];
    if (title) slide.push(`### ${title}`);
    slide.push(...lines);
    // Notes du présentateur : la partie « notesSlide » liée à la diapositive.
    const file = path.slice(path.lastIndexOf('/') + 1);
    const rels = relationships(files, `ppt/slides/_rels/${file}.rels`, 'ppt/slides');
    const notesPath = rels.find((r) => r.type.endsWith('/notesSlide'))?.path;
    if (notesPath && files[notesPath]) {
      const notes = pptxLines(parseXml(text(files[notesPath])), ['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']).lines;
      if (notes.length) slide.push('**Notes du présentateur :**', ...notes);
    }
    parts.push(slide.join('\n\n'));
  }
  return finish(parts);
}

// ───────────── Excel (.xlsx, .xlsm, .xls, .ods) ─────────────

function convertSheets(data: Uint8Array): string {
  // Un classeur zippé (xlsx, ods, ou xls mal nommé) : on vérifie d'abord les tailles annoncées.
  if (data[0] === 0x50 && data[1] === 0x4b) checkZipSize(data);
  // Pas de macros (bookVBA), pas de styles : on veut les valeurs et les formules. `sheetRows` borne la lecture.
  const wb = XLSX.read(data, { type: 'array', cellFormula: true, cellStyles: false, bookVBA: false, sheetRows: MAX_SHEET_ROWS + 1 });
  const parts: string[] = [];
  const hidden = (wb.Workbook?.Sheets ?? []) as { Hidden?: number }[];
  for (const [i, name] of (wb.SheetNames as string[]).entries()) {
    const ws = wb.Sheets[name];
    const head = `## Feuille : ${label(name)}${hidden[i]?.Hidden ? ' (masquée)' : ''}`;
    if (!ws || !ws['!ref']) {
      parts.push(`${head}\n\n(vide)`);
      continue;
    }
    const range = XLSX.utils.decode_range(ws['!ref']);
    const full = ws['!fullref'] ? XLSX.utils.decode_range(ws['!fullref']) : range;
    const lastCol = Math.min(range.e.c, range.s.c + MAX_SHEET_COLS - 1);
    const rows: string[][] = [];
    for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + MAX_SHEET_ROWS - 1); r++) {
      const row: string[] = [String(r + 1)];
      let any = false;
      for (let c = range.s.c; c <= lastCol; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        let t = '';
        if (cell) {
          t = String(cell.w ?? cell.v ?? '');
          if (cell.f) t = `${t} (=${String(cell.f)})`;
          if (t !== '') any = true;
        }
        row.push(t);
      }
      if (any) rows.push(row);
    }
    const header = ['', ...Array.from({ length: lastCol - range.s.c + 1 }, (_, k) => XLSX.utils.encode_col(range.s.c + k))];
    const truncated = full.e.r > range.s.r + MAX_SHEET_ROWS - 1 || full.e.c > lastCol;
    const table = rows.length ? markdownTable([header, ...rows]) : '(vide)';
    parts.push(`${head} (${ws['!ref']})\n\n${table}${truncated ? `\n\n… tronqué (${MAX_SHEET_ROWS} lignes et ${MAX_SHEET_COLS} colonnes au maximum)` : ''}`);
  }
  if (parts.length === 0) throw new Error('Classeur sans feuille');
  return finish(parts);
}

// ───────────── Entrée ─────────────

/** Convertit un fichier Office en Markdown. Lève une erreur si le fichier est abîmé, protégé ou trop gros. */
export function convertOfficeBytes(data: Uint8Array, ext: string): string {
  switch (ext.toLowerCase()) {
    case 'docx':
      return convertDocx(data);
    case 'odt':
      return convertOdt(data);
    case 'pptx':
      return convertPptx(data);
    case 'odp':
      return convertOdp(data);
    case 'xlsx':
    case 'xlsm':
    case 'ods':
    case 'xls':
      return convertSheets(data);
    default:
      throw new Error(`Format « ${ext} » non pris en charge`);
  }
}
