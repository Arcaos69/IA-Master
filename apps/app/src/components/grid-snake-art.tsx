import { AGENT_OUTLINE, BODY_COLORS, FRUIT_KINDS, GRID_CELL, TAIL_MAX } from '@ia-master/core';
import type { ReactNode } from 'react';

/** Dessins en pixels nets du jeu du mini-agent (web) : les fruits et les anneaux de sa queue. */

/** Rectangles en pixels entiers : [x, y, largeur, hauteur, couleur]. */
export type Pixel = [number, number, number, number, string];
export const pixels = (list: Pixel[]) =>
  list.map(([x, y, width, height, fill]) => <rect key={`${x}-${y}`} x={x} y={y} width={width} height={height} fill={fill} />);

export function Sprite({ children }: { children: ReactNode }) {
  return (
    <svg width={GRID_CELL} height={GRID_CELL} viewBox="0 0 24 24" shapeRendering="crispEdges" focusable="false" style={{ display: 'block' }}>
      {children}
    </svg>
  );
}

const o = AGENT_OUTLINE;
const LEAF = '#22C55E';
const WHITE = '#FFFFFF';

const FRUITS: Pixel[][] = [
  // Pomme.
  [
    [11, 3, 2, 5, o], [13, 2, 6, 4, o], [14, 3, 4, 2, LEAF],
    [6, 7, 12, 15, o], [4, 9, 16, 11, o],
    [7, 8, 10, 13, '#EF4444'], [5, 10, 14, 9, '#EF4444'], [7, 18, 10, 2, '#DC2626'], [7, 10, 2, 4, WHITE],
  ],
  // Cerises.
  [
    [12, 3, 2, 5, '#16A34A'], [10, 7, 2, 6, '#16A34A'], [14, 7, 2, 4, '#16A34A'], [16, 10, 2, 4, '#16A34A'], [14, 2, 6, 3, LEAF],
    [5, 12, 8, 10, o], [3, 14, 12, 6, o], [6, 13, 6, 8, '#E11D48'], [4, 15, 10, 4, '#E11D48'], [6, 15, 2, 2, WHITE],
    [15, 13, 6, 8, o], [13, 15, 10, 4, o], [15, 14, 6, 6, '#E11D48'], [14, 16, 8, 2, '#E11D48'], [16, 15, 2, 2, WHITE],
  ],
  // Fraise.
  [
    [4, 7, 16, 8, o], [6, 15, 12, 4, o], [8, 19, 8, 2, o], [10, 21, 4, 2, o],
    [5, 8, 14, 7, '#F43F5E'], [7, 15, 10, 3, '#F43F5E'], [9, 18, 6, 2, '#F43F5E'], [11, 20, 2, 1, '#F43F5E'],
    [7, 4, 10, 4, o], [11, 2, 2, 3, o], [8, 5, 8, 2, LEAF], [10, 7, 4, 2, LEAF],
    [7, 11, 2, 2, '#FDE68A'], [15, 11, 2, 2, '#FDE68A'], [11, 13, 2, 2, '#FDE68A'], [9, 16, 2, 2, '#FDE68A'],
  ],
  // Citron.
  [
    [13, 3, 7, 4, o], [14, 4, 5, 2, LEAF],
    [7, 7, 10, 14, o], [4, 9, 16, 10, o], [2, 12, 20, 4, o],
    [8, 8, 8, 12, '#FACC15'], [5, 10, 14, 8, '#FACC15'], [3, 13, 18, 2, '#FACC15'], [8, 17, 8, 2, '#EAB308'], [7, 11, 3, 2, WHITE],
  ],
];

const { main, shade } = BODY_COLORS[0];

/** Un anneau : rond, un peu plus petit que le corps, de la même couleur. */
const RING: Pixel[] = [
  [9, 4, 6, 16, o], [6, 5, 12, 14, o], [5, 6, 14, 12, o], [4, 9, 16, 6, o],
  [9, 5, 6, 14, main], [7, 6, 10, 12, main], [6, 7, 12, 10, main], [5, 9, 14, 6, main],
  [8, 16, 8, 2, shade], [8, 8, 2, 2, '#FDBA74'],
];
/** La jointure entre deux anneaux : la queue est d'un seul tenant. */
const LINK: Pixel[] = [[9, 7, 6, 10, shade], [7, 9, 10, 6, shade]];

const layer = { position: 'absolute', left: 0, top: 0, width: GRID_CELL, height: GRID_CELL, pointerEvents: 'none' } as const;

const indices = Array.from({ length: TAIL_MAX }, (_, i) => i);
/** Les premiers dessinés sont dessous : jointures, puis anneaux du bout de la queue vers la tête. */
const tail = [...indices].reverse();

/**
 * Le fruit et les anneaux, dessinés une fois pour toutes puis pilotés sans React (voir grid-walker.tsx). `data-off` :
 * pas affiché.
 */
export function SnakeArt() {
  return (
    <>
      <div data-fruit="" data-off="" style={layer}>
        <div>
          {Array.from({ length: FRUIT_KINDS }, (_, kind) => (
            <div key={kind} data-dessin={kind}>
              <Sprite>{pixels(FRUITS[kind])}</Sprite>
            </div>
          ))}
        </div>
      </div>
      {tail.map((i) => (
        <div key={i} data-jointure={i} data-off="" style={layer}>
          <div>
            <Sprite>{pixels(LINK)}</Sprite>
          </div>
        </div>
      ))}
      {tail.map((i) => (
        <div key={i} data-anneau={i} data-off="" style={layer}>
          <div style={{ animationDelay: `${i * 30}ms` }}>
            <Sprite>{pixels(RING)}</Sprite>
          </div>
        </div>
      ))}
    </>
  );
}

export const SNAKE_CSS = `
[data-dessin] { display: none; }
${Array.from({ length: FRUIT_KINDS }, (_, k) => `[data-fruit][data-sorte='${k}'] [data-dessin='${k}'] { display: block; }`).join('\n')}
[data-fruit] > div, [data-jointure] > div, [data-anneau] > div { transition: transform 180ms ease-out, opacity 180ms ease-out; }
[data-fruit][data-off] > div, [data-jointure][data-off] > div, [data-anneau][data-off] > div { opacity: 0; transform: scale(0); }
[data-jeu][data-fete] [data-anneau] > div { animation: marcheur-fete 400ms ease-in-out 2; }
@keyframes marcheur-fete { 0%, 100% { translate: 0 0; } 50% { translate: 0 -7px; } }
@media (prefers-reduced-motion: reduce) { [data-fruit], [data-jointure], [data-anneau] { display: none; } }
`;
