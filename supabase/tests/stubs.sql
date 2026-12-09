create schema extensions; grant usage on schema extensions to public;
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role; grant execute on function auth.uid() to public;
create schema vault; create table vault.secrets(id uuid primary key default gen_random_uuid(), secret text, name text);
create function vault.create_secret(s text, n text default null, d text default null) returns uuid language sql as $$ insert into vault.secrets(secret,name) values (s,n) returning id $$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null) returns void language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name) where id = secret_id $$;
create view vault.decrypted_secrets as select id, secret as decrypted_secret, name from vault.secrets;
-- mimic new-project defaults: no automatic grants
revoke all on schema public from public; grant usage on schema public to anon;
create publication supabase_realtime;
-- pg_net et pg_cron n'existent pas en local : bouchons qui notent les appels (net.calls, cron.job).
create schema net;
create table net.calls (id bigserial primary key, url text, body jsonb, headers jsonb, timeout_milliseconds int);
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds int default 2000)
  returns bigint language sql as $$
    insert into net.calls (url, body, headers, timeout_milliseconds) values (url, body, headers, timeout_milliseconds) returning id
  $$;
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text unique, schedule text, command text);
create table cron.job_run_details (runid bigserial primary key, end_time timestamptz);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
    on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid
$$;
