-- Refonte 3/5 : chaque partie d'un projet a une conversation de pilotage (Claude Opus, effort élevé)
-- qui écrit les prompts pour Claude Code et relit son travail.
-- kind : « free » (discussion libre) ou « pilot » (pilotage d'une partie).
-- effort : niveau de réflexion demandé à Claude Code (variable CLAUDE_CODE_EFFORT_LEVEL), ou null.

alter table public.chats
  add column kind text not null default 'free' check (kind in ('free', 'pilot')),
  add column effort text check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  add constraint chats_pilot_has_task check (kind <> 'pilot' or task_id is not null);

-- Une seule conversation de pilotage par partie.
create unique index chats_one_pilot_per_task on public.chats (task_id) where kind = 'pilot';

-- Kit Claude Code (Sonnet travaille, Opus conseille, deep-worker et un explorateur Haiku en sous-agents) :
-- activé par défaut sur chaque projet ; la conversation de pilotage le fait installer dans le dépôt.
alter table public.projects add column claude_kit boolean not null default true;
