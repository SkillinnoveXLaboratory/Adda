import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { EmptyState, Hero, IconButton, Screen, SectionTitle, T } from '../../../components/ui';
import { GridTile, TileGrid } from '../../../components/Tiles';
import { useAuth } from '../../../context/auth';
import { useApi } from '../../../hooks/useApi';
import { confirm } from '../../../lib/dialog';
import { visiblePartnerSections } from '../../../lib/partner';
import { colors } from '../../../theme';

const TONES = ['blue', 'green', 'amber', 'purple', 'rose', 'slate'];

/**
 * Partner home (skills/partner-app): the Master Admin areas this partner may open, as tiles, with the same
 * "waiting" badges as the Master Admin menu (GET /platform/overview, counts already filtered to their permissions).
 */
export default function PartnerHome() {
  const { user, canView, partnerPermissions, refreshProfile, signOut } = useAuth();
  const overview = useApi('/platform/overview');
  const counts = overview.data?.counts || {};
  const sections = visiblePartnerSections(canView);
  const areaCount = new Set(partnerPermissions.map((p) => p.split('.')[0])).size;

  const logout = async () => {
    if (await confirm({ title: 'Log out?', message: 'You will need your email, password and a code to sign in again.', confirmText: 'Log out', destructive: true })) signOut();
  };
  const refresh = () => {
    overview.refresh();
    refreshProfile().catch(() => {});
  };

  return (
    <Screen
      padded={false}
      statusBar="light"
      refreshing={overview.refreshing}
      onRefresh={refresh}
      header={<Hero title={`Hi, ${(user?.name || 'Partner').split(' ')[0]}`} subtitle="NIVASA partner" right={<IconButton icon="log-out-outline" label="Log out" color={colors.white} onPress={logout} />} />}
    >
      <View style={styles.body} testID="partner-home">
        <View style={styles.access}>
          <Ionicons name="shield-checkmark-outline" size={18} color={colors.navy} />
          <T size={12.5} color={colors.navy} style={{ flex: 1 }}>
            {areaCount ? `You can open ${areaCount} area${areaCount === 1 ? '' : 's'}. Pull down to refresh if the platform owner changed your access.` : 'The platform owner hasn’t given you any areas yet. Pull down to refresh after they do.'}
          </T>
        </View>
        {sections.map((s) => (
          <View key={s.title} style={{ gap: 4 }}>
            <SectionTitle title={s.title} />
            <TileGrid columns={3}>
              {s.items.map((it, i) => {
                const n = it.badge ? counts[it.badge] : 0;
                return <GridTile key={it.key} icon={it.icon} label={it.label} tone={TONES[i % TONES.length]} badge={n > 0 ? (n > 99 ? '99+' : String(n)) : null} onPress={() => router.push(it.href)} testID={`partner-tile-${it.key}`} />;
              })}
            </TileGrid>
          </View>
        ))}
        {!sections.length ? <EmptyState icon="lock-closed-outline" title="No areas yet" message="Ask the platform owner to give you access in Master Admin → Partners." /> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14 },
  access: { flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: colors.white, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 12 },
});
