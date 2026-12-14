// Lecteur XML minimal pour les fichiers Office / OpenDocument.
// Volontairement limité : pas de DTD ni d'entités personnalisées (donc pas d'« attaque des milliards de rires »),
// seulement les cinq entités standard et les références numériques. Profondeur bornée.

export type XNode = { name: string; attrs: Record<string, string>; children: (XNode | string)[] };

export const MAX_XML_DEPTH = 200;

const TOKEN =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![A-Za-z][^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return NAMED[e] ?? m;
  });
}

export function parseXml(xml: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, children: [] };
  const stack: XNode[] = [root];
  TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.children.push(m[1]);
    } else if (m[3] !== undefined) {
      if (m[2]) {
        // Balise fermante : on remonte jusqu'à la balise ouverte du même nom (XML abîmé toléré).
        const at = stack.map((n) => n.name).lastIndexOf(m[3]);
        if (at > 0) stack.length = at;
      } else {
        const node: XNode = { name: m[3], attrs: {}, children: [] };
        if (m[4]) {
          ATTR.lastIndex = 0;
          let a: RegExpExecArray | null;
          while ((a = ATTR.exec(m[4]))) node.attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? '');
        }
        top.children.push(node);
        if (!m[5]) {
          if (stack.length >= MAX_XML_DEPTH) throw new Error('XML trop imbriqué');
          stack.push(node);
        }
      }
    } else if (m[6] !== undefined) {
      top.children.push(decodeEntities(m[6]));
    }
  }
  return root;
}

/** Éléments enfants (pas le texte). */
export function elements(n: XNode, name?: string): XNode[] {
  return n.children.filter((c): c is XNode => typeof c !== 'string' && (name === undefined || c.name === name));
}

export function firstElement(n: XNode, name: string): XNode | undefined {
  return elements(n, name)[0];
}

/** Tous les descendants portant ce nom, dans l'ordre du document (sans entrer dans ceux déjà trouvés si `shallow`). */
export function descendants(n: XNode, name: string, shallow = false): XNode[] {
  const out: XNode[] = [];
  const visit = (x: XNode) => {
    for (const c of x.children) {
      if (typeof c === 'string') continue;
      if (c.name === name) {
        out.push(c);
        if (shallow) continue;
      }
      visit(c);
    }
  };
  visit(n);
  return out;
}
