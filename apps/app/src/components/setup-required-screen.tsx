import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';

/** Affiché tant que les variables Supabase ne sont pas renseignées dans apps/app/.env.local. */
export function SetupRequiredScreen() {
  return (
    <Screen title="Configuration requise">
      <ThemedText themeColor="textSecondary">
        Copie .env.example en apps/app/.env.local et renseigne EXPO_PUBLIC_SUPABASE_URL et
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, puis relance l’app.
      </ThemedText>
    </Screen>
  );
}
