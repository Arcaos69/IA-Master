import { PlaceholderScreen } from '@/components/placeholder-screen';

/** Affiché tant que les variables Supabase ne sont pas renseignées dans apps/app/.env.local. */
export function SetupRequiredScreen() {
  return (
    <PlaceholderScreen
      title="Configuration requise"
      description="Copie .env.example en apps/app/.env.local et renseigne EXPO_PUBLIC_SUPABASE_URL et EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, puis relance l’app."
    />
  );
}
