import { keyboardGap } from '@ia-master/core';
import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Dimensions, Keyboard, Platform, type View } from 'react-native';

/**
 * Android (affichage bord à bord) : la fenêtre n'est plus redimensionnée par le clavier,
 * qui recouvre le bas de l'écran. Renvoie la marge à laisser sous la conversation
 * (hauteur du clavier moins la distance déjà présente entre la conversation et le bas de l'écran).
 * Toujours 0 hors Android.
 */
export function useAndroidKeyboardGap(ref: RefObject<ComponentRef<typeof View> | null>): number {
  const [gap, setGap] = useState(0);
  const height = useRef(0);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const apply = () => {
      const kb = height.current;
      if (kb <= 0) {
        setGap(0);
        return;
      }
      const node = ref.current;
      if (!node) {
        setGap(keyboardGap(kb, 0));
        return;
      }
      // Le bas de la conversation ne bouge pas avec le clavier (le padding est à l'intérieur) : mesure fiable.
      node.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        setGap(keyboardGap(kb, Dimensions.get('screen').height - (y + h)));
      });
    };
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      height.current = e.endCoordinates.height;
      apply();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      height.current = 0;
      apply();
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [ref]);

  return gap;
}
