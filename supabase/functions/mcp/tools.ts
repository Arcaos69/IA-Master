// Outils exposés aux IA via MCP. Tous passent par le client Supabase de l'utilisateur (RLS).
import {
  AI_PROVIDERS,
  buildProjectContext,
  buildTaskPrompt,
  type Database,
  TASK_KINDS,
} from '@ia-master/core';
import type { McpServer } from '@modelcontextprotocol/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

type Db = SupabaseClient<Database>;

function text(value: string) {
  return { content: [{ type: 'text' as const, text: value }] };
}

function json(value: unknown) {
  return text(JSON.stringify(value, null, 2));
}

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}

async function loadProject(db: Db, projectId: string) {
  const [project, tasks, notes] = await Promise.all([
    db.from('projects').select('*').eq('id', projectId).single(),
    db.from('tasks').select('*').eq('project_id', projectId).order('position').order('created_at'),
    db.from('notes').select('*').eq('project_id', projectId).order('created_at', { ascending: false }).limit(5),
  ]);
  fail(project.error);
  fail(tasks.error);
  fail(notes.error);
  return { project: project.data, tasks: tasks.data, notes: notes.data };
}

export function registerTools(server: McpServer, db: Db) {
  server.registerTool(
    'lister_projets',
    {
      title: 'Lister les projets',
      description: 'Liste les projets actifs ou en pause, avec le nombre de tâches ouvertes.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      const [projects, tasks] = await Promise.all([
        db.from('projects').select('id, name, goal, status').neq('status', 'archived').order('updated_at', { ascending: false }),
        db.from('tasks').select('project_id, status'),
      ]);
      fail(projects.error);
      fail(tasks.error);
      return json(
        projects.data.map((p) => ({
          ...p,
          taches_ouvertes: tasks.data.filter((t) => t.project_id === p.id && t.status !== 'done').length,
        })),
      );
    },
  );

  server.registerTool(
    'contexte_projet',
    {
      title: 'Contexte d’un projet',
      description:
        'Renvoie le contexte complet d’un projet (objectif, contexte, tâches par statut, notes récentes). À lire avant de travailler dessus.',
      inputSchema: z.object({ projet_id: z.uuid() }),
      annotations: { readOnlyHint: true },
    },
    async ({ projet_id }) => text(buildProjectContext(await loadProject(db, projet_id))),
  );

  server.registerTool(
    'prochaine_tache',
    {
      title: 'Prendre la prochaine tâche',
      description:
        'Prend la prochaine tâche « À faire » (d’un projet précis ou de tous), la passe « En cours » et renvoie la consigne complète avec le contexte du projet.',
      inputSchema: z.object({ projet_id: z.uuid().optional() }),
      annotations: { readOnlyHint: false },
    },
    async ({ projet_id }) => {
      let query = db.from('tasks').select('*').eq('status', 'todo').order('position').order('created_at').limit(1);
      if (projet_id) query = query.eq('project_id', projet_id);
      const { data, error } = await query;
      fail(error);
      const task = data[0];
      if (!task) return text('Aucune tâche à faire pour le moment.');

      const update = await db.from('tasks').update({ status: 'in_progress', channel: 'subscription_mcp' }).eq('id', task.id);
      fail(update.error);

      const loaded = await loadProject(db, task.project_id);
      const prompt = buildTaskPrompt({ ...loaded, task: { ...task, status: 'in_progress' } });
      return text(`${prompt}\nQuand c’est fini, appelle deposer_resultat avec tache_id = ${task.id}.`);
    },
  );

  server.registerTool(
    'deposer_resultat',
    {
      title: 'Déposer un résultat',
      description:
        'Enregistre le livrable d’une tâche dans IA Master et la passe « À relire ». Indique honnêtement le modèle utilisé.',
      inputSchema: z.object({
        tache_id: z.uuid(),
        resultat: z.string().min(1).describe('Le livrable complet, en Markdown.'),
        modele: z.string().min(1).max(80).describe('Modèle utilisé, par exemple « claude-opus » ou « gemini-pro ».'),
        fournisseur: z.enum(AI_PROVIDERS).describe('Fournisseur du modèle.'),
        consigne: z.string().optional().describe('Consigne suivie, si elle diffère de celle de prochaine_tache.'),
      }),
      annotations: { readOnlyHint: false },
    },
    async ({ tache_id, resultat, modele, fournisseur, consigne }) => {
      const run = await db.from('runs').insert({
        task_id: tache_id,
        model_id: modele,
        provider: fournisseur,
        channel: 'subscription_mcp',
        prompt: consigne ?? '',
        output: resultat,
      });
      fail(run.error);
      const update = await db
        .from('tasks')
        .update({ status: 'review', chosen_model_id: modele, channel: 'subscription_mcp' })
        .eq('id', tache_id);
      fail(update.error);
      return text('Résultat enregistré. La tâche attend la validation d’Antoine dans IA Master.');
    },
  );

  server.registerTool(
    'ajouter_note',
    {
      title: 'Ajouter une note',
      description: 'Ajoute une note à un projet (décision, idée, information utile pour les prochaines IA).',
      inputSchema: z.object({
        projet_id: z.uuid(),
        titre: z.string().max(200),
        contenu: z.string().min(1),
        tache_id: z.uuid().optional(),
      }),
      annotations: { readOnlyHint: false },
    },
    async ({ projet_id, titre, contenu, tache_id }) => {
      const { error } = await db
        .from('notes')
        .insert({ project_id: projet_id, title: titre, body: contenu, task_id: tache_id ?? null });
      fail(error);
      return text('Note ajoutée.');
    },
  );

  server.registerTool(
    'creer_tache',
    {
      title: 'Créer une tâche',
      description: 'Ajoute une tâche à un projet, par exemple pour découper un objectif en étapes.',
      inputSchema: z.object({
        projet_id: z.uuid(),
        titre: z.string().min(1).max(200),
        type: z.enum(TASK_KINDS),
        description: z.string().optional(),
      }),
      annotations: { readOnlyHint: false },
    },
    async ({ projet_id, titre, type, description }) => {
      const { data, error } = await db
        .from('tasks')
        .insert({ project_id: projet_id, title: titre, kind: type, description: description ?? '' })
        .select('id')
        .single();
      fail(error);
      return json({ tache_id: data.id });
    },
  );

  server.registerTool(
    'creer_projet',
    {
      title: 'Créer un projet',
      description:
        'Crée un projet dans IA Master (nom, objectif, contexte, couleur, dépôt GitHub). Vérifie d’abord avec lister_projets qu’il n’existe pas déjà.',
      inputSchema: z.object({
        nom: z.string().min(1).max(120),
        objectif: z.string().optional(),
        contexte: z.string().optional().describe('Résumé de référence que les IA liront avant de travailler.'),
        couleur: z.enum(['vermillon', 'ocre', 'sauge', 'ardoise', 'prune', 'sable', 'lagon', 'brique']).optional(),
        depot_github: z
          .string()
          .regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/)
          .optional()
          .describe('Adresse du dépôt, par exemple https://github.com/moi/mon-app.'),
      }),
      annotations: { readOnlyHint: false },
    },
    async ({ nom, objectif, contexte, couleur, depot_github }) => {
      const { data, error } = await db
        .from('projects')
        .insert({
          name: nom,
          goal: objectif ?? '',
          context_summary: contexte ?? '',
          color: couleur ?? 'ocre',
          repo_url: depot_github ?? '',
        })
        .select('id')
        .single();
      fail(error);
      return json({ projet_id: data.id });
    },
  );

  server.registerTool(
    'modifier_projet',
    {
      title: 'Modifier un projet',
      description:
        'Change le nom, l’objectif, le contexte, la couleur ou le dépôt GitHub d’un projet. Seuls les champs donnés sont modifiés (dépôt vide = retiré).',
      inputSchema: z.object({
        projet_id: z.uuid(),
        nom: z.string().min(1).max(120).optional(),
        objectif: z.string().optional(),
        contexte: z.string().optional(),
        couleur: z.enum(['vermillon', 'ocre', 'sauge', 'ardoise', 'prune', 'sable', 'lagon', 'brique']).optional(),
        depot_github: z
          .union([z.literal(''), z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/)])
          .optional(),
      }),
      annotations: { readOnlyHint: false },
    },
    async ({ projet_id, nom, objectif, contexte, couleur, depot_github }) => {
      const changes = {
        ...(nom !== undefined && { name: nom }),
        ...(objectif !== undefined && { goal: objectif }),
        ...(contexte !== undefined && { context_summary: contexte }),
        ...(couleur !== undefined && { color: couleur }),
        ...(depot_github !== undefined && { repo_url: depot_github }),
      };
      if (Object.keys(changes).length === 0) return text('Rien à modifier.');
      const { error } = await db.from('projects').update(changes).eq('id', projet_id).select('id').single();
      fail(error);
      return text('Projet modifié.');
    },
  );
}
