import { useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, ErrorState, Hint, LoadingList, T, TextLink } from '../../../../components/ui';
import { KVBlock, PartnerScreen } from '../../../../components/PartnerKit';
import { freshFix, VisitReport } from '../../../../components/VisitReport';
import { useToast } from '../../../../context/toast';
import { useAction, useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime, istDay } from '../../../../lib/format';
import { dueLine, FAR_M, formatDistance, mapUrl, outcomeOf, visitReportPayload, visitServerErrors } from '../../../../lib/visits';
import { colors } from '../../../../theme';

/**
 * Partner → My visits → one visit (GET /platform/my-visits/:id). Still to do → the plan (address, spot, due date,
 * instructions) and the report form → "Mark visited" (POST …/visit with the current location). Done → the report.
 */
export default function PartnerVisitDetail() {
  const { id } = useLocalSearchParams();
  const q = useApi(id ? `/platform/my-visits/${id}` : null);
  const v = q.data;
  const toast = useToast();
  const [f, setF] = useState({ fix: null, outcome: null, note: '' });
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const done = useRef(false);
  const patch = (p) => {
    setF((x) => ({ ...x, ...p }));
    setErrors((e) => {
      const keys = Object.keys(p).map((k) => (k === 'fix' ? 'location' : k));
      return keys.some((k) => e[k]) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) : e;
    });
  };

  const [submit, busy] = useAction(async () => {
    if (done.current || !v) return;
    setGeneral(null);
    let fix;
    try {
      fix = await freshFix(f.fix);
    } catch (err) {
      return setErrors((e) => ({ ...e, location: err.message }));
    }
    const { errors: errs, body } = visitReportPayload({ ...f, fix });
    setErrors(errs);
    if (!body) return toast.error('Please fill in the highlighted parts');
    try {
      await api(`/platform/my-visits/${v._id}/visit`, { method: 'POST', body });
      done.current = true;
      toast.success(`Visit to ${v.societyName} saved`);
      await q.reload();
    } catch (err) {
      if (err?.code === 'VISIT_CLOSED') {
        toast.error(err.message);
        return q.reload();
      }
      const { fields, general: msg } = visitServerErrors(err);
      setErrors(fields);
      setGeneral(msg);
      toast.error(msg || 'Please fix the highlighted parts');
    }
  });

  return (
    <PartnerScreen
      title={v?.societyName || 'Visit'}
      fallback="/partner/visits"
      refreshing={q.refreshing}
      onRefresh={q.refresh}
      footer={v?.status === 'assigned' ? <Button title="Mark visited" icon="checkmark-circle-outline" loading={busy} onPress={submit} testID="visit-mark" /> : null}
    >
      {q.loading && !v ? <LoadingList rows={3} card={110} /> : null}
      {q.error && !v ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {v ? <Body v={v} form={f} patch={patch} errors={errors} general={general} busy={busy} /> : null}
    </PartnerScreen>
  );
}

function Body({ v, form, patch, errors, general, busy }) {
  const o = outcomeOf(v.outcome);
  const due = v.status === 'assigned' ? dueLine(v.dueDate, istDay(), formatDate) : null;
  return (
    <View style={{ gap: 14 }} testID="visit-detail">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {v.status === 'visited' && o ? <Badge tone={o.tone} label={o.label} /> : <Badge status={v.status} label={v.status === 'assigned' ? 'To visit' : undefined} />}
        {due ? (
          <T size={12.5} weight="bold" color={due.overdue ? colors.danger : colors.goldText}>
            {due.text}
          </T>
        ) : null}
      </View>
      <KVBlock
        title="Plan"
        rows={[
          ['Society', v.societyName],
          ['Address', v.address],
          ['Planned spot', v.location ? v.location.label || 'Pinned on the map' : null],
          ['From', v.source === 'assigned' ? v.assignedBy?.name : 'You logged this visit'],
          ['Instructions', v.instructions],
        ]}
      >
        {v.location ? <TextLink title="Open the planned spot in maps" onPress={() => Linking.openURL(mapUrl(v.location)).catch(() => {})} /> : null}
      </KVBlock>

      {v.status === 'assigned' ? (
        <>
          {general ? (
            <Hint tone="coral" icon="close-circle-outline">
              {`The visit was not saved: ${general}`}
            </Hint>
          ) : null}
          <VisitReport value={form} onChange={patch} planned={v.location} errors={errors} disabled={busy} />
        </>
      ) : null}

      {v.status === 'visited' ? (
        <KVBlock
          title="Your report"
          rows={[
            ['Visited', formatDateTime(v.visitedAt)],
            ['What happened', o?.label],
            ['Note', v.note],
            ['Where you were', v.visitLocation ? v.visitLocation.label || `${v.visitLocation.lat.toFixed(5)}, ${v.visitLocation.lng.toFixed(5)}` : null],
            ['From the planned spot', v.distanceM !== null ? `${formatDistance(v.distanceM)}${v.distanceM > FAR_M ? ' (far)' : ''}` : null],
          ]}
        >
          {v.visitLocation ? <TextLink title="Open where you were in maps" onPress={() => Linking.openURL(mapUrl(v.visitLocation)).catch(() => {})} /> : null}
        </KVBlock>
      ) : null}

      {v.status === 'cancelled' ? (
        <Hint icon="close-circle-outline">{`The admin cancelled this visit${v.cancelReason ? `: ${v.cancelReason}` : '.'} You don’t need to go.`}</Hint>
      ) : null}
      {v.status !== 'assigned' ? <Button title="Back to My visits" variant="alt" onPress={() => router.replace('/partner/visits')} /> : null}
    </View>
  );
}
