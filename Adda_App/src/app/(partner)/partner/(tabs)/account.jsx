import { View } from 'react-native';
import { router } from 'expo-router';
import { Avatar, Badge, Button, ListRow, T } from '../../../../components/ui';
import { PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { confirm } from '../../../../lib/dialog';
import { PARTNER_SECTIONS } from '../../../../lib/partner';
import { colors } from '../../../../theme';

const AREA_LABELS = Object.fromEntries(PARTNER_SECTIONS.flatMap((s) => s.items).filter((i) => i.area).map((i) => [i.area, i.label]));

/** Partner "Account" tab: who is signed in, what the platform owner gave them, My security, Log out. */
export default function PartnerAccount() {
  const { user, partnerPermissions, canManage, refreshProfile, signOut } = useAuth();
  const areas = [...new Set(partnerPermissions.map((p) => p.split('.')[0]))].filter((a) => AREA_LABELS[a]);
  const logout = async () => {
    if (await confirm({ title: 'Log out?', message: 'You will need your email, password and a code to sign in again.', confirmText: 'Log out', destructive: true })) signOut();
  };
  return (
    <PartnerScreen tab title="Account" onRefresh={() => refreshProfile().catch(() => {})}>
      <View style={{ gap: 12 }} testID="partner-account">
        <PCard>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar name={user?.name || user?.email} size={48} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T weight="bold" size={16} color={colors.navy} numberOfLines={1}>
                {user?.name || 'Partner'}
              </T>
              <T size={12.5} color={colors.muted} numberOfLines={1}>
                {user?.email}
              </T>
            </View>
            <Badge tone="warning" label="Partner" />
          </View>
        </PCard>
        <PCard>
          <T weight="bold" size={14} color={colors.navy}>
            Your access
          </T>
          <T size={12} color={colors.muted}>
            Set by the platform owner. Pull down to refresh after they change it.
          </T>
          {areas.length ? (
            areas.map((a) => <ListRow key={a} icon={canManage(a) ? 'create-outline' : 'eye-outline'} title={AREA_LABELS[a]} subtitle={canManage(a) ? 'View and manage' : 'View only'} chevron={false} />)
          ) : (
            <T size={12.5} color={colors.muted}>
              No areas yet.
            </T>
          )}
        </PCard>
        <PCard>
          <ListRow icon="lock-closed-outline" title="My security" subtitle="Change your password" onPress={() => router.push('/partner/security')} />
        </PCard>
        <Button title="Log out" icon="log-out-outline" variant="danger" onPress={logout} testID="partner-logout" />
      </View>
    </PartnerScreen>
  );
}
