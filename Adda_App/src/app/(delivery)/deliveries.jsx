import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AsyncView, Badge, Card, Hero, IconButton, LoadingList, PillToggle, Screen, T } from '../../components/ui';
import { useAuth } from '../../context/auth';
import { useApi } from '../../hooks/useApi';
import { confirm } from '../../lib/dialog';
import { DELIVERY_STATUS, DELIVERY_TONE as TONE } from '../../lib/delivery';
import { formatDateTime, money } from '../../lib/format';
import { colors, shadow } from '../../theme';


/** Delivery partner home: wallet summary and the orders the shop assigned (active / done). */
export default function Deliveries() {
  const { user, delivery, signOut } = useAuth();
  const [tab, setTab] = useState('active');
  const me = useApi('/delivery/me');
  const list = useApi('/delivery/orders', { query: { tab, limit: 50 } });
  const w = me.data?.wallet;
  const logout = async () => {
    if (await confirm({ title: 'Log out?', message: 'You will need your email, password and a code to sign in again.', confirmText: 'Log out', destructive: true })) signOut();
  };
  return (
    <Screen
      padded={false}
      statusBar="light"
      refreshing={list.refreshing}
      onRefresh={() => (list.refresh(), me.refresh())}
      header={<Hero title={`Hi, ${(user?.name || 'Partner').split(' ')[0]}`} subtitle={`Delivering for ${me.data?.shop?.name || delivery?.vendor?.shopName || 'your shop'}`} right={<IconButton icon="log-out-outline" label="Log out" color={colors.white} onPress={logout} />} />}
    >
      <View style={styles.body}>
        <Pressable onPress={() => router.push('/delivery-wallet')} accessibilityRole="button" accessibilityLabel={`Wallet: ${money(w?.availablePaise || 0)} available`} style={({ pressed }) => [styles.wallet, pressed && { opacity: 0.9 }]} testID="delivery-wallet-card">
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size={11.5} weight="bold" color={colors.gold} style={{ letterSpacing: 0.6 }}>
              MY WALLET
            </T>
            <T size={24} weight="extrabold" color={colors.white}>
              {money(w?.availablePaise || 0)}
            </T>
            <T size={11.5} color="#cbd5e1">
              {w ? `${w.deliveries} deliver${w.deliveries === 1 ? 'y' : 'ies'} · ${money(me.data?.feePaise || 0)} per delivery` : 'Loading…'}
            </T>
          </View>
          <View style={styles.walletBtn}>
            <T weight="bold" size={12} color={colors.navy}>
              Withdraw
            </T>
            <Ionicons name="chevron-forward" size={14} color={colors.navy} />
          </View>
        </Pressable>

        <PillToggle
          options={[
            { value: 'active', label: `To deliver${list.data?.active != null && tab === 'active' ? ` (${list.data.active})` : ''}` },
            { value: 'done', label: 'Done' },
          ]}
          value={tab}
          onChange={setTab}
        />

        <AsyncView
          state={list}
          skeleton={<LoadingList rows={3} card={96} />}
          empty={{ when: (d) => !d.items?.length, icon: 'bicycle-outline', title: tab === 'active' ? 'No deliveries right now' : 'Nothing delivered yet', message: tab === 'active' ? 'When the shop assigns you an order it shows up here, and you get a notification.' : 'Orders you deliver are listed here.' }}
        >
          {(d) => (
            <View style={{ gap: 10 }}>
              {d.items.map((o) => (
                <Card key={o._id} onPress={() => router.push(`/delivery/${o._id}`)} accessibilityLabel={`${o.orderNumber}, ${DELIVERY_STATUS[o.status] || o.statusText}`} style={{ gap: 8 }}>
                  <View style={styles.row}>
                    <T weight="extrabold" size={13.5} color={colors.navy} style={{ flex: 1 }} numberOfLines={1}>
                      {o.orderNumber} · {o.title}
                    </T>
                    <Badge label={DELIVERY_STATUS[o.status] || o.statusText} tone={TONE[o.status] || 'neutral'} />
                  </View>
                  <View style={styles.row}>
                    <Ionicons name="location-outline" size={16} color={colors.goldDark} />
                    <T size={12.5} color={colors.textSoft} style={{ flex: 1 }} numberOfLines={2}>
                      {o.customer?.name ? `${o.customer.name} · ` : ''}
                      {o.address || 'Address not given'}
                    </T>
                  </View>
                  <View style={styles.row}>
                    <T size={11.5} color={colors.muted} style={{ flex: 1 }}>
                      {tab === 'done' && o.deliveredAt ? `Delivered ${formatDateTime(o.deliveredAt)}` : `Assigned ${formatDateTime(o.assignedAt || o.createdAt)}`}
                    </T>
                    {o.collectPaise ? (
                      <T size={12} weight="bold" color={colors.amber}>
                        Collect {money(o.collectPaise)}
                      </T>
                    ) : (
                      <T size={12} weight="bold" color={colors.green}>
                        +{money(o.feePaise)}
                      </T>
                    )}
                  </View>
                </Card>
              ))}
            </View>
          )}
        </AsyncView>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wallet: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.navy, borderRadius: 16, padding: 16, ...shadow.button },
  walletBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: colors.gold, borderRadius: 999, paddingHorizontal: 14, minHeight: 40 },
});
