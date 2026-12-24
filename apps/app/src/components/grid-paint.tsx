import {
  applyGridStroke,
  GRID_CELL,
  gridCellAt,
  gridCellKey,
  gridCellsBetween,
  gridColorIndex,
  gridStrokeFor,
  type GridCell,
  type GridStroke,
} from '@ia-master/core';
import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';

import { forgetWalker, GridWalker, type WallListener } from '@/components/grid-walker';
import { Accent, ProjectColors, projectColor } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { supabase } from '@/lib/supabase';

/**
 * Cases du papier quadrillé à colorier (web et PC ; version native vide). Un seul canvas, posé derrière le contenu de
 * l'écran affiché ; les écouteurs sont sur son parent et ne bloquent ni clic, ni défilement, ni clavier. Seul le vrai
 * fond réagit (voir isBackdrop). Les cases sont gardées en mémoire seulement : elles survivent au changement d'onglet,
 * pas au rafraîchissement. Aucune boucle au repos, aucun rendu React par case.
 *
 * Le quadrillage est celui de `body`, qui ne défile pas : les cases sont repérées par rapport à la fenêtre.
 */

const PALETTE = [Accent.primary, Accent.warning, projectColor(ProjectColors[2].id), projectColor(ProjectColors[5].id), projectColor(ProjectColors[7].id)];
/** Opacité des cases : assez faible pour que le texte posé dessus reste lisible. */
const ALPHA = { light: 0.24, dark: 0.22 } as const;
const HOVER = { light: 'rgba(28,26,22,0.05)', dark: 'rgba(242,236,224,0.05)' } as const;
const GROW_MS = 200;
const ERASE_MS = 200;
const WAVE_MS = 420;
const MAX_EFFECTS = 160;
/** Toucher : au-delà de ce déplacement ou de cette durée, ce n'est plus un simple toucher. */
const TAP_SLOP = 8;
const TAP_MS = 500;

type Painted = GridCell & { born: number };
/** Effet passager : case qui s'efface, ou onde sur une voisine. */
type Effect = GridCell & { kind: 'erase' | 'wave'; born: number };

/** En mémoire seulement, commun à tous les écrans. */
const cells = new Map<string, Painted>();
/** Prévenus à chaque case coloriée ou effacée (le mini-agent, pour qui ce sont des murs). */
const listeners = new Set<WallListener>();
const notify: WallListener = (cell, stroke) => listeners.forEach((listener) => listener(cell, stroke));
const subscribe = (listener: WallListener) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
let owner: string | undefined;
// Déconnexion ou autre compte : on repart d'une page blanche.
supabase?.auth.onAuthStateChange((_event, session) => {
  const next = session?.user.id;
  if (owner !== next) {
    cells.clear();
    if (owner !== undefined) forgetWalker();
    notify(null, 'erase');
  }
  owner = next;
});

const INTERACTIVE = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'img',
  'svg',
  'canvas',
  'video',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
  ...['button', 'link', 'img', 'progressbar', 'dialog', 'menu', 'tab', 'tablist', 'switch', 'checkbox', 'radio', 'slider'].map((r) => `[role="${r}"]`),
].join(',');

const transparent = (color: string) => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);

/** L'élément se voit-il (fond, image, bord, ombre) ou réagit-il au pointeur ? */
function isSolid(el: Element): boolean {
  if (el.matches(INTERACTIVE)) return true;
  for (const node of el.childNodes) if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return true;
  const s = getComputedStyle(el);
  if (s.cursor === 'pointer' || s.cursor === 'text') return true;
  if (!transparent(s.backgroundColor) || s.backgroundImage !== 'none' || s.boxShadow !== 'none') return true;
  return (['Top', 'Right', 'Bottom', 'Left'] as const).some(
    (side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none' && !transparent(s[`border${side}Color`]),
  );
}

/** Vrai si le point (x, y), qui touche `target`, tombe sur le papier nu de l'écran `root`. */
function isBackdrop(root: Element, target: EventTarget | null, x: number, y: number): boolean {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  // Barre de défilement d'une zone défilante : ce n'est pas le fond.
  if (target instanceof HTMLElement && (target.scrollHeight > target.clientHeight || target.scrollWidth > target.clientWidth)) {
    const box = target.getBoundingClientRect();
    if (target.offsetWidth > target.clientWidth && x >= box.left + target.clientLeft + target.clientWidth) return false;
    if (target.offsetHeight > target.clientHeight && y >= box.top + target.clientTop + target.clientHeight) return false;
  }
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) if (isSolid(el)) return false;
  return true;
}

/** La case montre-t-elle le papier nu ? Un seul point, au centre. */
function isBareCell(root: Element, cell: GridCell): boolean {
  const x = (cell.col + 0.5) * GRID_CELL;
  const y = (cell.row + 0.5) * GRID_CELL;
  return isBackdrop(root, document.elementFromPoint(x, y), x, y);
}

export function GridPaint() {
  // Plusieurs écrans restent montés : seul celui qui est affiché a son calque et ses écouteurs.
  const focused = useIsFocused();
  return focused ? <Layer /> : null;
}

function Layer() {
  const scheme = useColorScheme();
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useRef(scheme);
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    theme.current = scheme;
    redraw.current();
  }, [scheme]);

  useEffect(() => {
    const canvas = ref.current;
    const root = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !root || !ctx) return;

    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let effects: Effect[] = [];
    let hover: GridCell | null = null;
    let frame = 0;

    const draw = () => {
      frame = 0;
      const now = performance.now();
      const still = calm.matches || document.visibilityState !== 'visible';
      const dpr = window.devicePixelRatio || 1;
      const box = root.getBoundingClientRect();
      const width = Math.round(box.width * dpr);
      const height = Math.round(box.height * dpr);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        canvas.style.width = `${width / dpr}px`;
        canvas.style.height = `${height / dpr}px`;
      }
      ctx.clearRect(0, 0, width, height);
      let busy = false;

      /** Intérieur de la case, entre les lignes (la ligne occupe le premier pixel CSS), au pixel de l'écran près. */
      const fill = (cell: GridCell, color: string, alpha: number, scale = 1) => {
        const left = Math.round((cell.col * GRID_CELL + 1 - box.left) * dpr);
        const top = Math.round((cell.row * GRID_CELL + 1 - box.top) * dpr);
        const w = Math.round(((cell.col + 1) * GRID_CELL - box.left) * dpr) - left;
        const h = Math.round(((cell.row + 1) * GRID_CELL - box.top) * dpr) - top;
        if (left >= width || top >= height || left + w <= 0 || top + h <= 0) return;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillRect(left + (w * (1 - scale)) / 2, top + (h * (1 - scale)) / 2, w * scale, h * scale);
      };
      const colorOf = (cell: GridCell) => PALETTE[gridColorIndex(cell, PALETTE.length)];
      const alpha = ALPHA[theme.current];

      if (hover && !cells.has(gridCellKey(hover))) fill(hover, HOVER[theme.current], 1);

      for (const cell of cells.values()) {
        const t = still ? 1 : Math.min(1, (now - cell.born) / GROW_MS);
        if (t < 1) busy = true;
        const eased = 1 - (1 - t) ** 3;
        fill(cell, colorOf(cell), alpha * eased, 0.55 + 0.45 * eased);
      }

      effects = still
        ? []
        : effects.filter((e) => {
            const t = (now - e.born) / (e.kind === 'erase' ? ERASE_MS : WAVE_MS);
            if (t >= 1) return false;
            busy = true;
            if (e.kind === 'erase') fill(e, colorOf(e), alpha * (1 - t), 1 - 0.45 * t * t);
            // Onde : un voile très léger qui monte puis retombe, un peu après le clic.
            else if (t > 0 && !cells.has(gridCellKey(e))) fill(e, colorOf(e), alpha * 0.35 * Math.sin(Math.PI * t));
            return true;
          });
      ctx.globalAlpha = 1;
      if (busy) schedule();
    };

    const schedule = () => {
      frame ||= requestAnimationFrame(draw);
    };
    redraw.current = schedule;

    const addEffect = (effect: Effect) => {
      effects.push(effect);
      if (effects.length > MAX_EFFECTS) effects.shift();
    };

    const apply = (cell: GridCell, stroke: GridStroke, wave: boolean) => {
      const now = performance.now();
      if (!applyGridStroke(cells, cell, stroke, { ...cell, born: now }).changed) return;
      if (stroke === 'erase') addEffect({ ...cell, kind: 'erase', born: now });
      else if (wave && !calm.matches) {
        for (let dc = -1; dc <= 1; dc++) {
          for (let dr = -1; dr <= 1; dr++) {
            // Les coins partent un peu après les côtés.
            if (dc || dr) addEffect({ col: cell.col + dc, row: cell.row + dr, kind: 'wave', born: now + (dc && dr ? 90 : 50) });
          }
        }
      }
      schedule();
      notify(cell, stroke);
    };

    const setHover = (cell: GridCell | null) => {
      if ((cell && gridCellKey(cell)) === (hover && gridCellKey(hover))) return;
      hover = cell;
      schedule();
    };

    /** Geste en cours : glissé à la souris, ou toucher en attente de confirmation (doigt, stylet). */
    let drag: { id: number; stroke: GridStroke; x: number; y: number } | null = null;
    let tap: { id: number; x: number; y: number; at: number } | null = null;
    let scrolledAt = -Infinity;

    // Le glissé sur le fond ne sélectionne pas de texte, sans toucher au mousedown (focus et clavier intacts).
    const noSelect = (e: Event) => e.preventDefault();

    const move = (e: PointerEvent) => {
      if (tap?.id === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TAP_SLOP) tap = null;
      if (!drag || drag.id !== e.pointerId) return;
      // Bouton relâché hors de la fenêtre : le geste est fini.
      if (!(e.buttons & 1)) return end();
      const here = gridCellKey(gridCellAt(e.clientX, e.clientY));
      const path = gridCellsBetween(drag.x, drag.y, e.clientX, e.clientY).slice(1);
      drag.x = e.clientX;
      drag.y = e.clientY;
      for (const cell of path) {
        // Sous le pointeur : le point exact. Entre deux positions : le centre de la case.
        const last = gridCellKey(cell) === here;
        const x = last ? e.clientX : (cell.col + 0.5) * GRID_CELL;
        const y = last ? e.clientY : (cell.row + 0.5) * GRID_CELL;
        if (isBackdrop(root, document.elementFromPoint(x, y), x, y)) apply(cell, drag.stroke, false);
      }
    };

    const end = () => {
      drag = null;
      tap = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      document.removeEventListener('selectstart', noSelect);
    };

    const up = (e: PointerEvent) => {
      if (tap?.id === e.pointerId && performance.now() - tap.at < TAP_MS) {
        const cell = gridCellAt(tap.x, tap.y);
        apply(cell, gridStrokeFor(cells, cell), true);
      }
      end();
    };

    const down = (e: PointerEvent) => {
      // Second doigt (zoom) ou autre bouton : on abandonne.
      end();
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!isBackdrop(root, e.target, e.clientX, e.clientY)) return;
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', up, { passive: true });
      window.addEventListener('pointercancel', end, { passive: true });
      window.addEventListener('blur', end);
      if (e.pointerType === 'mouse') {
        const cell = gridCellAt(e.clientX, e.clientY);
        const stroke = gridStrokeFor(cells, cell);
        // Comme un clic ordinaire sur le vide : une sélection en cours disparaît.
        window.getSelection()?.removeAllRanges();
        document.addEventListener('selectstart', noSelect);
        drag = { id: e.pointerId, stroke, x: e.clientX, y: e.clientY };
        apply(cell, stroke, true);
      } else if (performance.now() - scrolledAt > 150) {
        // Un toucher qui arrête un défilement lancé ne colorie pas.
        tap = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
      }
    };

    const over = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      setHover(!drag && isBackdrop(root, e.target, e.clientX, e.clientY) ? gridCellAt(e.clientX, e.clientY) : null);
    };
    const leave = () => setHover(null);
    const scroll = () => {
      scrolledAt = performance.now();
      tap = null;
      setHover(null);
    };

    const passive = { passive: true } as const;
    root.addEventListener('pointerdown', down, passive);
    root.addEventListener('pointermove', over, passive);
    root.addEventListener('pointerleave', leave, passive);
    root.addEventListener('scroll', scroll, { passive: true, capture: true });
    // Taille ou zoom : on redessine au nouveau format.
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    window.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    calm.addEventListener('change', schedule);
    schedule();

    return () => {
      end();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', over);
      root.removeEventListener('pointerleave', leave);
      root.removeEventListener('scroll', scroll, { capture: true });
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
      calm.removeEventListener('change', schedule);
      cancelAnimationFrame(frame);
      redraw.current = () => {};
    };
  }, []);

  return (
    <>
      <canvas ref={ref} aria-hidden style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} />
      <GridWalker walls={cells} subscribe={subscribe} isBare={isBareCell} />
    </>
  );
}
