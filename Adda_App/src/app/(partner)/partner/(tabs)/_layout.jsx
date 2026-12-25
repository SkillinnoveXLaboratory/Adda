import { Tabs } from 'expo-router';
import { TabBar } from '../../../../components/TabBar';
import { useAuth } from '../../../../context/auth';
import { colors } from '../../../../theme';

/**
 * Partner bottom navigation (skills/platform-subadmins → Partner app): Home · Visits · Dashboard (only with
 * dashboard.view) · Earnings · Account. Area screens (/partner/vendors, …) open on top of the tabs, like the vendor area.
 */
export default function PartnerTabs() {
  const { canView } = useAuth();
  const tabs = {
    index: ['home', 'home-outline', 'Home', true, '/partner'],
    visits: ['walk', 'walk-outline', 'Visits', false, '/partner/visits'],
    ...(canView('dashboard') ? { dashboard: ['speedometer', 'speedometer-outline', 'Dashboard', false, '/partner/dashboard'] } : {}),
    'my-earnings': ['cash', 'cash-outline', 'Earnings', false, '/partner/my-earnings'],
    account: ['person', 'person-outline', 'Account', false, '/partner/account'],
  };
  return (
    <Tabs tabBar={(props) => <TabBar {...props} tabs={tabs} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg } }}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="visits" />
      <Tabs.Screen name="dashboard" />
      <Tabs.Screen name="my-earnings" />
      <Tabs.Screen name="account" />
    </Tabs>
  );
}
