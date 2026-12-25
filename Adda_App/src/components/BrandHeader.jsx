import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BRAND } from './Logo';
import { BellButton, T } from './ui';
import { absoluteUrl } from '../lib/api';
import { colors, shadow } from '../theme';

const GOLD_MARK = require('../../assets/images/logo-gold.png');

/** "Green Park Residency" → "GP"; one word → its first two letters. */
export const societyInitials = (name = '') => {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  return (words.length === 1 ? words[0].slice(0, 2) : `${words[0][0]}${words[1][0]}`).toUpperCase();
};

/** The society's logo (from Society settings in SocialPanel); no logo or a broken image → its initials on gold. */
export function SocietyMark({ name, logoUrl, size = 34 }) {
  const uri = absoluteUrl(logoUrl);
  const [brokenUri, setBrokenUri] = useState(null);
  const radius = size * 0.28;
  if (uri && brokenUri !== uri) {
    return <Image source={{ uri }} onError={() => setBrokenUri(uri)} style={{ width: size, height: size, borderRadius: radius, backgroundColor: colors.white }} resizeMode="cover" accessibilityIgnoresInvertColors testID="society-logo" />;
  }
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' }} testID="society-initials">
      <T weight="extrabold" size={size * 0.4} color={colors.navy} maxFontSizeMultiplier={1}>
        {societyInitials(name)}
      </T>
    </View>
  );
}

/**
 * Navy top bar with rounded bottom (template home) and the notification bell. Members pass their `society`
 * ({ name, logoUrl }) → the society's logo and name (skills/society-branding); everyone else → NIVASA mark + wordmark.
 */
export function BrandHeader({ unread = 0, onBell = () => router.push('/notifications'), society }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top }]}>
      <StatusBar style="light" />
      <View style={styles.row}>
        {society?.name ? (
          <View style={styles.brand} accessibilityRole="header" accessibilityLabel={society.name} testID="society-header">
            <SocietyMark name={society.name} logoUrl={society.logoUrl} />
            <T weight="extrabold" size={17} color={colors.white} numberOfLines={2} maxFontSizeMultiplier={1.2} style={{ flex: 1, lineHeight: 21 }}>
              {society.name}
            </T>
          </View>
        ) : (
          <View style={styles.brand} accessibilityRole="header" accessibilityLabel={BRAND}>
            <Image source={GOLD_MARK} style={{ width: 32, height: 32 }} resizeMode="contain" />
            <T weight="extrabold" size={20} color={colors.gold} style={{ letterSpacing: 3.5 }}>
              {BRAND}
            </T>
          </View>
        )}
        <View style={styles.bell}>
          <BellButton unread={unread} onPress={onBell} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: colors.navy, paddingHorizontal: 20, paddingBottom: 18, borderBottomLeftRadius: 24, borderBottomRightRadius: 24, ...shadow.button },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  brand: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  bell: { borderRadius: 22, backgroundColor: 'rgba(30,41,59,0.6)' },
});
