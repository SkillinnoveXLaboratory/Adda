import { useState } from 'react';
import { Switch, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Chips, Field, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen, PCard, usePartnerAction } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { api } from '../../../../lib/api';
import { istDay, time12, titleCase } from '../../../../lib/format';
import { colors } from '../../../../theme';

const CATEGORIES = ['general', 'maintenance', 'meeting', 'event', 'finance', 'security', 'emergency'];
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T00:00:00+05:30`).getTime()) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const validTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
/** "1830" → "18:30" while typing. */
const timeInput = (v) => {
  const d = String(v || '').replace(/\D/g, '').slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
};
/** "20261225" → "2026-12-25" while typing. */
const dateInput = (v) => {
  const d = String(v || '').replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 4), d.slice(4, 6), d.slice(6, 8)].filter(Boolean).join('-');
};

function SwitchRow({ label, description, value, onChange, testID }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T weight="bold" size={13} color={colors.text}>
          {label}
        </T>
        <T size={11.5} color={colors.muted}>
          {description}
        </T>
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: '#e7cf7d', false: '#cbd5e1' }} thumbColor={value ? colors.navy : '#f8fafc'} testID={testID} />
    </View>
  );
}

/**
 * Partner → Notices → New notice (Master Admin → Platform announcements → New notice; permission announcements.manage).
 * Published immediately and sent as a notification. Same fields and checks as Master Admin; no attachments on platform notices.
 */
export default function PartnerNewAnnouncement() {
  const { canManage } = useAuth();
  const [v, setV] = useState({ title: '', body: '', category: 'general', important: false, eventDateOn: false, date: '', time: '18:00' });
  const [errors, setErrors] = useState({});
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: k === 'time' ? timeInput(x) : k === 'date' ? dateInput(x) : x })), setErrors((e) => ({ ...e, [k]: undefined })));
  const [save, busy] = usePartnerAction(
    () =>
      api('/platform/announcements', {
        method: 'POST',
        body: {
          title: v.title.trim(),
          body: v.body.trim(),
          category: v.category,
          important: v.important,
          eventDate: v.eventDateOn && v.date ? new Date(`${v.date}T${v.time || '09:00'}:00+05:30`).toISOString() : undefined,
        },
      }),
    { success: 'Notice published', onDone: () => router.back() },
  );
  const submit = () => {
    const e = {};
    const title = v.title.trim();
    const body = v.body.trim();
    if (!title) e.title = 'Enter a title';
    else if (title.length < 3) e.title = 'Must be at least 3 characters';
    else if (title.length > 160) e.title = 'Must be at most 160 characters';
    if (!body) e.body = 'Write the notice';
    else if (body.length < 5) e.body = 'Must be at least 5 characters';
    else if (body.length > 8000) e.body = 'Must be at most 8000 characters';
    if (v.eventDateOn) {
      if (!v.date) e.date = 'Pick the event date';
      else if (!validDate(v.date)) e.date = 'Enter the date as YYYY-MM-DD, e.g. 2026-12-25';
      if (v.time && !validTime(v.time)) e.time = 'Enter the time as HH:MM (24-hour), e.g. 18:30';
    }
    setErrors(e);
    if (!Object.keys(e).length) save();
  };

  const manage = canManage('announcements');
  return (
    <PartnerScreen area="announcements" title="New notice" fallback="/partner/announcements" footer={manage ? <Button title="Publish" icon="paper-plane-outline" variant="brand" loading={busy} onPress={submit} testID="partner-announcements-submit" /> : null}>
      {!manage ? (
        <NoAccess message="Publishing notices needs “Platform notices · manage”. Ask the platform owner." />
      ) : (
        <View style={{ gap: 14 }} testID="partner-announcements-form">
          <T size={12.5} color={colors.muted}>
            Published immediately and sent as a notification
          </T>
          <Field label="Title" value={v.title} onChangeText={set('title')} maxLength={160} placeholder="e.g. Water supply interruption on Sunday" error={errors.title} testID="partner-announcements-title" />
          <View style={{ gap: 7 }}>
            <T weight="bold" size={12.5} color="#1e293b">
              Category
            </T>
            <Chips options={CATEGORIES.map((c) => ({ value: c, label: titleCase(c) }))} value={v.category} onChange={set('category')} />
          </View>
          <Field label="Message" value={v.body} onChangeText={set('body')} multiline maxLength={8000} error={errors.body} hint={`${v.body.length}/8000`} testID="partner-announcements-body" />
          <PCard>
            <SwitchRow label="Mark as important" description="Highlighted for residents and sent with an “Important” prefix." value={v.important} onChange={set('important')} testID="partner-announcements-important" />
          </PCard>
          <PCard>
            <SwitchRow label="Has an event date" description="Show a date for meetings and events." value={v.eventDateOn} onChange={(x) => (setV((s) => ({ ...s, eventDateOn: x, date: x && !s.date ? istDay(0) : s.date })), setErrors({}))} testID="partner-announcements-event" />
            {v.eventDateOn ? (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Field label="Date" value={v.date} onChangeText={set('date')} placeholder="YYYY-MM-DD" keyboardType="number-pad" maxLength={10} error={errors.date} style={{ flex: 1.2 }} />
                <Field label="Time (IST)" value={v.time} onChangeText={set('time')} placeholder="18:00" keyboardType="number-pad" maxLength={5} error={errors.time} hint={validTime(v.time) ? time12(v.time) : '24-hour HH:MM'} style={{ flex: 1 }} />
              </View>
            ) : null}
          </PCard>
        </View>
      )}
    </PartnerScreen>
  );
}
