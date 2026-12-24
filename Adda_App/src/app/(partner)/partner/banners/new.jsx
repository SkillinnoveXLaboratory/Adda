import { useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Switch, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { File as ExpoFile } from 'expo-file-system';
import { Ionicons } from '@expo/vector-icons';
import { Button, ErrorState, Field, Hint, LoadingList, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen, usePartnerAction } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { notify } from '../../../../lib/dialog';
import { colors } from '../../../../theme';

const AUDIENCES = { member: 'Member home', vendor: 'Vendor dashboard' };
const MAX_MB = 5;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const bestSize = (ratio) => `${1200} × ${Math.round(1200 / ratio)} px`;

/**
 * Multipart body for POST /platform/banners/uploads (same shape as lib/api uploadFile, which only posts to /uploads):
 * the browser File on web, an expo-file-system File on native (expo/fetch can't send { uri, name, type } parts).
 */
function bannerForm(asset) {
  const form = new FormData();
  const type = asset.mimeType || 'image/jpeg';
  const name = asset.fileName || `banner-${Date.now()}.${type.split('/')[1] || 'jpg'}`;
  if (asset.file) form.append('file', asset.file, name);
  else if (Platform.OS === 'web') form.append('file', { uri: asset.uri, name, type });
  else form.append('file', new ExpoFile(asset.uri), name);
  return form;
}

/**
 * Partner → App banners → Add banner (Master Admin → App banners → Add banner; permission banners.manage). Upload one
 * image (JPG, PNG or WebP up to 5 MB), then save it with an optional title (alt text — never drawn on the image).
 */
export default function PartnerNewBanner() {
  const { canManage } = useAuth();
  const params = useLocalSearchParams();
  const audience = params.audience === 'vendor' ? 'vendor' : 'member';
  const q = useApi('/platform/banners', { refetchOnFocus: false });
  const ratio = q.data?.display?.[audience]?.aspectRatio || 2.5;
  const [media, setMedia] = useState(null);
  const [localUri, setLocalUri] = useState(null);
  const [title, setTitle] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState(false);

  const pick = async () => {
    if (uploading) return;
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return notify('Photo access needed', 'Allow photo access in your phone settings to choose a banner image.');
    }
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: false, quality: 0.85, exif: false });
    if (res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    if (a.mimeType && !TYPES.includes(a.mimeType)) return setError('Choose a JPG, PNG or WebP image');
    if (a.fileSize && a.fileSize > MAX_MB * 1024 * 1024) return setError(`The image is larger than ${MAX_MB} MB. Choose a smaller one.`);
    setError(null);
    setUploading(true);
    try {
      const m = await api('/platform/banners/uploads', { method: 'POST', body: bannerForm(a), timeoutMs: 90_000 });
      setMedia(m);
      setLocalUri(a.uri);
    } catch (err) {
      setError(err?.code === 'PERMISSION_DENIED' ? 'You don’t have permission to add banners. Ask the platform owner.' : err?.message || 'Upload failed. Try again.');
    } finally {
      setUploading(false);
    }
  };

  const [save, saving] = usePartnerAction(() => api('/platform/banners', { method: 'POST', body: { audience, imageId: media._id, title: title.trim() || undefined, active } }), { success: 'Banner added', onDone: () => router.back() });
  const submit = () => {
    if (uploading) return setError('Wait for the upload to finish');
    if (!media?._id) return setError('Choose an image first');
    save();
  };

  const manage = canManage('banners');
  const preview = localUri || absoluteUrl(media?.url);
  return (
    <PartnerScreen area="banners" title={`Add banner · ${AUDIENCES[audience]}`} fallback="/partner/banners" footer={manage && q.data ? <Button title="Add banner" icon="save-outline" variant="brand" loading={saving} disabled={uploading || !media} onPress={submit} testID="partner-banners-save" /> : null}>
      {!manage ? <NoAccess message="Adding banners needs the “App banners · manage” permission. Ask the platform owner." /> : null}
      {manage && q.loading && !q.data ? <LoadingList rows={2} card={140} /> : null}
      {manage && q.error && !q.data ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {manage && q.data ? (
        <View style={{ gap: 14 }} testID="partner-banners-form">
          <T size={12.5} color={colors.muted}>{`JPG, PNG or WebP up to 5 MB. Best size ${bestSize(ratio)} for the shape chosen for this screen — other sizes are cropped to fit.`}</T>
          {q.data[audience].length >= q.data.limit ? <Hint tone="amber">{`At most ${q.data.limit} banners per screen. Delete one first.`}</Hint> : null}
          <Pressable
            onPress={pick}
            accessibilityRole="button"
            accessibilityLabel={media ? 'Replace the banner image' : 'Choose a banner image'}
            style={({ pressed }) => [{ width: '100%', aspectRatio: ratio, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: pressed ? colors.navy : colors.inputBorder, backgroundColor: colors.inputBg, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }]}
            testID="partner-banners-pick"
          >
            {preview ? <Image source={{ uri: preview }} style={{ position: 'absolute', width: '100%', height: '100%' }} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
            {uploading ? (
              <View style={{ alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.9)', borderRadius: 12, padding: 10 }}>
                <ActivityIndicator color={colors.navy} />
                <T weight="semibold" size={12} color={colors.textSoft}>
                  Uploading…
                </T>
              </View>
            ) : media ? (
              <View style={{ position: 'absolute', right: 8, bottom: 8, backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 }}>
                <T weight="bold" size={11.5} color={colors.textSoft}>
                  Replace image
                </T>
              </View>
            ) : (
              <View style={{ alignItems: 'center', gap: 6 }}>
                <Ionicons name="image-outline" size={30} color={colors.subtle} />
                <T weight="semibold" size={12.5} color={colors.muted}>
                  Choose an image
                </T>
              </View>
            )}
          </Pressable>
          {error ? (
            <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
              {error}
            </T>
          ) : null}
          <Field label="Title (optional)" hint="For screen readers and your own reference. It is not shown on the image." value={title} onChangeText={setTitle} maxLength={120} placeholder="e.g. Diwali offers" testID="partner-banners-title" />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T weight="bold" size={13} color={colors.text}>
                Show in the app now
              </T>
              <T size={11.5} color={colors.muted}>
                Turn off to save it without showing it yet.
              </T>
            </View>
            <Switch value={active} onValueChange={setActive} accessibilityLabel="Show in the app now" trackColor={{ true: '#e7cf7d', false: '#cbd5e1' }} thumbColor={active ? colors.navy : '#f8fafc'} />
          </View>
        </View>
      ) : null}
    </PartnerScreen>
  );
}
