// Taille et position de la fenêtre : retenues d'un lancement à l'autre, corrigées si l'écran a disparu.
const DEFAULT = { width: 1280, height: 860 };
const MINIMUM = { width: 400, height: 600 };

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** Vrai si assez de la barre de titre est sur cet écran pour attraper la fenêtre à la souris. */
function titleBarVisible(b, area) {
  const width = Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x);
  return width >= 100 && b.y >= area.y - 8 && b.y <= area.y + area.height - 40;
}

/**
 * @param saved  { x, y, width, height, maximized } ou n'importe quoi (fichier absent ou abîmé)
 * @param areas  zones de travail des écrans, l'écran principal en premier
 */
function windowBounds(saved, areas) {
  const valid = saved && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(saved[k]));
  const kept = valid ? areas.find((area) => titleBarVisible(saved, area)) : undefined;
  const area = kept ?? areas[0];
  const minWidth = Math.min(MINIMUM.width, area.width);
  const minHeight = Math.min(MINIMUM.height, area.height);
  const size = valid ? saved : DEFAULT;
  const width = Math.round(clamp(size.width, minWidth, area.width));
  const height = Math.round(clamp(size.height, minHeight, area.height));
  return {
    x: kept ? Math.round(saved.x) : Math.round(area.x + (area.width - width) / 2),
    y: kept ? Math.round(saved.y) : Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    minWidth,
    minHeight,
    maximized: saved?.maximized === true,
  };
}

module.exports = { windowBounds };
