// Écritures faites avec le rôle serveur : la base refuse à un connecteur d'écrire lui-même ces colonnes.
// Ce rôle ignore la RLS, donc ici chaque écriture est limitée au propriétaire du jeton, avec une liste fermée de colonnes.
import type { Database, TaskKind } from '@ia-master/core';
import type { SupabaseClient } from '@supabase/supabase-js';

export type Projet = { name: string; goal: string; context_summary: string; color: string; repo_url: string };

export function ecritureServeur(admin: SupabaseClient<Database>, userId: string | undefined) {
  if (!userId) throw new Error('Utilisateur non identifié.');
  // Les types partagés excluent owner_id à la création (la base le remplit) ; avec le rôle serveur, il faut le donner.
  const proprietaire = { owner_id: userId } as Record<never, never>;
  return {
    creerProjet({ name, goal, context_summary, color, repo_url }: Projet) {
      return admin
        .from('projects')
        .insert({ ...proprietaire, name, goal, context_summary, color, repo_url })
        .select('id')
        .single();
    },
    modifierProjet(id: string, { name, goal, context_summary, color, repo_url }: Partial<Projet>) {
      const changes = {
        ...(name !== undefined && { name }),
        ...(goal !== undefined && { goal }),
        ...(context_summary !== undefined && { context_summary }),
        ...(color !== undefined && { color }),
        ...(repo_url !== undefined && { repo_url }),
      };
      return admin.from('projects').update(changes).eq('id', id).eq('owner_id', userId).select('id').single();
    },
    // Projet ou tâche d'un autre : refusé par les clés étrangères (…, owner_id) de la base.
    creerTache({ project_id, title, kind, description }: { project_id: string; title: string; kind: TaskKind; description: string }) {
      return admin
        .from('tasks')
        .insert({ ...proprietaire, project_id, title, kind, description })
        .select('id')
        .single();
    },
    ajouterNote({ project_id, title, body, task_id }: { project_id: string; title: string; body: string; task_id: string | null }) {
      return admin.from('notes').insert({ ...proprietaire, project_id, title, body, task_id });
    },
  };
}

export type Ecriture = ReturnType<typeof ecritureServeur>;
