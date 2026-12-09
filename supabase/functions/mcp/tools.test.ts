// Test des outils MCP de bout en bout (JSON-RPC), avec une base simulée en mémoire.
// Lancer : deno test --allow-env supabase/functions/mcp/
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { assert, fakeDb, type Row } from "../_shared/fake-db.ts";
import { registerTools } from "./tools.ts";

const P = "11111111-1111-4111-8111-111111111111";
const T1 = "22222222-2222-4222-8222-222222222222";
const T2 = "33333333-3333-4333-8333-333333333333";

function seed() {
  const base = {
    owner_id: "u",
    created_at: "2026-12-07T10:00:00Z",
    updated_at: "2026-12-07T10:00:00Z",
  };
  return {
    projects: [
      {
        ...base,
        id: P,
        name: "Site vitrine",
        goal: "Lancer le site.",
        context_summary: "",
        status: "active",
        color: "ocre",
        repo_url: "",
        claude_kit: true,
      },
    ],
    tasks: [
      {
        ...base,
        id: T1,
        project_id: P,
        title: "Rédiger l’accueil",
        description: "",
        kind: "writing",
        status: "todo",
        position: 0,
      },
      {
        ...base,
        id: T2,
        project_id: P,
        title: "Publier",
        description: "",
        kind: "other",
        status: "done",
        position: 1,
      },
    ],
    notes: [],
    runs: [],
  } as Record<string, Row[]>;
}

async function call(
  tables: Record<string, Row[]>,
  name: string,
  args: Row = {},
) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, fakeDb(tables) as never);
    return server;
  });
  const res = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const raw = await res.text();
  const json = raw.startsWith("{")
    ? JSON.parse(raw)
    : JSON.parse(
        raw
          .split("\n")
          .find((l) => l.startsWith("data:"))!
          .slice(5),
      );
  if (json.error) throw new Error(JSON.stringify(json.error));
  return json.result as { content: { text: string }[]; isError?: boolean };
}

Deno.test("lister_projets compte les tâches ouvertes", async () => {
  const r = await call(seed(), "lister_projets");
  const list = JSON.parse(r.content[0].text);
  assert(list.length === 1 && list[0].taches_ouvertes === 1, r.content[0].text);
});

Deno.test(
  "prochaine_tache passe la tâche en cours et renvoie la consigne",
  async () => {
    const db = seed();
    const r = await call(db, "prochaine_tache", { projet_id: P });
    assert(
      r.content[0].text.includes("# Ta tâche : Rédiger l’accueil"),
      r.content[0].text,
    );
    assert(r.content[0].text.includes(`tache_id = ${T1}`), "id manquant");
    assert(db.tasks[0].status === "in_progress", "statut non mis à jour");
  },
);

Deno.test(
  "deposer_resultat crée une exécution et passe la tâche à valider",
  async () => {
    const db = seed();
    await call(db, "deposer_resultat", {
      tache_id: T1,
      resultat: "# Accueil",
      modele: "claude-opus",
      fournisseur: "anthropic",
    });
    assert(
      db.runs.length === 1 && db.runs[0].channel === "subscription_mcp",
      JSON.stringify(db.runs),
    );
    assert(
      db.tasks[0].status === "review" &&
        db.tasks[0].chosen_model_id === "claude-opus",
      JSON.stringify(db.tasks[0]),
    );
  },
);

Deno.test("les arguments invalides sont refusés", async () => {
  const r = await call(seed(), "deposer_resultat", {
    tache_id: "pas-un-uuid",
    resultat: "",
    modele: "x",
    fournisseur: "inconnu",
  }).catch((e) => ({ content: [{ text: String(e) }], isError: true }));
  assert(r.isError, "aurait dû échouer");
});

Deno.test("creer_tache puis contexte_projet", async () => {
  const db = seed();
  await call(db, "creer_tache", {
    projet_id: P,
    titre: "Choisir un hébergeur",
    type: "research",
  });
  const r = await call(db, "contexte_projet", { projet_id: P });
  assert(
    r.content[0].text.includes("Choisir un hébergeur (Recherche)"),
    r.content[0].text,
  );
});

Deno.test(
  "creer_projet crée le projet avec sa couleur et son dépôt",
  async () => {
    const db = seed();
    const r = await call(db, "creer_projet", {
      nom: "Morphofolio",
      objectif: "Suivre mes cryptos.",
      couleur: "lagon",
      depot_github: "https://github.com/moi/crypto-app",
    });
    assert(JSON.parse(r.content[0].text).projet_id, r.content[0].text);
    const p = db.projects.find((x) => x.name === "Morphofolio");
    assert(
      p?.color === "lagon" &&
        p?.repo_url === "https://github.com/moi/crypto-app",
      JSON.stringify(p),
    );
  },
);

Deno.test(
  "creer_projet refuse une adresse de dépôt qui n’est pas GitHub",
  async () => {
    const r = await call(seed(), "creer_projet", {
      nom: "X",
      depot_github: "https://example.com/a/b",
    }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    assert(r.isError === true, JSON.stringify(r));
  },
);
