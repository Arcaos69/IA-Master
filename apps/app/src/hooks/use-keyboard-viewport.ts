import { useEffect } from 'react';
import { Platform } from 'react-native';

/** Hauteur masquée à partir de laquelle on considère que le clavier est ouvert (la barre d'adresse fait moins). */
const KEYBOARD_MIN = 120;

/**
 * Web sur téléphone : le clavier recouvre le bas de la page sans la redimensionner. On ramène alors l'app à la partie
 * visible, pour que la barre de saisie reste au-dessus du clavier. Rien à faire dans l'app native.
 */
export function useKeyboardViewport() {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const viewport = window.visualViewport;
    const root = document.getElementById('root');
    if (!viewport || !root) return;
    const fit = () => {
      // Un zoom à deux doigts réduit aussi la partie visible : on n'y touche pas.
      const open = viewport.scale < 1.05 && window.innerHeight - viewport.height > KEYBOARD_MIN;
      root.style.height = open ? `${viewport.height}px` : '';
      root.style.marginTop = open ? `${viewport.offsetTop}px` : '';
    };
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, []);
}
