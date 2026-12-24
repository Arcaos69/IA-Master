import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';

import { Disclosure, Hint, SaveStatus, SettingsBlock } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/errors';

const MCP_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''}/functions/v1/mcp`;

export function McpConnectorCard() {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy() {
    setError(null);
    setCopied(false);
    try {
      await Clipboard.setStringAsync(MCP_URL);
      setCopied(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <SettingsBlock
      title="Connecteur pour Claude.ai et Claude Code"
      intro="Avec cette adresse, Claude peut lire tes projets et y déposer ses résultats, avec le quota de ton abonnement.">
      <ThemedText type="code" selectable>
        {MCP_URL}
      </ThemedText>
      <Button variant="secondary" label="Copier l’adresse" onPress={copy} />
      <SaveStatus done={copied ? 'Adresse copiée ✓' : null} error={error} />
      <Disclosure label="Comment l’ajouter" about="le connecteur">
        <Hint>
          Ajoute cette adresse comme connecteur personnalisé dans Claude.ai (Paramètres, Connecteurs) sur chacun de tes
          comptes, ou dans Claude Code.
        </Hint>
      </Disclosure>
    </SettingsBlock>
  );
}
