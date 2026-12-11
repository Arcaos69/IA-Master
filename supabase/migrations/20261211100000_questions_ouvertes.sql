-- Les questions du Master qui attendent Antoine : une seule source de vérité, lue par l'app (alertes) et par la
-- fonction « push » (rappels).
--
-- Une question attend quand, dans la conversation d'un Master, la dernière réponse terminée qui porte un bloc
-- « question » exécuté n'est suivie d'aucun message d'Antoine (role user, kind text). Une question plus récente remplace
-- donc l'ancienne ; les rapports et informations automatiques (kind report / event) ne sont pas une réponse. Les projets
-- archivés ne réclament plus rien.
--
-- security_invoker : la vue lit les tables avec les droits de celui qui la consulte, la sécurité par ligne
-- « propriétaire uniquement » s'applique donc telle quelle.

-- Retrouver la dernière question d'une conversation sans relire toutes ses réponses.
create index chat_messages_question_idx on public.chat_messages (chat_id, created_at desc)
  where role = 'assistant' and status = 'done' and actions @> '[{"kind": "question", "status": "done"}]'::jsonb;

create view public.open_questions
with (security_invoker = true) as
select
  m.id as message_id,
  c.id as chat_id,
  c.owner_id,
  p.id as project_id,
  p.name as project_name,
  p.color as project_color,
  q.question,
  m.created_at as asked_at
from public.chats c
join public.projects p on p.id = c.project_id and p.status <> 'archived'
cross join lateral (
  select a.id, a.created_at, a.actions
  from public.chat_messages a
  where a.chat_id = c.id and a.role = 'assistant' and a.status = 'done'
    and a.actions @> '[{"kind": "question", "status": "done"}]'::jsonb
  order by a.created_at desc
  limit 1
) m
-- Plusieurs blocs « question » dans la même réponse : le dernier.
cross join lateral (
  select coalesce(e.value ->> 'message', '') as question
  from jsonb_array_elements(m.actions) with ordinality as e (value, n)
  where e.value ->> 'kind' = 'question' and e.value ->> 'status' = 'done'
  order by e.n desc
  limit 1
) q
where c.kind = 'master'
  and not exists (
    select 1 from public.chat_messages u
    where u.chat_id = c.id and u.role = 'user' and u.kind = 'text' and u.created_at > m.created_at
  );

revoke all on public.open_questions from public, anon, authenticated, service_role;
grant select on public.open_questions to authenticated, service_role;
