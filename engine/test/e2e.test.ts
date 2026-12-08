// Bout en bout sur une vraie base Supabase locale (supabase start) : app ↔ base ↔ moteur ↔ outil.
// Lancé en CI avec IA_MASTER_E2E_URL, IA_MASTER_E2E_ANON_KEY et IA_MASTER_E2E_SERVICE_KEY.
import type { ChatMessage, Database } from '@ia-master/core';
import { createClient } from '@supabase/supabase-js';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

const url = Deno.env.get('IA_MASTER_E2E_URL');
const anon = Deno.env.get('IA_MASTER_E2E_ANON_KEY');
const service = Deno.env.get('IA_MASTER_E2E_SERVICE_KEY');

Deno.test({
  name: 'discussion complète : envoi, réponse en direct, reprise, arrêt, sécurité',
  ignore: !url || !anon || !service,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const here = new URL('.', import.meta.url).pathname;
    const home = Deno.makeTempDirSync();
    const log = `${home}/log.txt`;
    Deno.env.set('IA_MASTER_HOME', home);
    Deno.env.set('IA_MASTER_SUPABASE_URL', url!);
    Deno.env.set('IA_MASTER_SUPABASE_KEY', anon!);
    Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
    Deno.env.set('IA_MASTER_AGY_CMD', `${here}fixtures/fake-agy.sh`);
    Deno.env.set('FAKE_LOG', log);
    Deno.writeTextFileSync(log, '');

    // Modules chargés après la configuration de l'environnement.
    const { defaultConfig, saveConfig } = await import('../src/config.ts');
    const { detectProfiles } = await import('../src/detect.ts');
    const { registerEngine, startEngine } = await import('../src/engine.ts');
    const { runOfficialTool } = await import('../src/runners.ts');
    const { createDb } = await import('../src/supabase.ts');

    const admin = createClient<Database>(url!, service!, { auth: { persistSession: false } });
    const email = `antoine+${crypto.randomUUID().slice(0, 8)}@example.com`;
    const password = 'mot-de-passe-de-test';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert(!created.error, created.error?.message);

    // Côté app (navigateur ou téléphone).
    const app = createClient<Database>(url!, anon!, { auth: { persistSession: false } });
    assert(!(await app.auth.signInWithPassword({ email, password })).error);

    // Côté PC : le moteur.
    const cfg = { ...defaultConfig(), engineName: 'PC de test', setupDone: true, claudeProfiles: [{ id: 'claude-1', label: 'Claude (compte 1)' }] };
    saveConfig(cfg);
    const engineDb = createDb(cfg);
    assert(!(await engineDb.auth.signInWithPassword({ email, password })).error);
    let profiles = await detectProfiles(cfg);
    assertEquals(profiles.map((p) => [p.id, p.ready]), [['claude-1', true], ['antigravity', true]]);
    const engineId = await registerEngine(engineDb, cfg, profiles);
    const logs: string[] = [];
    const engine = startEngine({
      db: engineDb,
      engineId,
      profiles: () => profiles,
      redetect: async () => (profiles = await detectProfiles(cfg)),
      runTool: runOfficialTool,
      log: (m) => logs.push(m),
    });

    try {
      // L'app voit le moteur en ligne avec ses profils.
      const engines = await app.from('engines').select('*');
      assertEquals(engines.data?.length, 1);
      assertEquals(engines.data?.[0].profiles.map((p) => p.id), ['claude-1', 'antigravity']);

      const project = await app.from('projects').insert({ name: 'Site vitrine', goal: 'Lancer le site' }).select().single();
      const chat = await app
        .from('chats')
        .insert({ project_id: project.data!.id, system_context: 'Projet : Site vitrine' })
        .select()
        .single();
      const chatId = chat.data!.id;

      // Suivi en temps réel, comme l'écran de discussion.
      const seen: ChatMessage[] = [];
      const channel = app
        .channel('test')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages', filter: `chat_id=eq.${chatId}` }, (p) =>
          seen.push(p.new as ChatMessage),
        );
      await new Promise<void>((resolve) => channel.subscribe((s) => s === 'SUBSCRIBED' && resolve()));

      const waitFor = async (id: string, statuses: string[], ms = 20_000) => {
        const start = Date.now();
        while (Date.now() - start < ms) {
          const { data } = await app.from('chat_messages').select('*').eq('id', id).single();
          if (data && statuses.includes(data.status)) return data;
          await new Promise((r) => setTimeout(r, 200));
        }
        throw new Error(`Statut ${statuses} non atteint. Journal du moteur : ${logs.join(' | ')}`);
      };

      // 1. Premier message à Claude (l'outil prend 1 s : la réponse « en cours » doit être visible).
      Deno.env.set('FAKE_SLEEP', '1');
      const first = await app.rpc('send_chat_message', {
        p_chat_id: chatId,
        p_content: 'Bonjour',
        p_engine_id: engineId,
        p_profile_id: 'claude-1',
        p_model: 'sonnet',
      });
      assert(!first.error, first.error?.message);
      const reply = await waitFor(first.data!, ['done', 'error']);
      assertEquals(reply.status, 'done', reply.error ?? '');
      assertEquals(reply.content, 'Bonjour !');
      Deno.env.delete('FAKE_SLEEP');
      for (let i = 0; i < 50 && !seen.some((m) => m.id === first.data && m.status === 'done'); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const live = seen.filter((m) => m.id === first.data).map((m) => `${m.status}:${m.content}`);
      assert(live.includes('running:Bon'), `l’app voit le texte s’écrire en direct (reçu : ${JSON.stringify(live)})`);
      assert(live.some((x) => x.startsWith('done:')), 'l’app reçoit la fin de la réponse en direct');
      const sessions = (await app.from('chats').select('sessions').eq('id', chatId).single()).data!.sessions;
      assertEquals(sessions['claude-1'], 'sess-123');
      let fake = Deno.readTextFileSync(log);
      assertStringIncludes(fake, 'PROMPT:Bonjour');
      assertStringIncludes(fake, 'Projet : Site vitrine');
      assertStringIncludes(fake, `CONFIG:${home}/comptes/claude-1`);

      // 2. Suite : reprise de la conversation de Claude.
      Deno.writeTextFileSync(log, '');
      const second = await app.rpc('send_chat_message', {
        p_chat_id: chatId,
        p_content: 'Et ensuite ?',
        p_engine_id: engineId,
        p_profile_id: 'claude-1',
        p_model: 'opus',
      });
      assertEquals((await waitFor(second.data!, ['done', 'error'])).status, 'done');
      fake = Deno.readTextFileSync(log);
      assertStringIncludes(fake, '--resume sess-123');
      assertStringIncludes(fake, '--model opus');

      // 3. Passage à Gemini : l'historique lui est transmis.
      Deno.writeTextFileSync(log, '');
      const third = await app.rpc('send_chat_message', {
        p_chat_id: chatId,
        p_content: 'Ton avis, Gemini ?',
        p_engine_id: engineId,
        p_profile_id: 'antigravity',
        p_model: '',
      });
      const gem = await waitFor(third.data!, ['done', 'error']);
      assertEquals(gem.content, 'Salut Antoine');
      assertStringIncludes(Deno.readTextFileSync(log), 'Antoine : Bonjour');

      // 4. Arrêt pendant une réponse.
      Deno.env.set('FAKE_SLEEP', '15');
      const fourth = await app.rpc('send_chat_message', {
        p_chat_id: chatId,
        p_content: 'Une longue réponse',
        p_engine_id: engineId,
        p_profile_id: 'claude-1',
        p_model: 'sonnet',
      });
      await waitFor(fourth.data!, ['running']);
      await new Promise((r) => setTimeout(r, 500));
      await app.from('chat_messages').update({ status: 'cancel_requested' }).eq('id', fourth.data!);
      const cancelled = await waitFor(fourth.data!, ['cancelled', 'done', 'error'], 10_000);
      assertEquals(cancelled.status, 'cancelled');
      Deno.env.delete('FAKE_SLEEP');

      // 5. Un autre compte ne voit rien.
      const other = createClient<Database>(url!, anon!, { auth: { persistSession: false } });
      const otherEmail = `autre+${crypto.randomUUID().slice(0, 8)}@example.com`;
      await admin.auth.admin.createUser({ email: otherEmail, password, email_confirm: true });
      await other.auth.signInWithPassword({ email: otherEmail, password });
      assertEquals((await other.from('chat_messages').select('id')).data?.length, 0);
      assertEquals((await other.rpc('claim_chat_job', { p_engine_id: engineId })).data?.length ?? 0, 0);

      await app.removeChannel(channel);
    } finally {
      await engine.stop();
    }
    const after = await app.from('engines').select('last_seen_at').eq('id', engineId).single();
    assertEquals(new Date(after.data!.last_seen_at).getTime(), 0, 'hors ligne tout de suite à l’arrêt');
  },
});
