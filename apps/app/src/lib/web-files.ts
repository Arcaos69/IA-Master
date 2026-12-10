// Glisser-déposer et coller de fichiers : web seulement (sur mobile, le bouton « + » suffit).
// Les écouteurs sont posés sur l'élément de la page derrière une référence React, et retirés au démontage.
import { pastedFileName } from '@ia-master/core';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

import type { PickedFile } from '@/lib/chat';

type WebFile = Blob & { name: string };
type WebTransfer = {
  files?: ArrayLike<WebFile> | null;
  types?: ArrayLike<string> | null;
  getData?(format: string): string;
};
type WebEvent = { preventDefault(): void; dataTransfer?: WebTransfer | null; clipboardData?: WebTransfer | null };
type WebNode = {
  addEventListener(type: string, handler: (e: WebEvent) => void): void;
  removeEventListener(type: string, handler: (e: WebEvent) => void): void;
};

const hasFiles = (t?: WebTransfer | null) => Array.from(t?.types ?? []).includes('Files');

/** Fichier du navigateur → fichier choisi, comme celui du bouton « + » (mêmes contrôles ensuite). */
function toPicked(file: WebFile, pasted: boolean): PickedFile {
  const name = pasted ? pastedFileName(file.name, file.type, new Date()) : file.name || 'fichier';
  return { name, type: file.type, size: file.size, uri: '', file };
}

/** Pose un écouteur sur un élément web ; renvoie la fonction qui le retire. */
function listen(node: WebNode, events: Record<string, (e: WebEvent) => void>): () => void {
  for (const [type, handler] of Object.entries(events)) node.addEventListener(type, handler);
  return () => {
    for (const [type, handler] of Object.entries(events)) node.removeEventListener(type, handler);
  };
}

/**
 * Glisser-déposer de fichiers au-dessus de l'élément `ref`. Renvoie true tant qu'on glisse des fichiers dessus
 * (pour afficher le calque « Dépose tes fichiers ici »).
 */
export function useFileDrop(ref: RefObject<unknown>, enabled: boolean, onFiles: (files: PickedFile[]) => void): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    const node = ref.current as WebNode | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    // dragenter/dragleave se déclenchent aussi pour chaque élément enfant : on compte les entrées.
    let depth = 0;
    const stop = listen(node, {
      dragenter: (e) => {
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        depth += 1;
        setDragging(true);
      },
      dragover: (e) => {
        if (hasFiles(e.dataTransfer)) e.preventDefault();
      },
      dragleave: (e) => {
        if (!hasFiles(e.dataTransfer)) return;
        depth = Math.max(0, depth - 1);
        if (depth === 0) setDragging(false);
      },
      drop: (e) => {
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        depth = 0;
        setDragging(false);
        const list = Array.from(e.dataTransfer?.files ?? []).map((f) => toPicked(f, false));
        if (list.length > 0) latest.current(list);
      },
    });
    return () => {
      stop();
      setDragging(false);
    };
  }, [ref, enabled]);

  return dragging;
}

/** Coller (Ctrl+V) une image ou un fichier dans le champ `ref` ; le texte collé reste du texte. */
export function useFilePaste(ref: RefObject<unknown>, enabled: boolean, onFiles: (files: PickedFile[]) => void) {
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    const node = ref.current as WebNode | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    return listen(node, {
      paste: (e) => {
        // Du texte dans le presse-papiers (ex. cellules d'un tableur, qui ajoutent aussi une image) : le texte gagne.
        if (e.clipboardData?.getData?.('text/plain')) return;
        const files = Array.from(e.clipboardData?.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        latest.current(files.map((f) => toPicked(f, true)));
      },
    });
  }, [ref, enabled]);
}
