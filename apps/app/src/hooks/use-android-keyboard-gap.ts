import { keyboardGap } from '@ia-master/core';
import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Keyboard, Platform, type View } from 'react-native';

/**
 * Android (affichage bord à bord) : la fenêtre n'est plus redimensionnée par le clavier,
 * qui recouvre le bas de l'écran. Renvoie la marge à laisser sous la conversation
 * (la partie que le clavier recouvre). Toujours 0 hors Android.
 */
export function useAndroidKeyboardGap(ref: RefObject<ComponentRef<typeof View> | null>): number {
  const [gap, setGap] = useState(0);
  const keyboardTop = useRef<number | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const apply = () => {
      const top = keyboardTop.current;
      const node = ref.current;
      if (top === null || !node) {
        setGap(0);
        return;
      }
      // Le bas de la conversation ne bouge pas avec le clavier (le padding est à l'intérieur) : mesure fiable.
      // Bord à bord : measureInWindow et screenY partent tous deux du haut de l'écran.
      node.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        setGap(keyboardGap(top, y + h));
      });
    };
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e.endCoordinates.screenY;
      apply();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      apply();
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [ref]);

  return gap;
}
