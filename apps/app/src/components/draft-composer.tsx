import { type Draft } from '@ia-master/core';
import { type ComponentProps, useSyncExternalStore } from 'react';

import { Composer } from '@/components/composer';

const empty = () => '';

/** La zone de saisie reliée au brouillon : une frappe ne redessine qu'elle, jamais les messages. */
export function DraftComposer({
  draft,
  hasFiles,
  ready,
  ...props
}: Omit<ComponentProps<typeof Composer>, 'text' | 'onChangeText' | 'canSend'> & {
  draft: Draft;
  hasFiles: boolean;
  /** Tout le reste permet d'envoyer (fichiers arrivés, une IA pour répondre). */
  ready: boolean;
}) {
  const text = useSyncExternalStore(draft.subscribe, draft.get, empty);
  return <Composer {...props} text={text} onChangeText={draft.set} canSend={(!!text.trim() || hasFiles) && ready} />;
}
