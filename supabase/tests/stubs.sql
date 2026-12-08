create schema extensions; grant usage on schema extensions to public;
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role; grant execute on function auth.uid() to public;
create schema vault; create table vault.secrets(id uuid primary key default gen_random_uuid(), secret text, name text);
create function vault.create_secret(s text, n text default null, d text default null) returns uuid language sql as $$ insert into vault.secrets(secret,name) values (s,n) returning id $$;
create view vault.decrypted_secrets as select id, secret as decrypted_secret, name from vault.secrets;
-- mimic new-project defaults: no automatic grants
revoke all on schema public from public; grant usage on schema public to anon;
create publication supabase_realtime;
