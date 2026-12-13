// Adresse d'une pièce jointe (lien signé du stockage, valable 1 h) gardée en mémoire : la même photo n'est pas redemandée
// à chaque affichage, et l'aperçu local (envoi qui vient de partir) passe avant, sans attendre le réseau.
import { useEffect, useState } from 'react';
import { Image } from 'react-native';

import { attachmentUrl } from '@/lib/chat';

/** Un peu moins que l'heure de validité du lien. */
const KEEP_MS = 50 * 60 * 1000;
const urls = new Map<string, { at: number; promise: Promise<string> }>();

export function cachedAttachmentUrl(path: string): Promise<string> {
  const hit = urls.get(path);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.promise;
  const promise = attachmentUrl(path);
  urls.set(path, { at: Date.now(), promise });
  promise.catch(() => urls.delete(path));
  return promise;
}

/** Adresse affichable de la pièce jointe : l'aperçu local s'il existe, sinon le lien signé (null en attendant). */
export function useAttachmentUrl(path: string, preview?: string, enabled = true): string | null {
  const [fetched, setFetched] = useState<{ path: string; url: string } | null>(null);
  useEffect(() => {
    if (!enabled || preview) return;
    let live = true;
    cachedAttachmentUrl(path)
      .then((url) => live && setFetched({ path, url }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path, preview, enabled]);
  if (preview) return preview;
  return fetched?.path === path ? fetched.url : null;
}

/** Dimensions déjà lues, par adresse : la photo ne change pas de taille au deuxième affichage. */
const sizes = new Map<string, { width: number; height: number }>();

/** Dimensions d'une image (null tant qu'elles sont inconnues). */
export function useImageSize(uri: string | null): { width: number; height: number } | null {
  const [read, setRead] = useState<{ uri: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!uri || sizes.has(uri)) return;
    let live = true;
    Image.getSize(
      uri,
      (width, height) => {
        sizes.set(uri, { width, height });
        if (live) setRead({ uri, width, height });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [uri]);
  if (!uri) return null;
  return sizes.get(uri) ?? (read?.uri === uri ? read : null);
}
