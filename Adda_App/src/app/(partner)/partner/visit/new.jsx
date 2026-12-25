import { useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Button, Field, Hint, T } from '../../../../components/ui';
import { PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { freshFix, VisitReport } from '../../../../components/VisitReport';
import { useToast } from '../../../../context/toast';
import { useAction } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { visitReportPayload, visitServerErrors } from '../../../../lib/visits';
import { colors } from '../../../../theme';

/**
 * Partner → My visits → Log a visit (every partner, POST /platform/my-visits): a society visit that wasn't planned —
 * society name, optional address, the phone's current location, what happened and a note.
 */
export default function PartnerLogVisit() {
  const toast = useToast();
  const [f, setF] = useState({ societyName: '', address: '', fix: null, outcome: null, note: '' });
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

  const [save, busy] = useAction(async () => {
    if (done.current) return;
    setGeneral(null);
    let fix = f.fix;
    try {
      fix = await freshFix(f.fix);
    } catch (err) {
      return setErrors((e) => ({ ...e, location: err.message }));
    }
    const { errors: errs, body } = visitReportPayload({ ...f, fix }, { own: true });
    setErrors(errs);
    if (!body) return toast.error('Please fill in the highlighted parts');
    try {
      await api('/platform/my-visits', { method: 'POST', body });
      done.current = true;
      toast.success(`Visit to ${body.societyName} saved`);
      router.replace('/partner/visits');
    } catch (err) {
      const { fields, general: msg } = visitServerErrors(err);
      setErrors(fields);
      setGeneral(msg);
      toast.error(msg || 'Please fix the highlighted parts');
    }
  });

  return (
    <PartnerScreen title="Log a visit" fallback="/partner/visits" footer={<Button title="Save visit" icon="checkmark-circle-outline" loading={busy} onPress={save} testID="visit-save" />}>
      <View style={{ gap: 14 }} testID="visit-new-form">
        {general ? (
          <Hint tone="coral" icon="close-circle-outline">
            {`The visit was not saved: ${general}`}
          </Hint>
        ) : null}
        <PCard>
          <T weight="bold" size={14} color={colors.navy}>
            Society
          </T>
          <Field label="Society name" value={f.societyName} onChangeText={(t) => patch({ societyName: t })} maxLength={120} placeholder="e.g. Reed Rose Society" error={errors.societyName} testID="visit-society" />
          <Field label="Address (optional)" value={f.address} onChangeText={(t) => patch({ address: t })} maxLength={300} multiline placeholder="Street, area, city" error={errors.address} testID="visit-address" />
        </PCard>
        <VisitReport value={f} onChange={patch} errors={errors} disabled={busy} />
      </View>
    </PartnerScreen>
  );
}
