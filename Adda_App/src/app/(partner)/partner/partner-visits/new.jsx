import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Button, Chips, ErrorState, Field, Hint, LoadingList, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { LocationPicker } from '../../../../components/LocationPicker';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction, useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { formatDate, istDay } from '../../../../lib/format';
import { NO_ACCESS } from '../../../../lib/partner';
import { toApiLocation } from '../../../../lib/location';
import { colors } from '../../../../theme';

const DUE = [
  { value: '', label: 'No date' },
  { value: '0', label: 'Today' },
  { value: '1', label: 'Tomorrow' },
  { value: '3', label: 'In 3 days' },
  { value: '7', label: 'In a week' },
];

/**
 * Partner → Partner visits → Assign visit (visits.manage, POST /platform/visits): pick the partner, the society name,
 * optional address + spot on the map, a due date and instructions. The partner sees it under My visits → To visit.
 */
export default function PartnerAssignVisit() {
  const { canManage, refreshProfile } = useAuth();
  const manage = canManage('visits');
  const toast = useToast();
  const partners = useApi(manage ? '/platform/visits/partners' : null);
  const [f, setF] = useState({ partnerId: '', societyName: '', address: '', location: null, due: '', instructions: '' });
  const [errors, setErrors] = useState({});
  const done = useRef(false);
  const set = (k) => (v) => (setF((x) => ({ ...x, [k]: v })), setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e)));
  const active = (partners.data?.items || []).filter((p) => p.active);
  const dueDate = f.due === '' ? null : istDay(Number(f.due));

  const [save, busy] = useAction(async () => {
    if (done.current) return;
    const errs = {};
    const name = f.societyName.trim();
    if (!f.partnerId) errs.partnerId = 'Choose the partner who should visit';
    if (name.length < 2) errs.societyName = 'Enter the society name (at least 2 characters)';
    setErrors(errs);
    if (Object.keys(errs).length) return toast.error('Please fill in the highlighted parts');
    const loc = toApiLocation(f.location);
    const body = { partnerId: f.partnerId, societyName: name, ...(f.address.trim() ? { address: f.address.trim() } : {}), ...(loc ? { location: loc } : {}), ...(dueDate ? { dueDate } : {}), ...(f.instructions.trim() ? { instructions: f.instructions.trim() } : {}) };
    try {
      const r = await api('/platform/visits', { method: 'POST', body });
      done.current = true;
      toast.success(`Visit assigned to ${r.partner?.name || 'the partner'}`);
      router.replace('/partner/partner-visits');
    } catch (err) {
      if (err?.code === 'PERMISSION_DENIED') {
        refreshProfile().catch(() => {});
        return toast.error(NO_ACCESS);
      }
      const d = err?.details?.[0];
      const key = d ? (String(d.path).startsWith('location') ? 'location' : d.path) : null;
      if (key) setErrors({ [key]: d.message });
      toast.error(d?.message || err?.message || 'Could not assign the visit');
    }
  });

  return (
    <PartnerScreen area="visits" title="Assign visit" fallback="/partner/partner-visits" footer={manage ? <Button title="Assign visit" icon="checkmark-circle-outline" loading={busy} onPress={save} testID="visit-assign-save" /> : null}>
      {!manage ? (
        <NoAccess message="Assigning visits needs “manage” on Partner visits. Ask the platform owner if you need it." />
      ) : (
        <View style={{ gap: 14 }} testID="visit-assign-form">
          <PCard>
            <T weight="bold" size={14} color={colors.navy}>
              Who visits?
            </T>
            {partners.loading && !partners.data ? <LoadingList rows={2} card={48} /> : null}
            {partners.error && !partners.data ? <ErrorState error={partners.error} onRetry={partners.reload} /> : null}
            {partners.data && !active.length ? <Hint tone="amber">No active partners yet. The platform owner adds partners in Master Admin → Partners.</Hint> : null}
            <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel="Partner">
              {active.map((p) => {
                const on = f.partnerId === p._id;
                return (
                  <Pressable key={p._id} onPress={() => set('partnerId')(p._id)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={p.name} style={[styles.person, on && styles.personOn]} testID={`visit-partner-${p._id}`}>
                    <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.goldDark : colors.subtle} />
                    <View style={{ flex: 1 }}>
                      <T weight="semibold" size={13.5} color={colors.text} numberOfLines={1}>
                        {p.name}
                      </T>
                      <T size={11.5} color={colors.muted} numberOfLines={1}>
                        {p.email}
                      </T>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {errors.partnerId ? (
              <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
                {errors.partnerId}
              </T>
            ) : null}
          </PCard>
          <PCard>
            <T weight="bold" size={14} color={colors.navy}>
              Society
            </T>
            <Field label="Society name" value={f.societyName} onChangeText={set('societyName')} maxLength={120} placeholder="e.g. Reed Rose Society" error={errors.societyName} testID="visit-assign-society" />
            <Field label="Address (optional)" value={f.address} onChangeText={set('address')} maxLength={300} multiline placeholder="Street, area, city" error={errors.address} />
            <LocationPicker label="Spot on the map (optional)" hint="Search the society’s address or drag the pin. The partner sees how far they are from it." value={f.location} onChange={set('location')} clearable testID="visit-assign-location" />
            {errors.location ? (
              <T size={12} color={colors.danger}>
                {errors.location}
              </T>
            ) : null}
          </PCard>
          <PCard>
            <T weight="bold" size={14} color={colors.navy}>
              When and what
            </T>
            <T size={12} weight="semibold" color={colors.textSoft}>
              {dueDate ? `Visit by ${formatDate(dueDate)}` : 'Visit by (optional)'}
            </T>
            <Chips options={DUE} value={f.due} onChange={set('due')} />
            <Field label="Instructions (optional)" value={f.instructions} onChangeText={set('instructions')} maxLength={500} multiline placeholder="e.g. Meet the secretary after 6 PM" error={errors.instructions} />
          </PCard>
        </View>
      )}
    </PartnerScreen>
  );
}

const styles = StyleSheet.create({
  person: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border },
  personOn: { borderColor: colors.gold, backgroundColor: colors.goldLight },
});
