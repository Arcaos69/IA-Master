/**
 * Cases du papier quadrillé à colorier (web) : logique pure. Une case (col, row) couvre les points de
 * [col × 24, (col + 1) × 24[ sur [row × 24, (row + 1) × 24[, comme le quadrillage de global.css.
 */

/** Côté d'une case, en px CSS : le même que `background-size` dans global.css. */
export const GRID_CELL = 24;

/** Nombre maximal de cases coloriées ; au-delà, les plus anciennes s'effacent. */
export const GRID_MAX_CELLS = 3000;

export type GridCell = { col: number; row: number };
export type GridStroke = 'paint' | 'erase';

export function gridCellAt(x: number, y: number): GridCell {
  return { col: Math.floor(x / GRID_CELL), row: Math.floor(y / GRID_CELL) };
}

export function gridCellKey({ col, row }: GridCell): string {
  return `${col},${row}`;
}

/**
 * Toutes les cases traversées par le segment qui va d'un point à l'autre, départ et arrivée compris, dans l'ordre et
 * sans trou (deux cases qui se suivent ont un côté commun), même pour un glissé très rapide.
 */
export function gridCellsBetween(x0: number, y0: number, x1: number, y1: number): GridCell[] {
  const from = gridCellAt(x0, y0);
  const to = gridCellAt(x1, y1);
  const stepCol = Math.sign(to.col - from.col);
  const stepRow = Math.sign(to.row - from.row);
  let cols = Math.abs(to.col - from.col);
  let rows = Math.abs(to.row - from.row);
  // Part du segment (0 à 1) à parcourir avant de franchir la prochaine ligne verticale ou horizontale.
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  let nextX = cols ? Math.abs((from.col + (stepCol > 0 ? 1 : 0)) * GRID_CELL - x0) / dx : Infinity;
  let nextY = rows ? Math.abs((from.row + (stepRow > 0 ? 1 : 0)) * GRID_CELL - y0) / dy : Infinity;
  let { col, row } = from;
  const cells: GridCell[] = [{ col, row }];
  while (cols + rows > 0) {
    if (rows === 0 || (cols > 0 && nextX <= nextY)) {
      col += stepCol;
      cols--;
      nextX += GRID_CELL / dx;
    } else {
      row += stepRow;
      rows--;
      nextY += GRID_CELL / dy;
    }
    cells.push({ col, row });
  }
  return cells;
}

/** Le geste efface s'il commence sur une case coloriée, sinon il colorie. */
export function gridStrokeFor(cells: ReadonlyMap<string, unknown>, cell: GridCell): GridStroke {
  return cells.has(gridCellKey(cell)) ? 'erase' : 'paint';
}

/**
 * Applique le geste à une case de `cells` (modifié sur place). Renvoie ce qui a changé : `changed` est faux si la case
 * était déjà dans l'état voulu ; `evicted` liste les plus anciennes cases retirées pour respecter le plafond.
 */
export function applyGridStroke<T>(
  cells: Map<string, T>,
  cell: GridCell,
  stroke: GridStroke,
  value: T,
  max: number = GRID_MAX_CELLS,
): { changed: boolean; evicted: T[] } {
  const key = gridCellKey(cell);
  const evicted: T[] = [];
  if (stroke === 'erase') return { changed: cells.delete(key), evicted };
  if (cells.has(key)) return { changed: false, evicted };
  cells.set(key, value);
  // Une Map garde l'ordre d'ajout : les premières clés sont les plus anciennes.
  for (const [oldKey, old] of cells) {
    if (cells.size <= max) break;
    cells.delete(oldKey);
    evicted.push(old);
  }
  return { changed: true, evicted };
}

/** Rang de la couleur d'une case dans une palette : deux cases voisines (côté commun) n'ont jamais la même. */
export function gridColorIndex({ col, row }: GridCell, count: number): number {
  return (((col + 2 * row) % count) + count) % count;
}
