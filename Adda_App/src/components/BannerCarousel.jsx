import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useApi } from '../hooks/useApi';
import { colors, shadow } from '../theme';

const FALLBACK = require('../../assets/images/banner.jpg');
const ROTATE_MS = 5000;
const VIDEO_MAX_MS = 60000; // safety net: move on even if a video never reports its end
const DEFAULT_RATIO = 2.5; // 5:2, the recommended 1000 × 400 banner
// Banner videos play with sound in the app; the member's mute choice is kept while the app is open.
// Web starts muted: browsers block autoplay with sound.
let soundOff = Platform.OS === 'web';

/**
 * Dashboard banner (skills/app-banners): images and videos from Master Admin → App banners for this account's screen
 * (GET /banners?media=video — members get member banners, vendors vendor banners). Swipeable, dots, no text on top.
 * Images stay 5 s; a video plays with sound (speaker button mutes it) inside the same frame and the next banner comes when it ends (a single video
 * loops). Videos pause when this screen is not showing. No banners (or offline) → the plain building photo.
 * Size comes from Master Admin → Banners → Display: shape or custom width : height, and full width (edge to edge).
 * `bleed` = the screen's side padding, removed when full width is on.
 */
export function BannerCarousel({ testID, bleed = 16 }) {
  const banners = useApi('/banners', { query: { media: 'video' } });
  const items = banners.data?.items || [];
  const display = banners.data?.display;
  const ratio = display?.aspectRatio > 0 ? display.aspectRatio : DEFAULT_RATIO;
  const full = !!display?.fullWidth;
  const [width, setWidth] = useState(0);
  const height = width ? Math.round(width / ratio) : undefined;
  const frame = [styles.wrap, { aspectRatio: ratio }, full && { marginHorizontal: -bleed, borderRadius: 0 }];
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(true);
  const [muted, setMutedState] = useState(soundOff);
  const setMuted = (m) => {
    soundOff = m;
    setMutedState(m);
  };
  const ref = useRef(null);
  const touching = useRef(false);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const advance = useCallback(() => {
    if (touching.current || items.length < 2 || !width) return;
    setIndex((i) => {
      const next = (i + 1) % items.length;
      ref.current?.scrollTo({ x: next * width, animated: true });
      return next;
    });
  }, [items.length, width]);

  // Images: next after 5 s. Videos: next when the video ends (or after the safety net).
  const current = items[index];
  useEffect(() => {
    if (items.length < 2 || !width || !focused) return undefined;
    const t = setTimeout(advance, current?.mediaType === 'video' ? VIDEO_MAX_MS : ROTATE_MS);
    return () => clearTimeout(t);
  }, [advance, current?._id, current?.mediaType, items.length, width, focused, index]);

  // Measure in both states: the frame element is reused when banners arrive, so its size never "changes" again.
  const measure = (e) => setWidth(Math.round(e.nativeEvent.layout.width));
  if (!items.length) {
    return (
      <View style={frame} onLayout={measure} testID={testID} accessibilityRole="image" accessibilityLabel="NIVASA">
        <Image source={FALLBACK} style={styles.img} resizeMode="cover" accessibilityIgnoresInvertColors />
      </View>
    );
  }

  return (
    <View style={frame} onLayout={measure} testID={testID}>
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
          {items.map((b, i) =>
            b.mediaType === 'video' && b.videoUrl ? (
              <BannerVideo key={b._id} uri={b.videoUrl} width={width} height={height} active={focused && i === index} loop={items.length < 2} onEnd={advance} label={b.title} muted={muted} />
            ) : (
              <Image key={b._id} source={{ uri: b.imageUrl }} style={{ width, height }} resizeMode="cover" accessibilityLabel={b.title || 'Banner'} accessibilityIgnoresInvertColors />
            ),
          )}
        </ScrollView>
      ) : null}
      {current?.mediaType === 'video' && width ? (
        <Pressable onPress={() => setMuted(!muted)} hitSlop={8} style={({ pressed }) => [styles.sound, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel={muted ? 'Turn banner sound on' : 'Mute banner'} testID="banner-sound">
          <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={18} color="#fff" />
        </Pressable>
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

/** expo-video players are mutable native objects; set the sound outside render. */
const applyMute = (player, muted) => {
  player.muted = muted;
};

/** One video banner: with sound (unless muted), no controls, fills the frame; plays only while it is the banner on screen. */
function BannerVideo({ uri, width, height, active, loop, onEnd, label, muted }) {
  const player = useVideoPlayer(uri, (p) => {
    p.muted = muted;
  });
  useEffect(() => {
    applyMute(player, muted);
  }, [player, muted]);
  useEffect(() => {
    if (active) player.replay();
    else player.pause();
  }, [player, active]);
  useEventListener(player, 'playToEnd', () => {
    if (loop) player.replay();
    else onEnd();
  });
  return (
    <View style={{ width, height }} accessibilityRole="image" accessibilityLabel={label || 'Banner video'} testID="banner-video">
      <VideoView player={player} style={{ width, height }} contentFit="cover" nativeControls={false} allowsFullscreen={false} allowsPictureInPicture={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 16, overflow: 'hidden', backgroundColor: colors.navy, ...shadow.button },
  img: { width: '100%', height: '100%' },
  sound: { position: 'absolute', right: 8, bottom: 8, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  dots: { position: 'absolute', bottom: 8, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.55)' },
  dotOn: { width: 16, backgroundColor: colors.gold },
});
