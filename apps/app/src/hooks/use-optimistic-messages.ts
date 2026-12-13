// Messages d'Antoine affichés dès l'appui sur Envoyer (avant la réponse du serveur) et leur remplacement par les vrais.
// Une seule liste plate : le vrai message prend la clé du message local, il reste donc au même endroit, sans remontage,
// sans clignotement et sans doublon.
import { localAsMessage, matchLocals, type Attachment, type Chat, type ChatMessage, type LocalSend } from '@ia-master/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type LocalEntry = LocalSend & {
  /** Le message tel qu'on l'affiche (créé une fois : la bulle ne se redessine pas pour rien). */
  message: ChatMessage;
  /** sending : en route ; failed : « Pas envoyé » ; sent : le serveur a répondu (le vrai message prend le relais). */
  state: 'sending' | 'failed' | 'sent';
  error: string | null;
  /** Aperçus locaux des photos, par chemin (gardés après l'envoi : pas de rechargement quand le vrai message arrive). */
  previews: Record<string, string>;
  isFirst: boolean;
  /** Où l'envoyer (gardé pour « Réessayer » : le choix d'IA a pu changer depuis). */
  route: { chat: Chat; engineId: string; profileId: string; model: string };
};

/** Un élément de la liste : sa clé reste celle du message local tant qu'il existe. */
export type ChatItem = { key: string; message: ChatMessage; local: LocalEntry | null };

/** Plus on remonte loin, moins un message local peut encore attendre son vrai message. */
const MATCH_WINDOW = 80;

export function makeLocal(args: {
  chatId: string;
  content: string;
  attachments: Attachment[];
  after: LocalSend['after'];
  previews: Record<string, string>;
  isFirst: boolean;
  route: LocalEntry['route'];
  ownerId?: string;
}): LocalEntry {
  const id = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const base: LocalSend = { id, chatId: args.chatId, content: args.content, attachments: args.attachments, after: args.after };
  const used: Record<string, string> = {};
  for (const a of args.attachments) if (args.previews[a.path]) used[a.path] = args.previews[a.path];
  return {
    ...base,
    message: localAsMessage(base, new Date().toISOString(), args.ownerId),
    state: 'sending',
    error: null,
    previews: used,
    isFirst: args.isFirst,
    route: args.route,
  };
}

export function useOptimisticMessages(chatId: string, messages: ChatMessage[], visible: ChatMessage[]) {
  const [locals, setLocals] = useState<LocalEntry[]>([]);

  const add = useCallback((entry: LocalEntry) => setLocals((list) => [...list, entry]), []);
  const patch = useCallback(
    (id: string, change: Partial<Pick<LocalEntry, 'state' | 'error'>>) =>
      setLocals((list) => list.map((l) => (l.id === id ? { ...l, ...change } : l))),
    [],
  );
  const remove = useCallback((id: string) => setLocals((list) => list.filter((l) => l.id !== id)), []);

  const here = useMemo(() => locals.filter((l) => l.chatId === chatId), [locals, chatId]);

  const items = useMemo<ChatItem[]>(() => {
    if (here.length === 0) return visible.map((m) => ({ key: m.id, message: m, local: null }));
    const recent = messages.length > MATCH_WINDOW ? messages.slice(-MATCH_WINDOW) : messages;
    const matches = matchLocals(recent, here);
    const byId = new Map(here.map((l) => [l.id, l]));
    const list: ChatItem[] = visible.map((m) => {
      const localId = matches.get(m.id);
      return localId ? { key: localId, message: m, local: byId.get(localId) ?? null } : { key: m.id, message: m, local: null };
    });
    const matched = new Set(matches.values());
    for (const l of here) if (!matched.has(l.id) && l.state !== 'sent') list.push({ key: l.id, message: l.message, local: l });
    return list;
  }, [here, messages, visible]);

  /** Aperçus locaux de tous les messages d'Antoine de cette discussion, par chemin de fichier. */
  const previews = useMemo(() => Object.assign({}, ...here.map((l) => l.previews)) as Record<string, string>, [here]);

  // Aperçus (blob:) libérés au démontage seulement : le vrai message les réutilise pour ne pas recharger la photo.
  const live = useRef(locals);
  useEffect(() => {
    live.current = locals;
  });
  useEffect(() => {
    const ref = live;
    return () => {
      for (const l of ref.current)
        for (const url of Object.values(l.previews)) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, []);

  return { items, previews, add, patch, remove, locals: here };
}
