import { useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { useApi } from '../hooks/useApi';
import { colors, shadow } from '../theme';

const FALLBACK = require('../../assets/images/banner.jpg');
const ROTATE_MS = 5000;
const DEFAULT_RATIO = 2.5; // 5:2, the recommended 1000 × 400 banner

/**
 * Dashboard banner (skills/app-banners): images from Master Admin → App banners for this account's screen
 * (GET /banners — members get member banners, vendors vendor banners). Swipeable, auto-advances every 5 s, dots.
 * No text or button on top. With no banners (or offline) it shows the plain building photo.
 * Size comes from Master Admin → Banners → Display: shape (width : height) and full width (edge to edge, no corners).
 * `bleed` = the screen's side padding, removed when full width is on.
 */
export function BannerCarousel({ testID, bleed = 16 }) {
  const banners = useApi('/banners');
  const items = banners.data?.items || [];
  const display = banners.data?.display;
  const ratio = display?.aspectRatio > 0 ? display.aspectRatio : DEFAULT_RATIO;
  const full = !!display?.fullWidth;
  const [width, setWidth] = useState(0);
  const height = width ? Math.round(width / ratio) : undefined;
  const frame = [styles.wrap, { aspectRatio: ratio }, full && { marginHorizontal: -bleed, borderRadius: 0 }];
  const [index, setIndex] = useState(0);
  const ref = useRef(null);
  const touching = useRef(false);

  useEffect(() => {
    if (items.length < 2 || !width) return undefined;
    const t = setInterval(() => {
      if (touching.current) return;
      setIndex((i) => {
        const next = (i + 1) % items.length;
        ref.current?.scrollTo({ x: next * width, animated: true });
        return next;
      });
    }, ROTATE_MS);
    return () => clearInterval(t);
  }, [items.length, width]);

  if (!items.length) {
    return (
      <View style={frame} testID={testID} accessibilityRole="image" accessibilityLabel="NIVASA">
        <Image source={FALLBACK} style={styles.img} resizeMode="cover" accessibilityIgnoresInvertColors />
      </View>
    );
  }

  return (
    <View style={frame} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} testID={testID}>
      {width && height ? (
        <ScrollView
          ref={ref}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onScrollBeginDrag={() => (touching.current = true)}
          onMomentumScrollEnd={(e) => {
            touching.current = false;
            setIndex(Math.round(e.nativeEvent.contentOffset.x / width));
          }}
          accessibilityRole="adjustable"
          accessibilityLabel={`Banner ${index + 1} of ${items.length}`}
        >
          {items.map((b) => (
            <Image key={b._id} source={{ uri: b.imageUrl }} style={{ width, height }} resizeMode="cover" accessibilityLabel={b.title || 'Banner'} accessibilityIgnoresInvertColors />
          ))}
        </ScrollView>
      ) : null}
      {items.length > 1 ? (
        <View style={styles.dots} pointerEvents="none">
          {items.map((b, i) => (
            <View key={b._id} style={[styles.dot, i === index && styles.dotOn]} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 16, overflow: 'hidden', backgroundColor: colors.navy, ...shadow.button },
  img: { width: '100%', height: '100%' },
  dots: { position: 'absolute', bottom: 8, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.55)' },
  dotOn: { width: 16, backgroundColor: colors.gold },
});
