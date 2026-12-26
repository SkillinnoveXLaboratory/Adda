import { Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { absoluteUrl } from '../lib/api';
import { colors } from '../theme';
import { PCard } from './PartnerKit';
import { T } from './ui';

/** Society photos from "Add society" (1–4): a card with thumbnails; tap opens the full photo. */
export function SocietyPhotosCard({ photos, testID }) {
  return (
    <PCard testID={testID}>
      <T weight="bold" size={14} color={colors.navy}>
        Society photos
      </T>
      {photos?.length ? (
        <View style={s.grid}>
          {photos.map((p, i) => (
            <Pressable key={p._id} onPress={() => Linking.openURL(absoluteUrl(p.url)).catch(() => {})} style={({ pressed }) => [s.item, pressed && { opacity: 0.8 }]} accessibilityRole="imagebutton" accessibilityLabel={`Open society photo ${i + 1}`}>
              <Image source={{ uri: absoluteUrl(p.url) }} style={s.img} resizeMode="cover" />
            </Pressable>
          ))}
        </View>
      ) : (
        <T size={12.5} color={colors.muted}>
          No photos uploaded.
        </T>
      )}
    </PCard>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { width: '48%', aspectRatio: 4 / 3, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.bg },
  img: { width: '100%', height: '100%' },
});
