import { Stack } from 'expo-router';
import { colors } from '../../theme';

/** Partners (Master Admin sub-admins, skills/partner-app): only the /partner/* screens. Each screen checks its own permission. */
export default function PartnerLayout() {
  return <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right', contentStyle: { backgroundColor: colors.bg } }} />;
}
