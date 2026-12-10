import { revealStep } from '@ia-master/core';
import { useEffect, useRef, useState } from 'react';

/**
 * Texte d'une réponse qui s'écrit, affiché lettre par lettre : le serveur l'envoie par paquets, l'écran le déroule
 * régulièrement au lieu de sauter d'un paquet à l'autre. Réponse finie (ou relue plus tard) : tout le texte d'un coup.
 */
export function useRevealedText(text: string, writing: boolean): string {
  // Une réponse déjà commencée à l'ouverture de l'écran s'affiche telle quelle ; seule la suite se déroule.
  const [shown, setShown] = useState(() => text.length);
  const target = useRef(text.length);
  useEffect(() => {
    target.current = text.length;
  }, [text.length]);

  useEffect(() => {
    if (!writing) return;
    let frame = 0;
    let last = Date.now();
    const tick = () => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;
      setShown((s) => revealStep(s, target.current, elapsed));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [writing]);

  if (!writing) return text;
  return text.slice(0, Math.min(shown, text.length));
}
