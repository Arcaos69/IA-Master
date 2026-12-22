/**
 * Lecture du Markdown des réponses d'IA (gras, italique, titres, listes, tableaux GFM, citations, liens).
 * Produit un arbre de données simple, sans HTML : l'écran le dessine avec ses propres composants, donc aucun
 * HTML écrit par une IA ne peut s'exécuter. Les blocs de code ``` sont découpés avant, par splitCodeBlocks.
 * Pensé pour le texte qui s'écrit : un morceau pas encore fermé (« **gra ») reste affiché tel quel.
 */

export type MdInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: MdInline[] }
  | { kind: 'em'; children: MdInline[] }
  | { kind: 'strike'; children: MdInline[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; children: MdInline[] }
  | { kind: 'break' };

export type MdAlign = 'left' | 'center' | 'right' | null;

export type MdListItem = {
  /** Profondeur d'imbrication, 0 pour le premier niveau. */
  depth: number;
  /** « 1. », « 2. »… pour une liste numérotée, null pour une puce. */
  number: number | null;
  /** Case à cocher « - [ ] » / « - [x] », null sinon. */
  checked: boolean | null;
  content: MdInline[];
};

export type MdBlock =
  | { kind: 'paragraph'; content: MdInline[] }
  | { kind: 'heading'; level: number; content: MdInline[] }
  | { kind: 'list'; items: MdListItem[] }
  | { kind: 'table'; align: MdAlign[]; header: MdInline[][]; rows: MdInline[][][] }
  | { kind: 'quote'; blocks: MdBlock[] }
  | { kind: 'rule' };

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM = /^([ \t]*)([-*+]|(\d{1,9})[.)])(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const TABLE_SEPARATOR = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** Liens qu'on accepte d'ouvrir : web et e-mail. Le reste (javascript:, data:…) reste du texte. */
export function safeLinkHref(href: string): string | null {
  const h = href.trim();
  if (/^https?:\/\/[^\s]+$/i.test(h) || /^mailto:[^\s]+$/i.test(h)) return h;
  return null;
}

function indentWidth(s: string): number {
  let w = 0;
  for (const c of s) w += c === '\t' ? 4 : 1;
  return w;
}

function isTableRow(line: string): boolean {
  return line.includes('|');
}

/** Début de tableau GFM : ligne d'en-tête puis séparateur avec autant de colonnes. */
function startsTable(line: string, next: string | undefined): boolean {
  return (
    isTableRow(line) &&
    next !== undefined &&
    next.includes('-') &&
    TABLE_SEPARATOR.test(next) &&
    splitTableRow(next).length === splitTableRow(line).length
  );
}

/** Découpe une ligne de tableau en cellules ; « \| » et les | entre accents graves ne coupent pas. */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      cur += c;
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    startsTable(line, next)
  );
}

export function parseMarkdown(text: string): MdBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, content: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        const q = QUOTE.exec(lines[i]);
        inner.push(q ? q[1] : lines[i]);
        i++;
      }
      blocks.push({ kind: 'quote', blocks: parseMarkdown(inner.join('\n')) });
      continue;
    }

    if (startsTable(line, lines[i + 1])) {
      const header = splitTableRow(line);
      const align: MdAlign[] = splitTableRow(lines[i + 1]).map((c) => {
        const left = c.startsWith(':');
        const right = c.endsWith(':');
        return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
      });
      const width = header.length;
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i].trim() !== '' && isTableRow(lines[i])) {
        const cells = splitTableRow(lines[i]).slice(0, width);
        while (cells.length < width) cells.push('');
        rows.push(cells.map(parseInline));
        i++;
      }
      while (align.length < width) align.push(null);
      blocks.push({ kind: 'table', align: align.slice(0, width), header: header.map(parseInline), rows });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const items: MdListItem[] = [];
      const indents: number[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (m && !RULE.test(lines[i])) {
          const indent = indentWidth(m[1]);
          while (indents.length > 0 && indent < indents[indents.length - 1]) indents.pop();
          if (indents.length === 0 || indent > indents[indents.length - 1]) indents.push(indent);
          let body = m[4] ?? '';
          let checked: boolean | null = null;
          const task = /^\[([ xX])\][ \t]+(.*)$/.exec(body);
          if (task) {
            checked = task[1] !== ' ';
            body = task[2];
          }
          items.push({ depth: indents.length - 1, number: m[3] ? Number(m[3]) : null, checked, content: [], raw: body } as MdListItem & { raw: string });
          i++;
          continue;
        }
        const current = lines[i];
        if (current.trim() === '') {
          // Une ligne vide suivie d'un élément ou d'une ligne en retrait : la liste continue.
          const next = lines[i + 1];
          if (next !== undefined && (LIST_ITEM.test(next) || /^[ \t]{2,}\S/.test(next))) {
            i++;
            continue;
          }
          break;
        }
        if (startsBlock(current, lines[i + 1]) && !/^[ \t]{2,}\S/.test(current)) break;
        // Suite du texte de l'élément précédent (ligne en retrait ou paresseuse).
        const last = items[items.length - 1] as MdListItem & { raw: string };
        last.raw += '\n' + current.trim();
        i++;
      }
      blocks.push({
        kind: 'list',
        items: items.map((it) => {
          const { raw, ...rest } = it as MdListItem & { raw: string };
          return { ...rest, content: parseInline(raw) };
        }),
      });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && (para.length === 0 || !startsBlock(lines[i], lines[i + 1]))) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ kind: 'paragraph', content: parseInline(para.join('\n')) });
  }
  return blocks;
}

const PUNCT = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

function push(out: MdInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === 'text') last.text += text;
  else out.push({ kind: 'text', text });
}

/** Position de la fermeture d'un délimiteur (**, *, __, _, ~~) à partir de `from`, ou -1. */
function findClose(s: string, delim: string, from: number): number {
  let j = from;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '`') {
      const run = /^`+/.exec(s.slice(j))![0];
      const end = s.indexOf(run, j + run.length);
      if (end !== -1) {
        j = end + run.length;
        continue;
      }
    }
    if (s.startsWith(delim, j) && j > from && !/\s/.test(s[j - 1])) {
      const after = s[j + delim.length];
      const single = delim.length === 1;
      // Pour * et _ seuls, un ** / __ ouvre ou ferme un gras imbriqué : on le saute.
      if (single && after === delim[0]) {
        j += 2;
        continue;
      }
      if (delim[0] === '_' && after !== undefined && WORD.test(after)) {
        j++;
        continue;
      }
      return j;
    }
    j++;
  }
  return -1;
}

export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const prev = i > 0 ? s[i - 1] : '';

    if (c === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1])) {
      push(out, s[i + 1]);
      i += 2;
      continue;
    }

    if (c === '\n') {
      out.push({ kind: 'break' });
      i++;
      continue;
    }

    if (c === '`') {
      const run = /^`+/.exec(s.slice(i))![0];
      const end = s.indexOf(run, i + run.length);
      if (end !== -1) {
        let code = s.slice(i + run.length, end).replace(/\n/g, ' ');
        if (/^ .* $/.test(code) && code.trim() !== '') code = code.slice(1, -1);
        out.push({ kind: 'code', text: code });
        i = end + run.length;
        continue;
      }
      push(out, run);
      i += run.length;
      continue;
    }

    if (c === '*' || c === '_' || c === '~') {
      if (c !== '~' && s.startsWith(c + c + c, i) && s[i + 3] !== undefined && !/\s/.test(s[i + 3])) {
        const close = s.indexOf(c + c + c, i + 3);
        if (close !== -1 && !/\s/.test(s[close - 1])) {
          out.push({ kind: 'strong', children: [{ kind: 'em', children: parseInline(s.slice(i + 3, close)) }] });
          i = close + 3;
          continue;
        }
      }
      const double = s[i + 1] === c;
      if (c === '~' && !double) {
        push(out, c);
        i++;
        continue;
      }
      const delim = double ? c + c : c;
      const opensWord = c === '_' && prev !== '' && WORD.test(prev);
      const next = s[i + delim.length];
      if (!opensWord && next !== undefined && !/\s/.test(next)) {
        const close = findClose(s, delim, i + delim.length);
        if (close !== -1) {
          const children = parseInline(s.slice(i + delim.length, close));
          out.push({ kind: c === '~' ? 'strike' : double ? 'strong' : 'em', children });
          i = close + delim.length;
          continue;
        }
      }
      push(out, delim);
      i += delim.length;
      continue;
    }

    if (c === '[') {
      const link = parseLink(s, i);
      if (link) {
        const href = safeLinkHref(link.href);
        const children = parseInline(link.label);
        if (href) out.push({ kind: 'link', href, children });
        else for (const child of children) child.kind === 'text' ? push(out, child.text) : out.push(child);
        i = link.end;
        continue;
      }
    }

    if (c === '<') {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(s.slice(i));
      if (auto) {
        out.push({ kind: 'link', href: auto[1], children: [{ kind: 'text', text: auto[1].replace(/^mailto:/i, '') }] });
        i += auto[0].length;
        continue;
      }
    }

    if ((c === 'h' || c === 'H') && (prev === '' || !WORD.test(prev))) {
      const bare = /^https?:\/\/[^\s<>]+/i.exec(s.slice(i));
      if (bare) {
        let url = bare[0];
        // Ponctuation finale et parenthèse fermante sans ouvrante : hors du lien.
        while (/[.,;:!?'"*_~]$/.test(url) || (url.endsWith(')') && url.split('(').length < url.split(')').length)) {
          url = url.slice(0, -1);
        }
        out.push({ kind: 'link', href: url, children: [{ kind: 'text', text: url }] });
        i += url.length;
        continue;
      }
    }

    push(out, c);
    i++;
  }
  return out;
}

function parseLink(s: string, start: number): { label: string; href: string; end: number } | null {
  let depth = 0;
  let j = start;
  for (; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === '[') depth++;
    else if (s[j] === ']') {
      depth--;
      if (depth === 0) break;
    }
  }
  if (j >= s.length || s[j + 1] !== '(') return null;
  const m = /^\(\s*<?([^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/.exec(s.slice(j + 1));
  if (!m) return null;
  return { label: s.slice(start + 1, j), href: m[1], end: j + 1 + m[0].length };
}

/**
 * Paragraphe qui commence par « Tu n'as rien à faire » (apostrophe droite ou typographique, gras ou non, majuscules
 * ou non) : l'écran l'affiche dans l'encadré « Rien à faire pour toi ». Une phrase au milieu d'un paragraphe ne compte pas.
 */
export function isNothingToDo(content: MdInline[]): boolean {
  const text = inlinePlainText(content).replace(/[’‘ʼ`´]/g, "'").replace(/\s+/g, ' ').trim();
  return /^tu n'as rien à faire(?![\p{L}\p{N}])/iu.test(text);
}

/** Texte brut d'un morceau en ligne (pour l'accessibilité et l'estimation de largeur des colonnes). */
export function inlinePlainText(nodes: MdInline[]): string {
  return nodes
    .map((n) => (n.kind === 'text' || n.kind === 'code' ? n.text : n.kind === 'break' ? '\n' : inlinePlainText(n.children)))
    .join('');
}

/**
 * Découpe un texte en morceaux indépendants, pour ne relire et redessiner que le dernier pendant qu'une réponse
 * s'écrit. On coupe aux lignes vides, sauf au milieu d'une liste (elle continue après une ligne vide). Lire chaque
 * morceau puis les mettre bout à bout donne les mêmes blocs que lire tout le texte.
 */
export function splitStableBlocks(text: string): string[] {
  const lines = text.split(/\r\n?|\n/);
  const segments: string[] = [];
  const push = (from: number, to?: number) => {
    const segment = lines.slice(from, to).join('\n');
    if (segment.trim()) segments.push(segment);
  };
  let start = 0;
  let list = false;
  for (let i = 0; i < lines.length; i++) {
    if (LIST_ITEM.test(lines[i])) list = true;
    if (lines[i].trim() !== '') continue;
    let next = i + 1;
    while (next < lines.length && lines[next].trim() === '') next++;
    if (next === lines.length) break;
    if (!(list && (LIST_ITEM.test(lines[next]) || /^[ \t]{2,}\S/.test(lines[next])))) {
      push(start, i);
      start = next;
      list = false;
    }
    i = next - 1;
  }
  push(start);
  return segments;
}
