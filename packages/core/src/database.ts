// Types de la base pour @supabase/supabase-js, écrits à la main à partir de la migration initiale.
// À remplacer par `supabase gen types typescript` une fois le projet Supabase créé.
import type { AccountKind, AiProvider, ProjectStatus, TaskKind, TaskStatus, WorkChannel } from './domain.ts';

type Timestamps = { created_at: string; updated_at: string };

export type ProviderAccount = {
  id: string;
  owner_id: string;
  provider: AiProvider;
  label: string;
  kind: AccountKind;
  secret_id: string | null;
  key_hint: string | null;
  monthly_budget_usd: number;
} & Timestamps;

export type Project = {
  id: string;
  owner_id: string;
  name: string;
  goal: string;
  context_summary: string;
  status: ProjectStatus;
} & Timestamps;

export type Task = {
  id: string;
  owner_id: string;
  project_id: string;
  title: string;
  description: string;
  kind: TaskKind;
  status: TaskStatus;
  position: number;
  recommended_model_id: string | null;
  chosen_model_id: string | null;
  channel: WorkChannel | null;
} & Timestamps;

export type Run = {
  id: string;
  owner_id: string;
  task_id: string;
  account_id: string | null;
  model_id: string;
  provider: AiProvider;
  channel: WorkChannel;
  prompt: string;
  output: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  rating: -1 | 1 | null;
  created_at: string;
};

export type Note = {
  id: string;
  owner_id: string;
  project_id: string;
  task_id: string | null;
  title: string;
  body: string;
} & Timestamps;

type Generated = 'id' | 'owner_id' | 'created_at' | 'updated_at';

type TableDef<Row, Insert> = {
  Row: Row;
  Insert: Insert;
  Update: Partial<Insert>;
  Relationships: [];
};

type InsertOf<Row, Required extends keyof Row> = Pick<Row, Required> &
  Partial<Omit<Row, Required | Generated>>;

export type Database = {
  public: {
    Tables: {
      provider_accounts: TableDef<
        ProviderAccount,
        Pick<ProviderAccount, 'provider' | 'label' | 'kind'> &
          Partial<Pick<ProviderAccount, 'monthly_budget_usd'>>
      >;
      projects: TableDef<Project, InsertOf<Project, 'name'>>;
      tasks: TableDef<Task, InsertOf<Task, 'project_id' | 'title'>>;
      runs: TableDef<Run, InsertOf<Run, 'task_id' | 'model_id' | 'provider' | 'channel'>>;
      notes: TableDef<Note, InsertOf<Note, 'project_id'>>;
    };
    Views: Record<never, never>;
    Functions: {
      set_provider_key: { Args: { p_account_id: string; p_api_key: string }; Returns: undefined };
      /** Réservé au service_role (fonctions serveur). */
      get_provider_key: { Args: { p_account_id: string }; Returns: string | null };
    };
    Enums: {
      project_status: ProjectStatus;
      task_status: TaskStatus;
      task_kind: TaskKind;
      work_channel: WorkChannel;
      ai_provider: AiProvider;
      account_kind: AccountKind;
    };
    CompositeTypes: Record<never, never>;
  };
};
