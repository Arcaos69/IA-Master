// Base en mémoire pour tester les chantiers : mêmes règles que la vraie (passages d'état permis, un seul réveil du Master).
import {
  type ActionResult,
  canTransition,
  type ChatMessage,
  type Note,
  type RunState,
  statusFor,
  type Task,
} from '@ia-master/core';

import type { ChantierStore, MasterChat, NewMessage, NewTask, NewWorkerChat, ProjectInfo, TaskPatch } from '../src/chantier-store.ts';
import type { ChatInfo, JobStore, MessagePatch } from '../src/job.ts';

type FakeChat = ChatInfo & { title: string; task_id: string | null; profile_id: string | null; model: string | null };

export function memoryStore(engineId = 'engine-1') {
  const projects = new Map<string, ProjectInfo>();
  const tasks = new Map<string, Task>();
  const chats = new Map<string, FakeChat>();
  const messages: ChatMessage[] = [];
  const notes: Note[] = [];
  const saved: Record<string, string> = {};
  let seq = 0;
  let clock = Date.parse('2026-12-09T10:00:00Z');
  const stamp = () => new Date((clock += 1000)).toISOString();
  const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const state = { serverOnline: false, serverSlots: null as number | null };

  const cloneTask = (t: Task): Task => ({ ...t });

  function addProject(p: Partial<ProjectInfo> & { id: string }): ProjectInfo {
    const project: ProjectInfo = { name: 'Recettes', repo_url: 'https://github.com/antoine/recettes', claude_kit: false, auto_merge: true, ...p };
    projects.set(project.id, project);
    return project;
  }

  function addMaster(projectId: string, profileId: string | null = 'claude-1'): string {
    const id = newId();
    chats.set(id, { id, project_id: projectId, system_context: '', sessions: {}, effort: 'high', kind: 'master', title: 'Master', task_id: null, profile_id: profileId, model: 'opus' });
    return id;
  }

  function addTask(t: Partial<Task> & { id: string; project_id: string; title: string }): Task {
    const base: Task = {
      owner_id: 'u',
      description: '',
      kind: 'other',
      status: 'in_progress',
      position: 0,
      recommended_model_id: null,
      chosen_model_id: null,
      channel: null,
      prompt: 'Objectif : ajouter la page. Vérifie avec npm test puis fais ton rapport.',
      run_state: 'queued',
      attempt: 0,
      branch: '',
      pr_number: null,
      pr_url: '',
      worker_chat_id: null,
      last_report: '',
      attention: '',
      engine_id: null,
      queued_at: stamp(),
      depends_on: null,
      finished_at: null,
      paused_at: null,
      renfort: false,
      created_at: stamp(),
      updated_at: stamp(),
    } as Task;
    const task = { ...base, ...t } as Task;
    tasks.set(task.id, task);
    return task;
  }

  const store: ChantierStore & JobStore = {
    project: (id) => Promise.resolve(projects.get(id) ?? null),
    task: (id) => Promise.resolve(tasks.has(id) ? cloneTask(tasks.get(id)!) : null),
    projectTasks: (projectId) => Promise.resolve([...tasks.values()].filter((t) => t.project_id === projectId).map(cloneTask)),
    queuedTasks: () =>
      Promise.resolve(
        [...tasks.values()]
          .filter((t) => t.run_state === 'queued' && (t.engine_id === null || t.engine_id === engineId))
          .sort((a, b) => (a.queued_at ?? '').localeCompare(b.queued_at ?? ''))
          .map(cloneTask),
      ),
    myTasks: (states, updatedSince) =>
      Promise.resolve(
        [...tasks.values()]
          .filter((t) => t.engine_id === engineId && states.includes(t.run_state) && (!updatedSince || t.updated_at >= updatedSince))
          .map(cloneTask),
      ),
    taskSummaries: (ids) => Promise.resolve(ids.filter((id) => tasks.has(id)).map((id) => cloneTask(tasks.get(id)!))),
    taskStates: (ids) => Promise.resolve(Object.fromEntries(ids.filter((id) => tasks.has(id)).map((id) => [id, tasks.get(id)!.run_state]))),
    pausedTaskIds: (ids) => Promise.resolve(new Set(ids.filter((id) => !!tasks.get(id)?.paused_at))),
    createTask: (t: NewTask) => Promise.resolve(cloneTask(addTask({ ...t, status: 'in_progress', run_state: 'queued', attempt: 0 }))),
    moveTask(id, from, patch: TaskPatch) {
      const task = tasks.get(id);
      if (!task || !from.includes(task.run_state)) return Promise.resolve(null);
      if (patch.run_state && !canTransition(task.run_state, patch.run_state)) {
        return Promise.reject(new Error(`Un chantier ne peut pas passer de « ${task.run_state} » à « ${patch.run_state} ».`));
      }
      const wasQueued = task.run_state;
      Object.assign(task, patch);
      if (patch.run_state === 'queued' && wasQueued !== 'queued') task.queued_at = stamp();
      // Comme le trigger de la base : la pause ne survit pas à un chantier qui n'est plus en file ni en cours.
      if (task.run_state !== 'queued' && task.run_state !== 'running') task.paused_at = null;
      task.status = statusFor(task.run_state, task.attention);
      task.updated_at = stamp();
      return Promise.resolve(cloneTask(task));
    },
    patchTask(id, patch) {
      const task = tasks.get(id);
      if (task) Object.assign(task, patch);
      return Promise.resolve();
    },
    serverOnline: () => Promise.resolve(state.serverOnline),
    serverSlots: () => Promise.resolve(state.serverSlots),
    createWorkerChat(c: NewWorkerChat) {
      const id = newId();
      chats.set(id, { id, project_id: c.project_id, system_context: c.system_context, sessions: {}, effort: c.effort, kind: 'worker', title: c.title, task_id: c.task_id, profile_id: null, model: c.model });
      return Promise.resolve(id);
    },
    lastMessage: (chatId) => Promise.resolve([...messages].filter((m) => m.chat_id === chatId).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null),
    recentMessages: (chatId, limit) =>
      Promise.resolve([...messages].filter((m) => m.chat_id === chatId).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit)),
    addMessage(chatId, m: NewMessage) {
      const row: ChatMessage = {
        id: newId(),
        owner_id: 'u',
        chat_id: chatId,
        role: m.role,
        content: m.content ?? '',
        status: m.status ?? 'done',
        engine_id: m.engine_id ?? null,
        profile_id: m.profile_id ?? null,
        model: m.model ?? null,
        error: m.error ?? null,
        usage: null,
        attachments: [],
        notice: null,
        kind: m.kind ?? 'text',
        chantier_id: m.chantier_id ?? null,
        actions: [],
        created_at: stamp(),
        updated_at: stamp(),
      };
      messages.push(row);
      return Promise.resolve({ ...row });
    },
    abandonRunning(chatId) {
      for (const m of messages) if (m.chat_id === chatId && ['running', 'pending', 'cancel_requested'].includes(m.status)) m.status = 'cancelled';
      return Promise.resolve();
    },
    masterChat: (projectId): Promise<MasterChat | null> => {
      const chat = [...chats.values()].find((c) => c.project_id === projectId && c.kind === 'master');
      return Promise.resolve(chat ? { id: chat.id, profile_id: chat.profile_id } : null);
    },
    requestMasterReply(chatId, engine, profileId, model) {
      const mine = messages.filter((m) => m.chat_id === chatId);
      if (mine.some((m) => ['pending', 'running', 'cancel_requested'].includes(m.status))) return Promise.resolve(null);
      const lastUser = mine.filter((m) => m.role === 'user').map((m) => m.created_at).sort().at(-1);
      const lastAssistant = mine.filter((m) => m.role === 'assistant').map((m) => m.created_at).sort().at(-1);
      if (!lastUser || (lastAssistant && lastAssistant >= lastUser)) return Promise.resolve(null);
      const row: ChatMessage = {
        id: newId(), owner_id: 'u', chat_id: chatId, role: 'assistant', content: '', status: 'pending', engine_id: engine, profile_id: profileId,
        model, error: null, usage: null, attachments: [], notice: null, kind: 'text', chantier_id: null, actions: [], created_at: stamp(), updated_at: stamp(),
      };
      messages.push(row);
      return Promise.resolve(row.id);
    },
    setActions(messageId, actions: ActionResult[]) {
      const m = messages.find((x) => x.id === messageId);
      if (m) m.actions = actions;
      return Promise.resolve();
    },
    notes: (projectId) => Promise.resolve(notes.filter((n) => n.project_id === projectId)),
    deleteNote(projectId, noteId) {
      const i = notes.findIndex((n) => n.project_id === projectId && n.id === noteId);
      if (i >= 0) notes.splice(i, 1);
      return Promise.resolve();
    },
    addNote(projectId, title, body) {
      notes.push({ id: newId(), owner_id: 'u', project_id: projectId, task_id: null, title, body, kind: 'step', created_at: stamp(), updated_at: stamp() });
      return Promise.resolve();
    },
    // --- JobStore (discussions) ---
    loadChat: (chatId) => Promise.resolve(chats.get(chatId)!),
    loadHistory: (chatId) =>
      Promise.resolve(messages.filter((m) => m.chat_id === chatId && ['done', 'pending', 'running'].includes(m.status)).sort((a, b) => a.created_at.localeCompare(b.created_at))),
    updateMessage(id: string, patch: MessagePatch) {
      const m = messages.find((x) => x.id === id);
      if (m) Object.assign(m, patch);
      return Promise.resolve();
    },
    saveSession(chatId, profileId, session) {
      chats.get(chatId)!.sessions[profileId] = session;
      saved[`${chatId}:${profileId}`] = session;
      return Promise.resolve();
    },
    saveQuota: () => Promise.resolve(),
    downloadAttachment: () => Promise.reject(new Error('pas de pièce jointe')),
  };

  return {
    store,
    projects,
    tasks,
    chats,
    messages,
    notes,
    saved,
    state,
    addProject,
    addMaster,
    addTask,
    stateOf: (id: string): RunState => tasks.get(id)!.run_state,
    messagesOf: (chatId: string) => messages.filter((m) => m.chat_id === chatId),
  };
}
