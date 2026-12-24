import { finishRate, finishStep, revealStep } from '@ia-master/core';
import { useEffect, useRef, useState } from 'react';

/**
 * Texte d'une réponse pendant qu'elle s'écrit : il arrive par paquets et s'affiche lettre par lettre. Quand la réponse
 * se termine, ce qui reste s'écrit vite, à vitesse régulière, au lieu d'apparaître d'un coup.
 * `revealing` reste vrai jusqu'à la dernière lettre. Écran caché (`visible` faux) : aucune image n'est calculée.
 */
export function useRevealedText(text: string, writing: boolean, visible = true): { content: string; revealing: boolean } {
  const [shown, setShown] = useState(() => text.length);
  // Seule une réponse vue en train de s'écrire est animée : un message relu ou modifié s'affiche entier.
  const [live, setLive] = useState(writing);
  if (writing && !live) setLive(true);

  const position = useRef(text.length);
  const latest = useRef({ total: text.length, writing });
  useEffect(() => {
    latest.current = { total: text.length, writing };
  }, [text.length, writing]);

  const revealing = live && (writing || shown < text.length);

  useEffect(() => {
    if (!revealing || !visible) return;
    let frame = 0;
    let last = Date.now();
    let rate = 0;
    const tick = () => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;
      const { total, writing: stillWriting } = latest.current;
      if (stillWriting) {
        rate = 0;
        position.current = revealStep(position.current, total, elapsed);
      } else {
        rate ||= finishRate(total - position.current);
        position.current = finishStep(position.current, total, elapsed, rate);
      }
      setShown(position.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [revealing, visible]);

  return { content: revealing ? text.slice(0, shown) : text, revealing };
}
