import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, T } from './ui';
import { useAuth } from '../context/auth';
import { api } from '../lib/api';
import { money } from '../lib/format';
import { colors } from '../theme';

/**
 * "Use my wallet" at checkout (products + services). The whole wallet is used at once: up to the amount to pay,
 * anything left over ends (the server does the same maths and is the source of truth).
 */
export function walletSplit(balancePaise, payablePaise) {
  const used = Math.max(0, Math.min(balancePaise || 0, payablePaise || 0));
  return { used, lapsed: Math.max(0, (balancePaise || 0) - used) };
}

export function WalletOption({ balancePaise, payablePaise, applied, onToggle }) {
  if (!(balancePaise > 0)) return null;
  const { used, lapsed } = walletSplit(balancePaise, payablePaise);
  return (
    <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked: applied }} accessibilityLabel={`Use my wallet, ${money(balancePaise)}`} style={({ pressed }) => [styles.option, applied && styles.optionOn, pressed && { opacity: 0.92 }]} testID="use-wallet">
      <View style={styles.optionIcon}>
        <Ionicons name="wallet" size={19} color={applied ? colors.green : colors.goldDark} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T weight="bold" size={13} color={colors.navy}>
          {applied ? `Wallet applied · ${money(used)} off` : `Use my wallet · ${money(balancePaise)}`}
        </T>
        <T size={11.5} color={colors.muted} style={{ lineHeight: 16 }}>
          {lapsed > 0 ? `This costs less than your wallet. ${money(used)} is used and the other ${money(lapsed)} ends — your wallet becomes ₹0.` : 'The whole wallet is used on this purchase. Your wallet becomes ₹0.'}
        </T>
      </View>
      <Ionicons name={applied ? 'checkbox' : 'square-outline'} size={22} color={applied ? colors.green : colors.subtle} />
    </Pressable>
  );
}

/** "Congratulations, you got ₹50" — shown once after the society approves a new member; closing it tells the server. */
export function JoiningBonusPopup() {
  const { wallet, refreshProfile } = useAuth();
  const insets = useSafeAreaInsets();
  const bonus = wallet?.bonusToShow;
  const [hidden, setHidden] = useState(false);
  const sent = useRef(false);
  useEffect(() => {
    if (!bonus) sent.current = false;
  }, [bonus]);
  if (!bonus || hidden) return null;
  const close = async (goToWallet) => {
    setHidden(true);
    if (goToWallet) router.push('/wallet');
    if (sent.current) return;
    sent.current = true;
    try {
      await api('/wallet/bonus-seen', { method: 'POST' });
      await refreshProfile();
    } catch {
      // Not marked as seen (offline): it shows again next time the app opens, which is harmless.
    }
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => close(false)} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View style={[styles.card, { marginBottom: insets.bottom }]} accessibilityViewIsModal testID="joining-bonus-popup">
          <View style={styles.burst}>
            <Ionicons name="gift" size={38} color={colors.gold} />
          </View>
          <T weight="extrabold" size={20} color={colors.navy} style={{ textAlign: 'center' }}>
            Congratulations!
          </T>
          <T weight="semibold" size={14} color={colors.textSoft} style={{ textAlign: 'center', lineHeight: 21 }}>
            {`You got ${money(bonus.amountPaise)} joining bonus in your NIVASA wallet.`}
          </T>
          <View style={styles.amount}>
            <T weight="extrabold" size={30} color={colors.goldText}>
              {money(bonus.amountPaise)}
            </T>
          </View>
          <T size={12} color={colors.muted} style={{ textAlign: 'center', lineHeight: 18 }}>
            Use it on any shop product or service in the app. The whole wallet is used on one purchase.
          </T>
          <View style={{ alignSelf: 'stretch', gap: 8, marginTop: 4 }}>
            <Button title="View my wallet" icon="wallet-outline" variant="gold" onPress={() => close(true)} testID="bonus-view-wallet" />
            <Button title="Got it" variant="alt" onPress={() => close(false)} testID="bonus-close" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.goldLight, borderWidth: 1, borderColor: colors.gold, borderRadius: 14, padding: 12, minHeight: 56 },
  optionOn: { backgroundColor: colors.greenBg, borderColor: '#a7f3d0' },
  optionIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  backdrop: { flex: 1, backgroundColor: colors.overlay, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 360, backgroundColor: colors.white, borderRadius: 20, padding: 22, alignItems: 'center', gap: 10 },
  burst: { width: 76, height: 76, borderRadius: 38, backgroundColor: colors.goldLight, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.gold },
  amount: { paddingHorizontal: 22, paddingVertical: 6, borderRadius: 14, backgroundColor: colors.goldLight, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.gold },
});
