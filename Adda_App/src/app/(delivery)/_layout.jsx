import { Stack } from 'expo-router';
import { colors } from '../../theme';

/** Delivery partner accounts (skills/delivery-partners): assigned orders, one order, wallet. Nothing else is reachable. */
export default function DeliveryLayout() {
  return <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right', contentStyle: { backgroundColor: colors.bg } }} />;
}
