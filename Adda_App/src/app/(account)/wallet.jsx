import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { AsyncView, Button, DetailHeader, EmptyState, Hint, ListRow, LoadingList, Screen, SectionTitle, T } from '../../components/ui';
import { useAuth } from '../../context/auth';
import { useApi } from '../../hooks/useApi';
import { formatDate, money } from '../../lib/format';
import { colors } from '../../theme';

const ICON = { joining_bonus: ['gift-outline', 'green'], refund: ['arrow-undo-outline', 'green'], used: ['bag-check-outline', 'amber'], lapsed: ['time-outline', 'navy'] };

/** Member wallet: balance (₹50 joining bonus), how it works, and every credit / use / refund. */
export default function Wallet() {
  const { isVendor, refreshProfile } = useAuth();
  const w = useApi(isVendor ? null : '/wallet');
  // Keep the profile balance (used at checkout) in step with what this screen shows.
  const balance = w.data?.balancePaise;
  useEffect(() => {
    if (balance !== undefined) refreshProfile().catch(() => {});
  }, [balance, refreshProfile]);

  return (
    <Screen header={<DetailHeader title="My wallet" fallback="/profile" />} refreshing={w.refreshing} onRefresh={w.refresh}>
      {isVendor ? (
        <EmptyState icon="wallet-outline" title="Wallet is for members" message="Vendor accounts don’t have a member wallet. Your money from orders and bookings is in Earnings." />
      ) : (
        <AsyncView state={w} skeleton={<LoadingList rows={3} card={90} />}>
          {(d) => (
            <>
              <LinearGradient colors={[colors.balanceFrom, colors.balanceTo]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.balance}>
                <View style={styles.balanceIcon}>
                  <Ionicons name="wallet" size={22} color={colors.gold} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T size={12} color="#cbd5e1">
                    Wallet balance
                  </T>
                  <T weight="extrabold" size={28} color={colors.white} testID="wallet-balance">
                    {money(d.balancePaise)}
                  </T>
                  {d.joiningBonus ? (
                    <T size={11.5} color="#94a3b8" numberOfLines={2}>
                      {`${money(d.joiningBonus.amountPaise)} joining bonus · ${formatDate(d.joiningBonus.creditedAt)}${d.joiningBonus.society?.name ? ` · ${d.joiningBonus.society.name}` : ''}`}
                    </T>
                  ) : null}
                </View>
              </LinearGradient>

              {d.balancePaise > 0 ? <Button title="Shop with my wallet" icon="bag-handle-outline" variant="gold" onPress={() => router.push('/market?tab=products')} /> : null}

              <Hint>{'Use your wallet on any shop product or service in the app — not on society dues or facility bookings. Tick “Use my wallet” at checkout. The whole wallet is used on one purchase: if it costs less, the rest ends and your wallet becomes ₹0. If the order or booking is cancelled, the full amount comes back.'}</Hint>

              <SectionTitle title="History" />
              {d.items.length ? (
                <View style={styles.list}>
                  {d.items.map((e) => {
                    const [icon, tone] = ICON[e.reason] || ['wallet-outline', 'navy'];
                    const credit = e.direction === 'credit';
                    const href = e.ref?.kind === 'order' ? `/my-orders/${e.ref._id}` : e.ref?.kind === 'booking' ? '/service-bookings' : null;
                    return (
                      <ListRow
                        key={e._id}
                        icon={icon}
                        tone={tone}
                        title={e.title}
                        subtitle={[formatDate(e.createdAt), e.note && e.note.startsWith(e.title) ? e.note.slice(e.title.length).replace(/^ · /, '') : e.note].filter(Boolean).join(' · ')}
                        onPress={href ? () => router.push(href) : undefined}
                        right={
                          <T weight="bold" size={13} color={credit ? colors.green : e.reason === 'lapsed' ? colors.muted : colors.navy}>
                            {`${credit ? '+' : '−'} ${money(e.amountPaise)}`}
                          </T>
                        }
                      />
                    );
                  })}
                </View>
              ) : (
                <EmptyState icon="wallet-outline" title="Nothing here yet" message="When your society approves you as a new member, NIVASA adds a joining bonus here (if your society has it on)." />
              )}
            </>
          )}
        </AsyncView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  balance: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, padding: 18 },
  balanceIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: 'rgba(212,175,55,0.16)', alignItems: 'center', justifyContent: 'center' },
  list: { backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
});
