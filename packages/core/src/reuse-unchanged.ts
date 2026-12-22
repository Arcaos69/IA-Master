/**
 * Rend `next` en reprenant de `prev` tout ce qui n'a pas changé. Une relecture identique rend `prev` lui-même (rien
 * n'est redessiné), une ligne inchangée d'une liste garde sa référence (seules les lignes modifiées sont redessinées).
 * Les éléments d'une liste sont rapprochés par leur `id`, sinon par leur place. Données JSON : objets et tableaux.
 */
export function reuseUnchanged<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    const byId = new Map<unknown, unknown>();
    for (const item of prev) if (idOf(item) !== undefined) byId.set(idOf(item), item);
    let same = prev.length === next.length;
    const merged = next.map((item, i) => {
      const id = idOf(item);
      const value = reuseUnchanged(id === undefined ? prev[i] : byId.get(id), item);
      if (value !== prev[i]) same = false;
      return value;
    });
    return (same ? prev : merged) as T;
  }
  if (!isPlain(prev) || !isPlain(next)) return next;
  const keys = Object.keys(next);
  let same = Object.keys(prev).length === keys.length;
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    merged[key] = reuseUnchanged(prev[key], (next as Record<string, unknown>)[key]);
    if (!(key in prev) || merged[key] !== prev[key]) same = false;
  }
  return (same ? prev : merged) as T;
}

function idOf(value: unknown): unknown {
  return isPlain(value) ? value.id : undefined;
}

/** Objet simple seulement : une Map, une date ou une classe ne sont jamais considérées comme inchangées. */
function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
