import {
  type GithubActivity,
  type GithubPull,
  type GithubRepo,
  parseRepoFullName,
  parseRepoUrl,
  repoFullName,
  repoUrlOf,
  sinceFr,
} from '@ia-master/core';
import { useRouter } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CI_LOOK, CiPill } from '@/components/ci-pill';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Accent, Radius, Spacing, Tap } from '@/constants/theme';
import { useGithub } from '@/hooks/use-github';
import { useTheme } from '@/hooks/use-theme';
import { errorMessage } from '@/lib/errors';
import { getGithubActivity, type GithubError, listGithubRepos, needsConnection, openUrl } from '@/lib/github';
import { updateProject } from '@/lib/data';

/** Carte « GitHub » d'un projet : dépôt choisi, état des tests, derniers commits et PR. */
export function ProjectGithub({
  projectId,
  repoUrl,
  color,
  onRepoChanged,
}: {
  projectId: string;
  repoUrl: string;
  color: string;
  onRepoChanged: () => void;
}) {
  const theme = useTheme();
  const ref = parseRepoUrl(repoUrl);
  const repo = ref ? repoFullName(ref) : null;
  const [changing, setChanging] = useState(false);

  // Pas de lecture tant qu'on choisit un dépôt ; `load` ne change que si le dépôt change (sinon, boucle de rechargements).
  const load = useMemo(() => (repo && !changing ? () => getGithubActivity(repo) : null), [repo, changing]);
  const activity = useGithub(load);
  const picking = !repo || changing;

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.head}>
        <View style={[styles.pin, { backgroundColor: color }]} />
        <ThemedText type="label">GitHub</ThemedText>
        {repo && !picking && (
          <Pressable role="link" aria-label={`Ouvrir ${repo} sur GitHub`} onPress={() => openUrl(repoUrlOf(ref!))} style={styles.tap}>
            <ThemedText type="code" style={{ color: theme.accentText }}>
              {repo}
            </ThemedText>
          </Pressable>
        )}
        <View style={styles.flex} />
        {repo && !picking && (
          <>
            <Pressable role="button" aria-label="Actualiser GitHub" onPress={activity.reload} style={styles.tap}>
              <ThemedText type="small" style={{ color: theme.accentText }}>
                Actualiser
              </ThemedText>
            </Pressable>
            <Pressable role="button" aria-label="Choisir un autre dépôt" onPress={() => setChanging(true)} style={styles.tap}>
              <ThemedText type="small" style={{ color: theme.accentText }}>
                Changer
              </ThemedText>
            </Pressable>
          </>
        )}
      </View>

      {picking ? (
        <RepoPicker
          current={repo}
          unreadable={Boolean(repoUrl) && !ref}
          repoUrl={repoUrl}
          onCancel={repo ? () => setChanging(false) : undefined}
          onPick={async (fullName) => {
            const picked = parseRepoFullName(fullName);
            if (!picked) throw new Error('Nom de dépôt invalide.');
            await updateProject(projectId, { repo_url: repoUrlOf(picked) });
            setChanging(false);
            onRepoChanged();
          }}
        />
      ) : (
        <ActivityView
          loading={activity.loading}
          error={activity.error}
          activity={activity.data}
          onRetry={activity.reload}
          onChange={() => setChanging(true)}
        />
      )}
    </ThemedView>
  );
}

/** Bouton qui mène à Réglages quand GitHub n'est pas relié (ou que la connexion a expiré). */
function ConnectPrompt({ expired }: { expired: boolean }) {
  const router = useRouter();
  return (
    <View style={styles.block}>
      <ThemedText type="small">
        {expired
          ? 'La connexion à GitHub a expiré. Reconnecte GitHub pour revoir ce dépôt.'
          : 'GitHub n’est pas encore relié. Connecte-le pour voir les commits, les PR et l’état des tests de ce projet.'}
      </ThemedText>
      <View style={styles.row}>
        <Button label={expired ? 'Reconnecter GitHub' : 'Connecter GitHub'} onPress={() => router.push('/reglages/github', { withAnchor: true })} />
      </View>
    </View>
  );
}

function RepoPicker({
  current,
  unreadable,
  repoUrl,
  onPick,
  onCancel,
}: {
  current: string | null;
  unreadable: boolean;
  repoUrl: string;
  onPick: (fullName: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const theme = useTheme();
  const repos = useGithub(listGithubRepos);
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const all = repos.data ?? [];
    return (q ? all.filter((r) => r.full_name.toLowerCase().includes(q)) : all).slice(0, 8);
  }, [repos.data, filter]);

  async function pick(r: GithubRepo) {
    setSaving(r.full_name);
    setError(null);
    try {
      await onPick(r.full_name);
    } catch (e) {
      setError(errorMessage(e));
      setSaving(null);
    }
  }

  if (repos.error && needsConnection(repos.error)) {
    return <ConnectPrompt expired={repos.error.code === 'reconnect'} />;
  }

  return (
    <View style={styles.block}>
      <ThemedText type="small">
        {current ? 'Choisis un autre dépôt pour ce projet.' : 'Choisis le dépôt GitHub de ce projet dans ta liste.'}
      </ThemedText>
      {unreadable && (
        <ThemedText type="small" themeColor="textSecondary">
          L’adresse actuelle (« {repoUrl} ») n’est pas un dépôt GitHub que je sais lire.
        </ThemedText>
      )}
      {repos.loading && (
        <ThemedText type="small" themeColor="textSecondary">
          Chargement de tes dépôts…
        </ThemedText>
      )}
      {repos.error && !needsConnection(repos.error) && (
        <View style={styles.block}>
          <ThemedText style={styles.danger}>{repos.error.message}</ThemedText>
          <View style={styles.row}>
            <Button variant="secondary" label="Réessayer" onPress={repos.reload} />
          </View>
        </View>
      )}
      {repos.data && repos.data.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          GitHub ne montre aucun dépôt pour ce compte.
        </ThemedText>
      )}
      {repos.data && repos.data.length > 8 && (
        <TextField
          label="Chercher dans mes dépôts"
          value={filter}
          onChangeText={setFilter}
          placeholder="nom du dépôt"
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
      {shown.map((r) => (
        <Pressable
          key={r.full_name}
          role="button"
          aria-label={`Choisir ${r.full_name}`}
          disabled={saving !== null}
          onPress={() => pick(r)}
          style={({ pressed }) => [styles.repoRow, { borderColor: theme.border }, pressed && styles.pressed]}>
          <View style={styles.flex}>
            <ThemedText type="smallBold" numberOfLines={1}>
              {r.full_name}
            </ThemedText>
            <ThemedText type="code" themeColor="textSecondary" numberOfLines={1}>
              {r.private ? 'privé' : 'public'} · {r.pushed_at ? `push ${sinceFr(r.pushed_at, new Date())}` : 'jamais poussé'}
            </ThemedText>
          </View>
          <ThemedText type="label" style={{ color: theme.accentText }}>
            {saving === r.full_name ? '…' : r.full_name === current ? 'Actuel' : 'Choisir'}
          </ThemedText>
        </Pressable>
      ))}
      {repos.data && filter && shown.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Aucun dépôt ne correspond.
        </ThemedText>
      )}
      {error && <ThemedText style={styles.danger}>{error}</ThemedText>}
      {onCancel && (
        <View style={styles.row}>
          <Button variant="secondary" label="Annuler" onPress={onCancel} />
        </View>
      )}
    </View>
  );
}

function ActivityView({
  loading,
  error,
  activity,
  onRetry,
  onChange,
}: {
  loading: boolean;
  error: GithubError | null;
  activity: GithubActivity | null;
  onRetry: () => void;
  onChange: () => void;
}) {
  const [all, setAll] = useState(false);

  if (error) {
    if (needsConnection(error)) return <ConnectPrompt expired={error.code === 'reconnect'} />;
    return (
      <View style={styles.block}>
        <ThemedText style={styles.danger}>{error.message}</ThemedText>
        <View style={styles.row}>
          <Button variant="secondary" label="Réessayer" onPress={onRetry} />
          {(error.code === 'not_found' || error.code === 'forbidden') && (
            <Button variant="secondary" label="Choisir un autre dépôt" onPress={onChange} />
          )}
        </View>
      </View>
    );
  }
  if (!activity) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        {loading ? 'Lecture de GitHub…' : ' '}
      </ThemedText>
    );
  }

  const now = new Date();
  const ci = CI_LOOK[activity.ci.state];
  const commits = all ? activity.commits : activity.commits.slice(0, 5);
  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <CiPill state={activity.ci.state} label={ci.label} />
        <ThemedText type="smallBold">{ci.label}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
          {activity.ci.state === 'pending'
            ? `${activity.ci.pending} sur ${activity.ci.total} en cours`
            : activity.ci.state === 'none'
              ? ''
              : `${activity.ci.total} contrôle${activity.ci.total > 1 ? 's' : ''}`}
        </ThemedText>
      </View>
      {activity.ci.failed.map((job) => (
        <Pressable
          key={job.name}
          role="link"
          disabled={!job.url}
          aria-label={`Voir le contrôle en échec ${job.name}`}
          onPress={() => openUrl(job.url)}
          style={({ pressed }) => [styles.tap, pressed && styles.pressed]}>
          <ThemedText type="code" style={styles.danger}>
            ✕ {job.name}
          </ThemedText>
        </Pressable>
      ))}
      <ThemedText type="small" themeColor="textSecondary">
        Branche {activity.defaultBranch} · dernier push {sinceFr(activity.pushedAt, now)}
      </ThemedText>

      <Section title="Derniers commits" count={activity.commits.length}>
        {commits.length === 0 && <Empty text="Aucun commit pour l’instant." />}
        {commits.map((c) => (
          <Line
            key={c.sha}
            href={c.url}
            lead={c.sha.slice(0, 7)}
            title={c.message}
            meta={`${c.author} · ${sinceFr(c.date, now)}`}
          />
        ))}
        {activity.commits.length > 5 && (
          <Pressable role="button" onPress={() => setAll((v) => !v)} style={styles.tap}>
            <ThemedText type="small" style={styles.more}>
              {all ? 'Voir moins' : `Voir les ${activity.commits.length} commits`}
            </ThemedText>
          </Pressable>
        )}
      </Section>

      <Section title="PR ouvertes" count={activity.openPulls.length}>
        {activity.openPulls.length === 0 && <Empty text="Aucune PR ouverte." />}
        {activity.openPulls.map((p) => (
          <PullLine key={p.number} pull={p} now={now} />
        ))}
      </Section>

      <Section title="PR fusionnées récemment" count={activity.mergedPulls.length}>
        {activity.mergedPulls.length === 0 && <Empty text="Aucune PR fusionnée récemment." />}
        {activity.mergedPulls.map((p) => (
          <PullLine key={p.number} pull={p} now={now} />
        ))}
      </Section>
    </View>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <ThemedText type="label" themeColor="textSecondary">
          {title}
        </ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {count || ''}
        </ThemedText>
      </View>
      {children}
    </View>
  );
}

const Empty = ({ text }: { text: string }) => (
  <ThemedText type="small" themeColor="textSecondary">
    {text}
  </ThemedText>
);

function Line({ href, lead, title, meta }: { href: string; lead: string; title: string; meta: string }) {
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      disabled={!href}
      onPress={() => openUrl(href)}
      style={({ pressed }) => [styles.line, { borderColor: theme.border }, pressed && styles.pressed]}>
      <ThemedText type="code" style={{ color: theme.accentText }}>
        {lead}
      </ThemedText>
      <View style={styles.flex}>
        <ThemedText type="small" numberOfLines={1}>
          {title}
        </ThemedText>
        <ThemedText type="code" themeColor="textSecondary" numberOfLines={1}>
          {meta}
        </ThemedText>
      </View>
    </Pressable>
  );
}

function PullLine({ pull, now }: { pull: GithubPull; now: Date }) {
  return (
    <Line
      href={pull.url}
      lead={`#${pull.number}`}
      title={pull.title}
      meta={`${pull.author} · ${pull.state === 'merged' ? 'fusionnée' : 'ouverte'} ${sinceFr(pull.date, now)}`}
    />
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two, borderWidth: 1 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two, minHeight: 28 },
  tap: { ...Tap, maxWidth: '100%' },
  pin: { width: 10, height: 10, borderRadius: 2 },
  flex: { flex: 1, minWidth: 0 },
  block: { gap: Spacing.two },
  section: { gap: Spacing.one, paddingTop: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.two },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  repoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  more: { color: Accent.primary },
  pressed: { opacity: 0.7 },
  danger: { color: Accent.danger },
});
