// Types de la base pour @supabase/supabase-js, écrits à la main à partir de la migration initiale.
// À remplacer par `supabase gen types typescript` une fois le projet Supabase créé.
// Tables des discussions : migration 20261208090000_discussions_moteur_local.sql.
import type {
  AccountKind,
  AiProvider,
  EngineTool,
  ProjectStatus,
  TaskKind,
  TaskStatus,
  WorkChannel,
} from './domain.ts';
import type { Attachment } from './attachments.ts';
import type { RunState } from './chantiers.ts';
import type { ActionResult } from './master-blocks.ts';
import type { NotificationType } from './notifications.ts';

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
  /** Une des teintes de l'app (vermillon, ocre, sauge…). */
  color: string;
  /** Dépôt GitHub du projet, ou chaîne vide. */
  repo_url: string;
  /** Kit Claude Code (répartition Haiku / Sonnet / Opus) à installer dans le dépôt. */
  claude_kit: boolean;
  /** Le Master peut fusionner lui-même les PR des chantiers (après relecture et tests réussis). Activé par défaut. */
  auto_merge: boolean;
} & Timestamps;

/**
 * Une tâche est un chantier du Master (migration 20261209150000_master_chantiers.sql) : une branche, une session
 * Claude Code de travail, une PR. `status` suit `run_state` (voir statusFor dans chantiers.ts).
 */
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
  /** Prompt complet donné à Claude Code au lancement. */
  prompt: string;
  run_state: RunState;
  /** Nombre de passages de Claude Code (1 au lancement, +1 à chaque correction). */
  attempt: number;
  /** « ia-master/<id court>-<titre> », ou chaîne vide tant que le chantier n'est pas lancé. */
  branch: string;
  pr_number: number | null;
  pr_url: string;
  /** Discussion de la session Claude Code de travail (chats.kind = « worker »). */
  worker_chat_id: string | null;
  /**
   * Renfort demandé par le Master : le prochain passage de Claude Code se fait avec Opus. Remis à false quand ce passage
   * aboutit. Absent d'une base sans la migration « renfort ».
   */
  renfort?: boolean;
  /** Dernier rapport du chantier (le même texte est posté dans la conversation du Master). */
  last_report: string;
  /** Pourquoi ce chantier attend Antoine (fusion refusée, échec…), ou chaîne vide. */
  attention: string;
  /** Moteur qui exécute le chantier. */
  engine_id: string | null;
  /** Entrée dans la file d'attente (le plus ancien démarre en premier). */
  queued_at: string | null;
  /** Chantier du même projet dont celui-ci attend la fusion avant de démarrer (migration 20261214100000), ou null. */
  depends_on: string | null;
  /** Date de fin, écrite par la base : null tant que le chantier n'est pas terminé (migration 20261211110000). */
  finished_at: string | null;
  /** Date de la pause manuelle d'Antoine (migration 20261218100000) : null = pas en pause. Seulement « queued » ou « running ». */
  paused_at: string | null;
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
  /** 'step' : prochaine étape, tenue à jour par le Master ; 'idea' : idée d'Antoine. */
  kind: NoteKind;
} & Timestamps;

export type NoteKind = 'step' | 'idea';

/** Un profil du moteur local : un outil officiel connecté à un compte (ex. « Claude, compte 2 »). */
export type EngineProfile = {
  id: string;
  tool: EngineTool;
  label: string;
  /** Vrai quand l'outil est installé et connecté à un compte. */
  ready: boolean;
  /** Explication quand il n'est pas prêt (en français). */
  detail?: string;
  models: { id: string; label: string }[];
  /**
   * Gemini seulement : vrai quand le serveur a explicitement activé Antigravity pour les chantiers (variable
   * IA_MASTER_AGY_WORKER_ARGS). Absent ou faux : Gemini ne peut pas faire de chantier. Aucune incidence sur Claude.
   */
  worker_ready?: boolean;
  /** Groq seulement : ce moteur transcrit la voix (vrai), ou sa clé est refusée (faux). Absent : ancien moteur. */
  transcription?: boolean;
};

export type Engine = {
  id: string;
  owner_id: string;
  name: string;
  /** pc : sur un ordinateur d'Antoine ; server : sur un serveur dans le cloud (toujours allumé). */
  kind: 'pc' | 'server';
  platform: string;
  version: string;
  profiles: EngineProfile[];
  /** Chantiers que ce moteur fait en même temps. Absent ou vide : ancien moteur ou base pas à jour. */
  max_chantiers?: number | null;
  last_seen_at: string;
  created_at: string;
};

export type Chat = {
  id: string;
  owner_id: string;
  project_id: string | null;
  task_id: string | null;
  title: string;
  engine_id: string | null;
  profile_id: string | null;
  model: string | null;
  system_context: string;
  sessions: Record<string, string>;
  /**
   * free : discussion libre. master : le Master du projet (une par projet). worker : session Claude Code d'un
   * chantier. pilot : ancienne conversation de pilotage d'une partie (conservée).
   */
  kind: ChatKind;
  /** Niveau de réflexion demandé à Claude Code, ou null (réglage par défaut de l'outil). */
  effort: ChatEffort | null;
} & Timestamps;

export const CHAT_KINDS = ['free', 'pilot', 'master', 'worker'] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];
export const CHAT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ChatEffort = (typeof CHAT_EFFORTS)[number];

export const CHAT_MESSAGE_STATUSES = ['pending', 'running', 'done', 'error', 'cancel_requested', 'cancelled'] as const;
export type ChatMessageStatus = (typeof CHAT_MESSAGE_STATUSES)[number];

/** Une fenêtre de limite vue pendant une réponse : jauge (en %) au départ et à la fin, et sa remise à zéro. */
export type ChatUsageQuotaWindow = {
  /** Dernière mesure connue avant le départ. Absente après une remise à zéro pendant la réponse (pas de hausse à calculer). */
  from?: number;
  /** Dernière mesure reçue pendant la réponse. */
  to?: number;
  resets_at?: string;
};

/** Ce que la réponse a consommé sur le compte qui l'a faite (mesures déjà vues par le moteur, aucun appel de plus). */
export type ChatUsageQuota = {
  profile_id: string;
  five_hour?: ChatUsageQuotaWindow;
  seven_day?: ChatUsageQuotaWindow;
};

export type ChatUsage = {
  /** Hausse des jauges Claude pendant la réponse (écran Agents : prévision des limites). */
  quota?: ChatUsageQuota;
  input_tokens?: number;
  output_tokens?: number;
  /** Estimation de l'outil ; avec un abonnement, rien n'est facturé en plus. */
  cost_usd?: number;
  duration_ms?: number;
  /** Part de input_tokens relue depuis le cache (peu coûteuse). Absent sur les réponses plus anciennes. */
  cache_read_tokens?: number;
  /** Part de input_tokens écrite dans le cache (la plus coûteuse). */
  cache_write_tokens?: number;
  /** Appels au modèle pendant la réponse (un par tour d'outil). */
  turns?: number;
  /** Taille du contexte au dernier appel de la réponse. */
  context_tokens?: number;
  /** Résumés automatiques de la conversation pendant la réponse. Absent s'il n'y en a eu aucun. */
  compactions?: number;
};

export type ChatMessage = {
  id: string;
  owner_id: string;
  chat_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: ChatMessageStatus;
  engine_id: string | null;
  profile_id: string | null;
  model: string | null;
  error: string | null;
  usage: ChatUsage | null;
  /** Fichiers joints par Antoine (messages « user » seulement). */
  attachments: Attachment[];
  /**
   * Information sur la réponse, affichée sous la bulle : par exemple « Limite atteinte sur Claude 1 :
   * réponse faite avec Claude 2. » quand le moteur a changé de compte. null quand il n'y a rien à dire.
   */
  notice: string | null;
  /**
   * text : message normal. report : rapport d'un chantier, posté par le moteur. event : information automatique
   * (échec, fusion refusée…). Les deux derniers sont écrits comme un message d'Antoine pour que le Master les lise.
   */
  kind: MessageKind;
  /** Chantier concerné par un rapport ou un événement. */
  chantier_id: string | null;
  /** Résultat de chaque bloc d'action de la réponse du Master, dans l'ordre (écrit par le moteur). */
  actions: ActionResult[];
  /** Date de la dernière modification par Antoine (message modifié après son envoi), ou null. */
  edited_at?: string | null;
} & Timestamps;

export const MESSAGE_KINDS = ['text', 'report', 'event'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const QUOTA_STATUSES = ['allowed', 'allowed_warning', 'rejected'] as const;
/** allowed : sous le seuil ; allowed_warning : proche de la limite ; rejected : limite atteinte. */
export type QuotaStatus = (typeof QUOTA_STATUSES)[number];

/**
 * Dernière mesure d'une limite d'abonnement (fenêtre de 5 h, de 7 jours…), relevée par le moteur
 * dans la sortie de l'outil officiel. Une ligne par compte et par fenêtre : jamais de chiffre inventé,
 * used_pct reste null quand l'outil ne le dit pas. Migration 20261209120000_quotas.sql.
 */
export type QuotaReading = {
  id: string;
  owner_id: string;
  engine_id: string;
  /** Compte concerné (« claude-1 », « claude-2 », « antigravity », « groq »…). */
  profile_id: string;
  tool: EngineTool;
  /** Clé de la fenêtre : « five_hour », « seven_day »… ou « gemini:<groupe>:5h ». */
  window: string;
  /** Libellé lisible pour l'écran : « 5 heures », « 7 jours », « Gemini Pro · semaine ». */
  label: string;
  status: QuotaStatus | null;
  /** Part de la limite déjà utilisée, de 0 à 100, ou null si inconnue. */
  used_pct: number | null;
  /** Remise à zéro de la fenêtre, ou null si inconnue. */
  resets_at: string | null;
  /** Origine de la mesure : « officiel » = lue dans la sortie de l'outil officiel. */
  source: string;
  measured_at: string;
};

export const RESUME_STATES = ['a_faire', 'faite', 'annulee'] as const;
export type ResumeState = (typeof RESUME_STATES)[number];

/**
 * Reprise programmée : le moteur relance une tâche à une heure donnée, sur un compte Claude précis, parce que le compte
 * était presque au bout. Une seule « a_faire » par discussion. Migration 20261210090000_reprises_programmees.sql.
 */
export type ScheduledResume = {
  id: string;
  owner_id: string;
  /** Moteur qui relancera la tâche. */
  engine_id: string | null;
  /** Discussion à relancer (le Master, une discussion libre ou la session de travail d'un chantier). */
  chat_id: string;
  task_id: string | null;
  /** Compte sur lequel reprendre (« claude-1 »…). */
  profile_id: string;
  prevue_a: string;
  etat: ResumeState;
  raison: string;
} & Timestamps;

export const ENGINE_COMMAND_STATUSES = [
  'pending',
  'running',
  'waiting_code',
  'code_sent',
  'done',
  'error',
  'cancelled',
] as const;
export type EngineCommandStatus = (typeof ENGINE_COMMAND_STATUSES)[number];

/** Commande envoyée à un moteur depuis l'app (connexion d'un compte, mise à jour…). */
export type EngineCommand = {
  id: string;
  owner_id: string;
  engine_id: string;
  /** add_ai : ajout d'une IA gratuite (la clé passe un instant par `code`) ; logout la retire. */
  kind: 'login' | 'logout' | 'update' | 'refresh' | 'add_ai';
  profile_id: string | null;
  status: EngineCommandStatus;
  /** Lien officiel de connexion (Anthropic ou Google) à ouvrir. */
  url: string | null;
  /** Code recopié depuis la page officielle ; effacé dès sa transmission. */
  code: string | null;
  message: string | null;
} & Timestamps;

export type TranscriptionStatusValue = 'pending' | 'running' | 'done' | 'error' | 'cancelled';
/** bad_key : Groq refuse la clé ; failed : toute autre panne. */
export type TranscriptionErrorCode = 'no_key' | 'bad_key' | 'too_large' | 'rate_limit' | 'timeout' | 'failed';

/** Voix à transcrire par un moteur ; l'audio est effacé dès le traitement, la ligne dès la lecture du texte. */
export type TranscriptionRequest = {
  id: string;
  owner_id: string;
  engine_id: string;
  /** Chemin dans l'espace de stockage privé « transcriptions ». */
  audio_path: string;
  status: TranscriptionStatusValue;
  text: string | null;
  error_code: TranscriptionErrorCode | null;
  /** Secondes à attendre après une limite atteinte. */
  retry_after: number | null;
} & Timestamps;

/** Code d'appairage d'un serveur (seule son empreinte est gardée). */
export type EnginePairing = {
  id: string;
  owner_id: string;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  /** Dernier message d'installation envoyé par le serveur avant d'être relié. */
  last_report: string | null;
  reported_at: string | null;
  created_at: string;
};

/**
 * Appareil abonné aux notifications web push (un navigateur ou une app installée).
 * Migration 20261209130000_notifications_push.sql ; ajouté par la fonction register_push_subscription.
 */
export type PushSubscriptionRow = {
  id: string;
  owner_id: string;
  /** Adresse du service de notification du navigateur : secrète, propre à l'appareil. */
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Un appareil Android qui reçoit les notifications (jeton Firebase Cloud Messaging).
 * Migration 20261213100000_notifications_android.sql ; ajouté par la fonction register_fcm_token.
 */
export type FcmTokenRow = {
  id: string;
  owner_id: string;
  /** Jeton FCM : secret, propre à l'appareil. */
  token: string;
  device: string | null;
  created_at: string;
  updated_at: string;
};

/** Un interrupteur de notification ; l'absence de ligne veut dire « activé ». */
export type NotificationPrefRow = {
  owner_id: string;
  type: NotificationType;
  enabled: boolean;
  updated_at: string;
};

/** Mémoire des alertes déjà envoyées (réservée aux fonctions serveur). */
export type NotificationStateRow = {
  owner_id: string;
  key: string;
  state: string;
  updated_at: string;
};

/** Réglages du push générés automatiquement (réservés aux fonctions serveur) : clés VAPID, adresse, secret. */
export type PushConfigRow = {
  id: true;
  functions_url: string | null;
  /** Paire de clés au format JWK : { publicKey, privateKey }. */
  vapid_keys: { publicKey: object; privateKey: object } | null;
  trigger_secret: string;
  updated_at: string;
};

/**
 * Connexion GitHub d'Antoine, telle que l'app a le droit de la lire (migration 20261209140000_github.sql).
 * Le jeton est dans Vault et ne sort jamais ; secret_id et refresh_secret_id ne sont pas lisibles non plus :
 * l'app nomme donc ses colonnes (un « select * » est refusé).
 */
export type GithubConnection = {
  owner_id: string;
  login: string;
  avatar_url: string;
  /** Droits accordés (« repo », « read:user »). */
  scopes: string[];
  /** Date d'expiration du jeton, ou null (il n'expire pas). */
  expires_at: string | null;
} & Timestamps;

/** Demande de connexion en cours : device_code gardé côté serveur (réservé à la fonction « github »). */
export type GithubDeviceFlowRow = {
  owner_id: string;
  device_code: string;
  interval_s: number;
  next_poll_at: string;
  expires_at: string;
  created_at: string;
};

/**
 * Une question du Master qui attend Antoine (vue open_questions, migration 20261211100000_questions_ouvertes.sql) :
 * au plus une par projet, la plus récente, tant qu'il n'a rien écrit après.
 */
export type OpenQuestion = {
  /** Réponse du Master qui porte la question. */
  message_id: string;
  chat_id: string;
  owner_id: string;
  project_id: string;
  project_name: string;
  project_color: string;
  /** Texte du bloc « question » (voir parseQuestion). */
  question: string;
  asked_at: string;
};

/**
 * Choix des IA de l'utilisateur (migration 20261212100000_choix_des_ia.sql) : une ligne par utilisateur. Une valeur
 * null = réglage par défaut (Master sur Claude Opus, chantiers sur Claude Sonnet).
 */
export type AiChoice = {
  owner_id: string;
  master_tool: EngineTool | null;
  master_profile_id: string | null;
  master_model: string | null;
  worker_tool: EngineTool | null;
  worker_profile_id: string | null;
  worker_model: string | null;
  /** Mode focus (migration 20261217100000_mode_focus.sql) : compte Claude à finir avant l'autre ; null = pas de focus. */
  focus_profile_id: string | null;
  /** Fin du focus (en général la remise à zéro de la semaine du compte) ; null = sans date de fin. */
  focus_until: string | null;
  /** Mode Urgence (migration 20261223090000_mode_urgence.sql) : tous les comptes Claude jusqu'à 100 %. Exclut le focus. */
  urgence_active?: boolean;
  /** Fin du mode Urgence ; null = jusqu'à l'arrêt par Antoine. */
  urgence_until?: string | null;
  updated_at: string;
};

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
      tasks: TableDef<Task, InsertOf<Task, 'project_id' | 'title'> & { id?: string }>;
      runs: TableDef<Run, InsertOf<Run, 'task_id' | 'model_id' | 'provider' | 'channel'>>;
      notes: TableDef<Note, InsertOf<Note, 'project_id'>>;
      engines: TableDef<Engine, InsertOf<Engine, 'name'>>;
      chats: TableDef<Chat, Partial<Omit<Chat, Generated>>>;
      chat_messages: TableDef<ChatMessage, InsertOf<ChatMessage, 'chat_id' | 'role'>>;
      quota_readings: TableDef<
        QuotaReading,
        InsertOf<QuotaReading, 'engine_id' | 'profile_id' | 'tool' | 'window' | 'label'>
      >;
      reprises_programmees: TableDef<ScheduledResume, InsertOf<ScheduledResume, 'chat_id' | 'profile_id' | 'prevue_a'>>;
      engine_commands: TableDef<EngineCommand, InsertOf<EngineCommand, 'engine_id' | 'kind'>>;
      engine_pairings: TableDef<EnginePairing, Record<never, never>>;
      transcription_requests: TableDef<TranscriptionRequest, InsertOf<TranscriptionRequest, 'engine_id' | 'audio_path'>>;
      push_subscriptions: TableDef<PushSubscriptionRow, Record<never, never>>;
      fcm_tokens: TableDef<FcmTokenRow, Record<never, never>>;
      notification_prefs: TableDef<
        NotificationPrefRow,
        Pick<NotificationPrefRow, 'type' | 'enabled'> & Partial<Pick<NotificationPrefRow, 'owner_id'>>
      >;
      notification_state: TableDef<
        NotificationStateRow,
        Pick<NotificationStateRow, 'owner_id' | 'key' | 'state'>
      >;
      push_config: TableDef<PushConfigRow, Partial<PushConfigRow>>;
      github_connections: TableDef<GithubConnection, Record<never, never>>;
      ai_choices: TableDef<AiChoice, Partial<Omit<AiChoice, Generated>>>;
      github_device_flows: TableDef<
        GithubDeviceFlowRow,
        Pick<GithubDeviceFlowRow, 'owner_id' | 'device_code' | 'expires_at'> &
          Partial<Pick<GithubDeviceFlowRow, 'interval_s' | 'next_poll_at'>>
      >;
    };
    Views: {
      open_questions: { Row: OpenQuestion; Relationships: [] };
    };
    Functions: {
      set_provider_key: { Args: { p_account_id: string; p_api_key: string }; Returns: undefined };
      /** Réservé au service_role (fonctions serveur). */
      get_provider_key: { Args: { p_account_id: string }; Returns: string | null };
      /** Écrit le message et la réponse en attente ; renvoie l'id de la réponse. */
      send_chat_message: {
        Args: {
          p_chat_id: string;
          p_content: string;
          p_engine_id: string | null;
          p_profile_id: string | null;
          p_model: string | null;
          p_attachments?: Attachment[];
        };
        Returns: string;
      };
      /** Remplace le texte d'un message d'Antoine, retire ce qui suit, oublie les sessions ; renvoie l'id de la nouvelle réponse en attente. */
      edit_chat_message: {
        Args: {
          p_message_id: string;
          p_content: string;
          p_engine_id: string | null;
          p_profile_id: string | null;
          p_model: string | null;
        };
        Returns: string;
      };
      /** Réserve la prochaine réponse à produire pour ce moteur (0 ou 1 ligne). */
      claim_chat_job: { Args: { p_engine_id: string }; Returns: ChatMessage[] };
      /** Code d'appairage d'un serveur, affiché une seule fois (seule son empreinte est gardée). */
      create_engine_pairing: { Args: Record<never, never>; Returns: string };
      /** Réservé au service_role (fonction engine-pair). */
      consume_engine_pairing: { Args: { p_code: string }; Returns: string | null };
      /** Annule les scripts de serveur pas encore utilisés ; renvoie leur nombre. */
      revoke_engine_pairings: { Args: Record<never, never>; Returns: number };
      /**
       * Moteur : prépare la réponse du Master à un rapport ou un événement qu'il vient de poster. Renvoie l'id de la
       * réponse en attente, ou null s'il y en a déjà une, ou si le dernier message n'est pas un message à traiter.
       */
      request_master_reply: {
        Args: { p_chat_id: string; p_engine_id: string; p_profile_id: string; p_model: string };
        Returns: string | null;
      };
      /** Réservé au service_role (fonction engine-pair). */
      record_engine_report: { Args: { p_code: string; p_report: string }; Returns: boolean };
      /** Abonne cet appareil aux notifications ; renvoie l'id de l'abonnement. */
      register_push_subscription: {
        Args: { p_endpoint: string; p_p256dh: string; p_auth: string; p_user_agent?: string | null };
        Returns: string;
      };
      register_fcm_token: {
        Args: { p_token: string; p_device?: string | null };
        Returns: string;
      };
      /** Réservé au service_role (fonction push) : prend la main sur un changement d'état, sans doublon. */
      claim_notification_state: {
        Args: { p_owner: string; p_key: string; p_from: string | null; p_to: string | null };
        Returns: boolean;
      };
      /** Réservé au service_role (fonction github) : range le jeton dans Vault et enregistre la connexion. */
      save_github_connection: {
        Args: {
          p_owner: string;
          p_token: string;
          p_refresh: string | null;
          p_login: string;
          p_avatar: string | null;
          p_scopes: string[];
          p_expires_at: string | null;
        };
        Returns: undefined;
      };
      /** Réservé au service_role (fonction github) : déchiffre le jeton. Jamais appelé par l'app ni le moteur. */
      get_github_credentials: {
        Args: { p_owner: string };
        Returns: { token: string; refresh_token: string | null; expires_at: string | null }[];
      };
      /** Réservé au service_role : remplace le jeton après un rafraîchissement. */
      update_github_token: {
        Args: { p_owner: string; p_token: string; p_refresh: string | null; p_expires_at: string | null };
        Returns: boolean;
      };
      /** Réservé au service_role : réserve le rafraîchissement du jeton (vrai pour un seul appel à la fois). */
      claim_github_refresh: { Args: { p_owner: string; p_hold_s: number }; Returns: boolean };
      /** Réservé au service_role : rend le verrou de rafraîchissement après un échec. */
      release_github_refresh: { Args: { p_owner: string }; Returns: undefined };
      /** Réservé au service_role : déconnecte GitHub (ligne, secrets Vault, demande en cours). */
      delete_github_connection: { Args: { p_owner: string }; Returns: boolean };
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
