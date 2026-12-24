import { useState } from 'react';
import { Image, Pressable, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, Chips, EmptyState, ErrorState, LoadingList, T } from '../../../../components/ui';
import { ActionRow, confirmThen, PartnerScreen, PCard, usePartnerAction, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { colors } from '../../../../theme';

const AUDIENCES = [
  { value: 'member', label: 'Member home' },
  { value: 'vendor', label: 'Vendor dashboard' },
];
/** Recommended upload size for a shape: 1200 px wide. */
const bestSize = (ratio) => `${1200} × ${Math.round(1200 / ratio)} px`;
const SMALL = { minHeight: 44 };

/**
 * Partner → App banners (Master Admin → App banners, permission banners.view; changes need banners.manage). The images on
 * the member home and vendor dashboard (skills/app-banners), their order, and the banner size in the app per screen.
 */
export default function PartnerBanners() {
  const { canManage } = useAuth();
  const manage = canManage('banners');
  const [audience, setAudience] = useState('member');
  const q = useApi('/platform/banners');
  const d = q.data;
  const items = d ? d[audience] || [] : [];
  const ratio = d?.display?.[audience]?.aspectRatio || 2.5;
  const atLimit = d ? items.length >= d.limit : false;
  const [update, updating] = usePartnerAction((id, body) => api(`/platform/banners/${id}`, { method: 'PATCH', body }), { onDone: q.reload });
  // Reorder = swap the two banners' positions (same as Master Admin).
  const [swap, swapping] = usePartnerAction((a, b) => Promise.all([api(`/platform/banners/${a._id}`, { method: 'PATCH', body: { sort: b.sort } }), api(`/platform/banners/${b._id}`, { method: 'PATCH', body: { sort: a.sort } })]), { onDone: q.reload });
  const [remove, removing] = usePartnerAction((id) => api(`/platform/banners/${id}`, { method: 'DELETE' }), { success: 'Banner deleted', onDone: q.reload });
  const add = () => router.push({ pathname: '/partner/banners/new', params: { audience } });

  return (
    <PartnerScreen area="banners" title="App banners" refreshing={q.refreshing} onRefresh={q.refresh}>
      <T size={12.5} color={colors.muted}>
        Images shown at the top of the member home screen and the vendor dashboard in the NIVASA app. Active banners rotate every 5 seconds in this order; members and vendors can swipe them.
      </T>
      <Chips options={AUDIENCES.map((a) => ({ value: a.value, label: d ? `${a.label} (${d[a.value].filter((b) => b.active).length})` : a.label }))} value={audience} onChange={setAudience} />
      {q.loading && !d ? <LoadingList rows={3} card={140} /> : null}
      {q.error && !d ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {d ? (
        <View style={{ gap: 12 }} testID="partner-banners">
          {manage ? (
            <View style={{ gap: 4 }}>
              <Button title="Add banner" icon="add" disabled={atLimit} onPress={add} testID="partner-banners-add" />
              {atLimit ? (
                <T size={11.5} color={colors.muted} style={{ textAlign: 'center' }}>
                  {`At most ${d.limit} banners per screen`}
                </T>
              ) : null}
            </View>
          ) : null}
          {d.display ? <DisplayCard key={`${audience}:${d.display[audience].shape}:${d.display[audience].fullWidth}`} audience={audience} display={d.display[audience]} shapes={d.shapes} sample={items.find((b) => b.active)?.imageUrl || items[0]?.imageUrl} manage={manage} onSaved={q.reload} /> : null}
          {!items.length ? (
            <PCard>
              <EmptyState icon="images-outline" title="No banners yet" message={`The app shows the plain building photo on the ${audience === 'member' ? 'member home' : 'vendor dashboard'} until you add one.`} />
            </PCard>
          ) : (
            items.map((b, i) => (
              <PCard key={b._id} style={{ padding: 0, overflow: 'hidden', opacity: b.active ? 1 : 0.75 }} testID={`partner-banners-item-${i}`}>
                <View style={{ width: '100%', aspectRatio: ratio, backgroundColor: colors.divider }}>
                  {b.imageUrl ? <Image source={{ uri: absoluteUrl(b.imageUrl) }} style={{ width: '100%', height: '100%' }} resizeMode="cover" accessibilityLabel={b.title || 'Banner'} accessibilityIgnoresInvertColors /> : null}
                  <View style={{ position: 'absolute', left: 8, top: 8, backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                    <T weight="bold" size={11} color={colors.textSoft}>{`#${i + 1}`}</T>
                  </View>
                </View>
                <View style={{ padding: 14, gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T weight="semibold" size={14} color={b.title ? colors.text : colors.subtle} numberOfLines={2}>
                        {b.title || 'No title'}
                      </T>
                      <T size={11.5} color={colors.subtle}>{`Added ${formatDate(b.createdAt)}`}</T>
                    </View>
                    <Badge label={b.active ? 'Showing' : 'Hidden'} tone={b.active ? 'success' : 'neutral'} />
                  </View>
                  {manage ? (
                    <ActionRow>
                      <Button key="up" small variant="alt" icon="arrow-up" title="Earlier" disabled={i === 0} loading={swapping} onPress={() => swap(b, items[i - 1])} accessibilityLabel="Move earlier" style={SMALL} />
                      <Button key="down" small variant="alt" icon="arrow-down" title="Later" disabled={i === items.length - 1} loading={swapping} onPress={() => swap(b, items[i + 1])} accessibilityLabel="Move later" style={SMALL} />
                      <Button key="toggle" small variant="outline" icon={b.active ? 'eye-off-outline' : 'eye-outline'} title={b.active ? 'Hide' : 'Show'} loading={updating} onPress={() => update(b._id, { active: !b.active })} style={SMALL} testID={`partner-banners-toggle-${i}`} />
                      <Button
                        key="del"
                        small
                        variant="danger"
                        icon="trash-outline"
                        title="Delete"
                        loading={removing}
                        onPress={() => confirmThen({ title: 'Delete banner', message: 'It disappears from the app straight away. This can’t be undone — you can upload the image again later.', confirmText: 'Delete', destructive: true }, () => remove(b._id))}
                        style={SMALL}
                        testID={`partner-banners-delete-${i}`}
                      />
                    </ActionRow>
                  ) : null}
                </View>
              </PCard>
            ))
          )}
          <ViewOnlyNote area="banners" what="add, order or delete banners" />
        </View>
      ) : null}
    </PartnerScreen>
  );
}

/**
 * How big the banner is in the app for this screen: shape (width : height) and full width (edge to edge, no rounded
 * corners). Preview = a phone-width frame with the first banner. Save → PUT /platform/banners/display/:audience.
 */
function DisplayCard({ audience, display, shapes, sample, manage, onSaved }) {
  const [v, setV] = useState(display);
  const [save, saving] = usePartnerAction(() => api(`/platform/banners/display/${audience}`, { method: 'PUT', body: { shape: v.shape, fullWidth: v.fullWidth } }), { success: 'Banner size saved — the app uses it the next time the screen opens', onDone: onSaved });
  const shape = shapes.find((x) => x.key === v.shape) || shapes[0];
  const changed = v.shape !== display.shape || v.fullWidth !== display.fullWidth;
  return (
    <PCard testID="partner-banners-display">
      <T weight="bold" size={14} color={colors.navy}>
        Banner size in the app
      </T>
      <T weight="semibold" size={12.5} color={colors.textSoft}>
        Shape (width : height)
      </T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel="Banner shape">
        {shapes.map((x) => {
          const on = v.shape === x.key;
          return (
            <Pressable
              key={x.key}
              onPress={manage ? () => setV({ ...v, shape: x.key }) : undefined}
              disabled={!manage}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: !manage }}
              style={({ pressed }) => [{ minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1.5, justifyContent: 'center', borderColor: on ? colors.navy : colors.inputBorder, backgroundColor: on ? colors.goldLight : colors.white }, pressed && { opacity: 0.8 }]}
              testID={`partner-banners-shape-${x.key}`}
            >
              <T weight="bold" size={12.5} color={on ? colors.navy : colors.chipText}>
                {x.label}
              </T>
            </Pressable>
          );
        })}
      </View>
      <T size={11.5} color={colors.muted}>{`Lower number = taller banner. Upload images at about ${bestSize(shape.aspectRatio)} so nothing important is cropped.`}</T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T weight="bold" size={13} color={colors.text}>
            Full screen width
          </T>
          <T size={11.5} color={colors.muted}>
            Edge to edge with square corners, instead of a rounded card with space on both sides.
          </T>
        </View>
        <Switch value={Boolean(v.fullWidth)} onValueChange={(x) => setV({ ...v, fullWidth: x })} disabled={!manage} accessibilityLabel="Full screen width" trackColor={{ true: '#e7cf7d', false: '#cbd5e1' }} thumbColor={v.fullWidth ? colors.navy : '#f8fafc'} testID="partner-banners-fullwidth" />
      </View>
      <View style={{ alignSelf: 'center', width: 220, borderRadius: 22, borderWidth: 4, borderColor: colors.navy, backgroundColor: '#f1f5f9', paddingVertical: 12 }} accessibilityLabel="Preview">
        <View style={{ paddingHorizontal: v.fullWidth ? 0 : 10 }}>
          <View style={{ width: '100%', aspectRatio: shape.aspectRatio, backgroundColor: '#334155', borderRadius: v.fullWidth ? 0 : 8, overflow: 'hidden' }}>
            {sample ? <Image source={{ uri: absoluteUrl(sample) }} style={{ width: '100%', height: '100%' }} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 10, marginTop: 10 }}>
          <View style={{ flex: 1, height: 34, borderRadius: 6, backgroundColor: colors.white }} />
          <View style={{ flex: 1, height: 34, borderRadius: 6, backgroundColor: colors.white }} />
        </View>
        <T size={10} color={colors.subtle} style={{ textAlign: 'center', marginTop: 6 }}>
          Preview
        </T>
      </View>
      {manage ? <Button title={changed ? 'Save size' : 'Nothing changed'} icon="save-outline" variant="brand" disabled={!changed} loading={saving} onPress={save} testID="partner-banners-display-save" /> : null}
    </PCard>
  );
}
