import { Image, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { BRAND, TAGLINE } from './Logo';
import { colors } from '../theme';

const BG = require('../../assets/images/splash-bg.jpg'); // 768 × 1376
const BG_RATIO = 768 / 1376;
// The NIVASA launch badge (PlayStore/icon/app_launch_logo.jpeg cropped round, transparent corners). It already
// carries the wordmark and tagline, so nothing is drawn under it.
const BADGE = require('../../assets/images/launch-logo.png');
/** Exact colour of the photo's top edge, so the area above the photo blends into the sky. */
export const SKY = colors.sky;

/**
 * The splash photo, shown whole: full width, anchored to the bottom, sky colour above it (tall phones) — never
 * cropped at the sides. Used by both the branded splash and the Get Started screen so the hand-over is seamless.
 */
export function SplashBackdrop({ sweep = true }) {
  const { width, height } = useWindowDimensions();
  const photoHeight = width / BG_RATIO;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: SKY, overflow: 'hidden' }]} pointerEvents="none">
      <Image source={BG} resizeMode="cover" style={{ position: 'absolute', left: 0, bottom: 0, width, height: photoHeight }} accessibilityIgnoresInvertColors />
      {sweep ? (
        <Svg width={width} height={height * 0.3} style={{ position: 'absolute', left: 0, top: height * 0.5 }} viewBox="0 0 400 160" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="sweep" x1="0" y1="1" x2="1" y2="0">
              <Stop offset="0" stopColor="#ca9e3b" stopOpacity="0" />
              <Stop offset="0.35" stopColor="#ca9e3b" stopOpacity="1" />
              <Stop offset="1" stopColor="#ca9e3b" stopOpacity="0.85" />
            </LinearGradient>
          </Defs>
          <Path d="M-10 150 C 120 70, 260 40, 410 8" stroke="url(#sweep)" strokeWidth={3.2} fill="none" strokeLinecap="round" />
          <Path d="M-10 158 C 125 82, 262 52, 410 20" stroke="url(#sweep)" strokeWidth={1.2} fill="none" strokeLinecap="round" opacity={0.6} />
        </Svg>
      ) : null}
    </View>
  );
}

/** The NIVASA launch badge, at the same place on the splash and on Get Started (same image as the native launch screen). */
export function SplashBrand() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const size = Math.min(236, width * 0.6, height * 0.3);
  return (
    <View style={[styles.brand, { paddingTop: insets.top + height * 0.07 }]} accessibilityRole="header" accessibilityLabel={`${BRAND}. ${TAGLINE}`}>
      <Image source={BADGE} style={[styles.badge, { width: size, height: size, borderRadius: size / 2 }]} resizeMode="contain" accessibilityIgnoresInvertColors />
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { alignItems: 'center' },
  badge: { shadowColor: '#07162c', shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
});
