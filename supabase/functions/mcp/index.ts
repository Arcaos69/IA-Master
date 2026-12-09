// Serveur MCP d'IA Master (canal A du plan).
// Claude.ai, Claude Code ou Gemini CLI s'y connectent comme « connecteur » après une connexion OAuth :
// ils lisent les projets et déposent leurs résultats avec le quota de l'abonnement, dans l'app officielle.
// Chaque requête utilise le jeton de l'utilisateur : la RLS de la base s'applique à tous les outils.
import type { Database } from "@ia-master/core";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { pipeline } from "@supabase/middleware";
import { withOAuthProtectedResource, withSupabase } from "@supabase/server";

import { registerTools } from "./tools.ts";

const INSTRUCTIONS = `IA Master centralise les projets d'Antoine et leurs tâches.
Avant de travailler sur un projet, lis son contexte avec contexte_projet.
Pour avancer, prends une tâche avec prochaine_tache, fais le travail, puis enregistre le livrable avec deposer_resultat.
Réponds en français.`;

export default {
  fetch: pipeline(
    [withOAuthProtectedResource(), withSupabase<Database>({ auth: "user" })],
    async (req, { supabase }) => {
      const handler = createMcpHandler(
        () => {
          const server = new McpServer(
            { name: "ia-master", version: "0.1.0" },
            { instructions: INSTRUCTIONS },
          );
          registerTools(server, supabase);
          return server;
        },
        { onerror: (error) => console.error("Requête MCP en échec", error) },
      );
      return handler.fetch(req);
    },
  ),
};
