import type { Project } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { LazyCreditReportPanel } from '@/components/credit-report-lazy';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Spacing } from '@/constants/theme';
import { listProjects } from '@/lib/data';

/**
 * Bouton « Bilan des crédits » qui ouvre le bilan sur place, avec un filtre par projet (état local).
 * Rien n'est lu tant qu'on n'appuie pas : les projets ne sont chargés qu'à la première ouverture.
 */
export function CreditReportToggle() {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  const toggle = () => {
    if (!open && !asked) {
      setAsked(true);
      // Les noms ne servent qu'au filtre : en cas d'échec, le bilan reste valable pour tous les projets.
      listProjects().then(setProjects, () => {});
    }
    setOpen((value) => !value);
  };

  return (
    <View style={styles.block}>
      <ThemedText type="small" themeColor="textSecondary">
        Où partent tes crédits et comment en économiser.
      </ThemedText>
      <Button variant="outline" label={open ? 'Fermer le bilan des crédits' : 'Bilan des crédits'} onPress={toggle} />
      {open && projects.length > 1 && (
        <View style={styles.chips} role="radiogroup" aria-label="Filtrer par projet">
          <Chip label="Tous les projets" selected={projectId === null} onPress={() => setProjectId(null)} />
          {projects.map((p) => (
            <Chip key={p.id} label={p.name} selected={projectId === p.id} onPress={() => setProjectId(p.id)} />
          ))}
        </View>
      )}
      {open ? <LazyCreditReportPanel projectId={projectId} projects={projects} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
