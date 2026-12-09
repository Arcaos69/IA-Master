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
      // La limite lue dans la sortie de Claude Code est enregistrée (une ligne par compte et par fenêtre).
      let quota: { window: string; label: string; used_pct: number | null; resets_at: string | null; status: string | null }[] = [];
      for (let i = 0; i < 50 && quota.length === 0; i++) {
        quota = (await app.from('quota_readings').select('*').eq('profile_id', 'claude-1')).data ?? [];
        if (quota.length === 0) await new Promise((r) => setTimeout(r, 100));
      }
      assertEquals(quota.map((q) => [q.window, q.label, Number(q.used_pct), q.status]), [['five_hour', '5 heures', 30, 'allowed']]);
      assertEquals(Date.parse(quota[0].resets_at ?? ''), 1796814000 * 1000);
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

      // 3 bis. Photo jointe : rangée dans l'espace privé, récupérée par le moteur, signalée à Claude.
      Deno.writeTextFileSync(log, '');
      const me = (await app.auth.getUser()).data.user!.id;
      const path = `${me}/${chatId}/1-note.txt`;
      const up = await app.storage.from('pieces-jointes').upload(path, new TextEncoder().encode('Contenu secret du fichier'), {
        contentType: 'text/plain',
      });
      assert(!up.error, up.error?.message);
      const withFile = await app.rpc('send_chat_message', {
        p_chat_id: chatId,
        p_content: '',
        p_engine_id: engineId,
        p_profile_id: 'claude-1',
        p_model: 'sonnet',
        p_attachments: [{ path, name: 'note.txt', type: 'text/plain', size: 25 }],
      });
      assert(!withFile.error, withFile.error?.message);
      assertEquals((await waitFor(withFile.data!, ['done', 'error'])).status, 'done');
      fake = Deno.readTextFileSync(log);
      assertStringIncludes(fake, '=Contenu secret du fichier');
      assertStringIncludes(fake, 'nom d\'origine : note.txt');
      assertStringIncludes(fake, 'Read(./fichiers-joints/**)');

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
      const stolen = await other.storage.from('pieces-jointes').download(path);
      assert(stolen.error, 'un autre compte ne peut pas lire les fichiers joints');
      const planted = await other.storage.from('pieces-jointes').upload(`${me}/${chatId}/intrus.txt`, new TextEncoder().encode('x'));
      assert(planted.error, 'un autre compte ne peut rien déposer chez Antoine');

      await app.removeChannel(channel);
    } finally {
      await engine.stop();
    }
    const after = await app.from('engines').select('last_seen_at').eq('id', engineId).single();
    assertEquals(new Date(after.data!.last_seen_at).getTime(), 0, 'hors ligne tout de suite à l’arrêt');
  },
});

Deno.test({
  name: 'serveur cloud : appairage par code, connexion d’un compte depuis l’app',
  ignore: !url || !anon || !service,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const here = new URL('.', import.meta.url).pathname;
    const home = Deno.makeTempDirSync();
    Deno.env.set('IA_MASTER_HOME', home);
    Deno.env.set('IA_MASTER_SUPABASE_URL', url!);
    Deno.env.set('IA_MASTER_SUPABASE_KEY', anon!);
    Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
    Deno.env.set('FAKE_LOG', `${home}/log.txt`);
    Deno.env.set('FAKE_NEED_LOGIN', '1');

    const { defaultConfig, saveConfig } = await import('../src/config.ts');
    const { detectProfiles } = await import('../src/detect.ts');
    const { registerEngine } = await import('../src/engine.ts');
    const { defaultLoginSpec, defaultLogout, startCommands } = await import('../src/commands.ts');
    const { pairWithCode, reportInstall, serverConfig } = await import('../src/server.ts');
    const { createDb } = await import('../src/supabase.ts');

    const admin = createClient<Database>(url!, service!, { auth: { persistSession: false } });
    const email = `serveur+${crypto.randomUUID().slice(0, 8)}@example.com`;
    const password = 'mot-de-passe-de-test';
    assert(!(await admin.auth.admin.createUser({ email, password, email_confirm: true })).error);
    const app = createClient<Database>(url!, anon!, { auth: { persistSession: false } });
    assert(!(await app.auth.signInWithPassword({ email, password })).error);

    // L'app crée le code ; le serveur l'utilise sans jamais connaître le mot de passe.
    const pairing = await app.rpc('create_engine_pairing');
    assert(!pairing.error, pairing.error?.message);
    const code = pairing.data!;
    const env: Record<string, string> = { IA_MASTER_CLAUDE_COMPTES: '1', IA_MASTER_GEMINI: 'non' };
    const cfg = serverConfig(defaultConfig(), (k) => env[k]);
    saveConfig(cfg);
    const db = createDb(cfg);
    // Suivi de l'installation : visible dans l'app avant l'appairage.
    await reportInstall(cfg, code, 'Paquets installés.');
    const suivi = await app.from('engine_pairings').select('last_report').is('used_at', null).single();
    assertStringIncludes(suivi.data?.last_report ?? '', 'Paquets installés.');
    assertEquals(await pairWithCode(db, cfg, code), email);
    // Code à usage unique.
    const other = createDb({ ...cfg, auth: {} });
    let reused = '';
    await pairWithCode(other, { ...cfg, auth: {} }, code).catch((e) => (reused = String(e)));
    assertStringIncludes(reused, 'déjà utilisé');

    let profiles = await detectProfiles(cfg);
    assertEquals(profiles.map((p) => [p.id, p.ready]), [['claude-1', false]]);
    const engineId = await registerEngine(db, cfg, profiles, 'server');
    const commands = startCommands({
      db,
      engineId,
      deps: {
        profiles: () => profiles,
        redetect: async () => {
          profiles = await detectProfiles(cfg);
          await db.from('engines').update({ profiles }).eq('id', engineId);
          return profiles;
        },
        loginSpec: defaultLoginSpec,
        logout: defaultLogout,
        restart: () => {},
        log: () => {},
        codePollMs: 200,
      },
    });

    const until = async <T>(read: () => Promise<T | null | undefined>, what: string): Promise<T> => {
      const end = Date.now() + 20_000;
      while (Date.now() < end) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error(`Délai dépassé : ${what}`);
    };

    try {
      const engine = await app.from('engines').select('kind').eq('id', engineId).single();
      assertEquals(engine.data?.kind, 'server');

      // Antoine clique « Connecter » dans Réglages.
      const cmd = await app.from('engine_commands').insert({ engine_id: engineId, kind: 'login', profile_id: 'claude-1' }).select().single();
      assert(!cmd.error, cmd.error?.message);
      const read = async () => (await app.from('engine_commands').select('*').eq('id', cmd.data!.id).single()).data;
      const waiting = await until(async () => {
        const r = await read();
        return r?.status === 'waiting_code' ? r : null;
      }, 'lien de connexion');
      assertStringIncludes(waiting.url ?? '', 'https://claude.ai/oauth/authorize');

      // Il se connecte sur la page officielle puis recopie le code dans l'app.
      assert(!(await app.from('engine_commands').update({ code: 'BON-CODE' }).eq('id', cmd.data!.id)).error);
      const done = await until(async () => {
        const r = await read();
        return r?.status === 'done' || r?.status === 'error' ? r : null;
      }, 'fin de la connexion');
      assertEquals(done.status, 'done', done.message ?? '');
      assertEquals(done.code, null);
      const after = await app.from('engines').select('profiles').eq('id', engineId).single();
      assertEquals(after.data?.profiles.map((p) => p.ready), [true]);
    } finally {
      await commands.stop();
      Deno.env.delete('FAKE_NEED_LOGIN');
    }
  },
});
