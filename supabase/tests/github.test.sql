-- Connexion GitHub : le jeton est dans Vault, lisible seulement par le service_role (fonction « github »),
-- jamais par l'app. Droits par colonne, sécurité par ligne, remplacement à la reconnexion, nettoyage des secrets.
-- Vault est remplacé par un bouchon (stubs.sql) : vault.secrets liste ce qui serait chiffré.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');

-- Connexion d'Antoine (e1) par la fonction « github » (service_role).
set local role service_role;
select public.save_github_connection(
  '00000000-0000-0000-0000-0000000000e1', 'gho_jeton_secret_1234567890', null, 'antoine-d',
  'https://avatars.githubusercontent.com/u/1?v=4', array['repo', 'read:user'], null);
select public.save_github_connection(
  '00000000-0000-0000-0000-0000000000e2', 'gho_jeton_de_marie_0987654321', null, 'marie',
  '', array['repo'], null);
do $$
declare v record;
begin
  assert (select count(*) from public.github_connections) = 2, 'une ligne par utilisateur';
  select * into v from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1');
  assert v.token = 'gho_jeton_secret_1234567890', 'le service_role relit le jeton';
  assert v.refresh_token is null and v.expires_at is null, 'ni rafraîchissement ni expiration';
  assert (select count(*) from public.get_github_credentials('00000000-0000-0000-0000-0000000000ff')) = 0, 'inconnu : rien';
  -- Le jeton n'est jamais écrit dans la table elle-même.
  assert not exists (select 1 from public.github_connections c where c::text like '%gho_%'), 'aucun jeton en clair dans la table';
  -- Le service_role ne crée pas de connexion à la main (sans passer par Vault).
  begin
    insert into public.github_connections (owner_id, secret_id, login) values ('00000000-0000-0000-0000-0000000000e1', gen_random_uuid(), 'x');
    raise exception 'insertion directe possible';
  exception when insufficient_privilege then null;
  end;
  begin perform public.save_github_connection('00000000-0000-0000-0000-0000000000e1', 'court', null, 'x', '', '{}', null); raise exception 'jeton trop court accepté'; exception when sqlstate '22023' then null; end;
  begin perform public.save_github_connection('00000000-0000-0000-0000-0000000000e1', 'gho_jeton_secret_1234567890', null, 'pas un login!', '', '{}', null); raise exception 'login invalide accepté'; exception when check_violation then null; end;
  begin perform public.save_github_connection('00000000-0000-0000-0000-0000000000e1', 'gho_jeton_secret_1234567890', null, 'ok', 'https://evil.example/a.png', '{}', null); raise exception 'avatar hors GitHub accepté'; exception when check_violation then null; end;
end;
$$;
reset role;
do $$
begin
  assert (select count(*) from vault.secrets) = 2, 'un secret Vault par jeton';
  assert exists (select 1 from vault.secrets where secret = 'gho_jeton_secret_1234567890'), 'le jeton est dans Vault';
end;
$$;

-- Antoine (e1) : voit login, avatar et droits ; jamais le jeton ni sa référence Vault.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
declare v record;
begin
  select login, avatar_url, scopes into v from public.github_connections;
  assert v.login = 'antoine-d' and v.scopes = array['repo', 'read:user'], 'e1 lit sa connexion';
  assert v.avatar_url like 'https://avatars.githubusercontent.com/%', 'avatar lisible';
  assert (select count(*) from public.github_connections) = 1, 'e1 ne voit que la sienne';
  begin perform secret_id from public.github_connections; raise exception 'secret_id lisible'; exception when insufficient_privilege then null; end;
  begin perform refresh_secret_id from public.github_connections; raise exception 'refresh_secret_id lisible'; exception when insufficient_privilege then null; end;
  begin perform * from public.github_connections; raise exception 'select * accepté (secret_id exposé)'; exception when insufficient_privilege then null; end;
  begin perform count(*) from vault.secrets; raise exception 'Vault lisible'; exception when insufficient_privilege then null; end;
  begin perform count(*) from vault.decrypted_secrets; raise exception 'secrets déchiffrés lisibles'; exception when insufficient_privilege then null; end;
  begin insert into public.github_connections (owner_id, secret_id, login) values (auth.uid(), gen_random_uuid(), 'x'); raise exception 'insertion possible'; exception when insufficient_privilege then null; end;
  begin update public.github_connections set login = 'pirate'; raise exception 'modification possible'; exception when insufficient_privilege then null; end;
  begin delete from public.github_connections; raise exception 'suppression directe possible'; exception when insufficient_privilege then null; end;
  begin perform public.get_github_credentials(auth.uid()); raise exception 'e1 déchiffre son jeton'; exception when insufficient_privilege then null; end;
  begin perform public.save_github_connection(auth.uid(), 'gho_jeton_pirate_1234567', null, 'x', '', '{}', null); raise exception 'e1 écrit un jeton'; exception when insufficient_privilege then null; end;
  begin perform public.update_github_token(auth.uid(), 'gho_jeton_pirate_1234567', null, null); raise exception 'e1 remplace son jeton'; exception when insufficient_privilege then null; end;
  begin perform public.delete_github_connection(auth.uid()); raise exception 'e1 appelle delete_github_connection'; exception when insufficient_privilege then null; end;
  begin perform count(*) from public.github_device_flows; raise exception 'demandes en cours lisibles'; exception when insufficient_privilege then null; end;
  begin insert into public.github_device_flows (owner_id, device_code, expires_at) values (auth.uid(), 'device-code-123', now()); raise exception 'demande créée par l''app'; exception when insufficient_privilege then null; end;
end;
$$;

-- Marie (e2) ne voit pas la connexion d'Antoine.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
begin
  assert (select count(*) from public.github_connections) = 1, 'e2 ne voit que la sienne';
  assert (select login from public.github_connections) = 'marie', 'e2 voit marie';
end;
$$;
reset role;

-- Anonyme : rien.
set local role anon;
do $$
begin
  begin perform count(*) from public.github_connections; raise exception 'anon lit les connexions'; exception when insufficient_privilege then null; end;
  begin perform public.get_github_credentials('00000000-0000-0000-0000-0000000000e1'); raise exception 'anon déchiffre'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- Demande de connexion en cours : réservée au service_role.
set local role service_role;
insert into public.github_device_flows (owner_id, device_code, interval_s, expires_at)
  values ('00000000-0000-0000-0000-0000000000e1', 'device-code-secret-40-caracteres-ok', 5, now() + interval '15 minutes');
do $$
begin
  assert (select count(*) from public.github_device_flows) = 1, 'le service_role gère les demandes';
  begin
    insert into public.github_device_flows (owner_id, device_code, expires_at) values ('00000000-0000-0000-0000-0000000000e1', 'device-code-2-secret', now());
    raise exception 'deux demandes pour un même utilisateur';
  exception when unique_violation then null;
  end;
  begin
    insert into public.github_device_flows (owner_id, device_code, interval_s, expires_at) values ('00000000-0000-0000-0000-0000000000e2', 'device-code-3-secret', 0, now());
    raise exception 'délai nul accepté';
  exception when check_violation then null;
  end;
end;
$$;
reset role;

-- Reconnexion : le jeton est remplacé dans Vault (pas de doublon), un jeton de rafraîchissement est ajouté.
set local role service_role;
select public.save_github_connection(
  '00000000-0000-0000-0000-0000000000e1', 'gho_nouveau_jeton_abcdef', 'ghr_rafraichissement_abcdef', 'antoine-d',
  'https://avatars.githubusercontent.com/u/1?v=4', array['repo', 'read:user'], now() + interval '8 hours');
do $$
declare v record;
begin
  assert (select count(*) from public.github_connections) = 2, 'toujours une ligne par utilisateur';
  select * into v from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1');
  assert v.token = 'gho_nouveau_jeton_abcdef', 'nouveau jeton';
  assert v.refresh_token = 'ghr_rafraichissement_abcdef', 'jeton de rafraîchissement';
  assert v.expires_at > now(), 'expiration enregistrée';
end;
$$;
reset role;
do $$
begin
  assert (select count(*) from vault.secrets) = 3, 'jeton remplacé sur place + un secret de rafraîchissement';
  assert not exists (select 1 from vault.secrets where secret = 'gho_jeton_secret_1234567890'), 'ancien jeton effacé';
end;
$$;
set local role service_role;

-- Rafraîchissement : le jeton et l'expiration changent, la connexion reste.
do $$
declare v record;
begin
  assert public.update_github_token('00000000-0000-0000-0000-0000000000e1', 'gho_jeton_rafraichi_123456', 'ghr_nouveau_refresh_123456', now() + interval '8 hours');
  select * into v from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1');
  assert v.token = 'gho_jeton_rafraichi_123456' and v.refresh_token = 'ghr_nouveau_refresh_123456', 'jetons remplacés';
  assert not public.update_github_token('00000000-0000-0000-0000-0000000000ff', 'gho_jeton_rafraichi_123456', null, null), 'inconnu : faux';
end;
$$;

reset role;
do $$
begin
  assert (select count(*) from vault.secrets) = 3, 'rafraîchissement : pas de secret en plus';
end;
$$;
set local role service_role;

-- Verrou de rafraîchissement : un seul appel le prend, le suivant attend ; il se rend, expire seul, et le nouveau jeton le lève.
do $$
begin
  assert public.claim_github_refresh('00000000-0000-0000-0000-0000000000e1', 15), 'le premier prend le verrou';
  assert not public.claim_github_refresh('00000000-0000-0000-0000-0000000000e1', 15), 'le second attend';
  assert public.claim_github_refresh('00000000-0000-0000-0000-0000000000e2', 15), 'un autre utilisateur n''est pas gêné';
  perform public.release_github_refresh('00000000-0000-0000-0000-0000000000e1');
  assert public.claim_github_refresh('00000000-0000-0000-0000-0000000000e1', 15), 'verrou rendu : on peut le reprendre';
  assert public.update_github_token('00000000-0000-0000-0000-0000000000e1', 'gho_jeton_rafraichi_654321', null, now() + interval '8 hours');
  assert (select refreshing_until from public.github_connections where owner_id = '00000000-0000-0000-0000-0000000000e1') is null, 'nouveau jeton : verrou levé';
  assert (select refresh_token from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1')) = 'ghr_nouveau_refresh_123456', 'sans nouveau refresh_token, l''ancien reste';
  assert public.claim_github_refresh('00000000-0000-0000-0000-0000000000e1', 15);
end;
$$;
-- Le service_role n'écrit pas dans la table : le verrou expiré se simule depuis le rôle d'administration.
reset role;
update public.github_connections set refreshing_until = now() - interval '1 second' where owner_id = '00000000-0000-0000-0000-0000000000e1';
set local role service_role;
do $$
begin
  assert public.claim_github_refresh('00000000-0000-0000-0000-0000000000e1', 15), 'verrou expiré : repris';
  perform public.release_github_refresh('00000000-0000-0000-0000-0000000000e1');
  assert not public.claim_github_refresh('00000000-0000-0000-0000-0000000000ff', 15), 'inconnu : faux';
end;
$$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  begin perform public.claim_github_refresh(auth.uid(), 15); raise exception 'e1 prend le verrou'; exception when insufficient_privilege then null; end;
  begin perform public.release_github_refresh(auth.uid()); raise exception 'e1 rend le verrou'; exception when insufficient_privilege then null; end;
  begin perform refreshing_until from public.github_connections; raise exception 'refreshing_until lisible'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;
set local role service_role;

-- Reconnexion sans jeton de rafraîchissement : l'ancien secret est supprimé.
select public.save_github_connection(
  '00000000-0000-0000-0000-0000000000e1', 'gho_sans_refresh_abcdefgh', null, 'antoine-d', '', array['repo'], null);
do $$
begin
  assert (select refresh_token from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1')) is null, 'plus de rafraîchissement';
  assert (select refresh_secret_id from public.github_connections where owner_id = '00000000-0000-0000-0000-0000000000e1') is null, 'référence effacée';
end;
$$;
reset role;
do $$
begin
  assert (select count(*) from vault.secrets) = 2, 'secret de rafraîchissement retiré de Vault';
end;
$$;
set local role service_role;

-- Déconnexion : ligne, secret Vault et demande en cours disparaissent.
do $$
begin
  assert public.delete_github_connection('00000000-0000-0000-0000-0000000000e1'), 'déconnexion';
  assert (select count(*) from public.github_connections) = 1, 'seule la connexion de marie reste';
  assert (select count(*) from public.github_device_flows) = 0, 'demande en cours effacée';
  assert (select count(*) from public.get_github_credentials('00000000-0000-0000-0000-0000000000e1')) = 0, 'plus de jeton';
  assert not public.delete_github_connection('00000000-0000-0000-0000-0000000000e1'), 'déjà déconnecté : faux';
end;
$$;
reset role;
do $$
begin
  assert (select count(*) from vault.secrets) = 1, 'secret d''Antoine effacé de Vault';
end;
$$;

-- Suppression du compte : le jeton disparaît de Vault avec lui.
delete from auth.users where id = '00000000-0000-0000-0000-0000000000e2';
do $$
begin
  assert (select count(*) from public.github_connections) = 0, 'connexion supprimée avec le compte';
  assert (select count(*) from vault.secrets) = 0, 'aucun jeton orphelin dans Vault';
end;
$$;
rollback;
