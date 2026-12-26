import { Linking, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Badge, Button, ErrorState, Hint, ListRow, LoadingList, T } from '../../../../components/ui';
import { ActionRow, confirmThen, KVBlock, PartnerScreen, PCard, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { absoluteUrl, api } from '../../../../lib/api';
import { notify } from '../../../../lib/dialog';
import { formatDateTime } from '../../../../lib/format';
import { SocietyPhotosCard } from '../../../../components/SocietyPhotos';
import { colors } from '../../../../theme';

const PROPERTY_TYPES = { building: 'Building', plot: 'Plot' };
const REGISTRATION_STATUS = { registered: 'Registered', unregistered: 'Unregistered' };

/** One society application: details, documents and the review / approve / reject decisions (applications.manage). */
export default function PartnerApplication() {
  const { id } = useLocalSearchParams();
  const { canManage, canView, user } = useAuth();
  const q = useApi(`/platform/society-registrations/${id}`);
  const [ask, sheet] = useTextPrompt();
  const r = q.data;
  const base = `/platform/society-registrations/${id}`;
  const [review, reviewing] = usePartnerAction(() => api(`${base}/review`, { method: 'POST' }), { success: 'Marked as under review', onDone: q.reload });
  const [approve, approving] = usePartnerAction((note) => api(`${base}/approve`, { method: 'POST', body: note ? { reason: note } : {} }), {
    success: 'Society approved and created',
    onDone: (res) => {
      q.reload();
      if (res?.society) notify('Society approved', `${res.society.name} — society code ${res.society.code}.${res.setupLink ? (res.emailed ? ' The admin setup link was emailed.' : ' Email is not configured: share the setup link from Master Admin.') : ' The representative signs in with their existing account.'}`);
    },
  });
  const [reject, rejecting] = usePartnerAction((reason) => api(`${base}/reject`, { method: 'POST', body: { reason } }), { success: 'Application rejected', onDone: q.reload });
  const pending = r && ['submitted', 'under_review'].includes(r.status);
  const manage = canManage('applications');
  // A partner can't decide on a society they added themselves (server: 403 OWN_APPLICATION).
  const own = Boolean(r?.submittedBy?._id && user?._id && String(r.submittedBy._id) === String(user._id));
  const pd = r?.propertyDetails;
  const plot = pd?.propertyType === 'plot';

  return (
    <PartnerScreen area="applications" title={r?.societyName || 'Application'} fallback="/partner/applications" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !r ? <LoadingList rows={3} card={120} /> : null}
      {q.error && !r ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {r ? (
        <View style={{ gap: 12 }} testID="partner-application">
          <PCard>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Badge status={r.status} />
              <T size={12} color={colors.muted}>{`${r.referenceCode} · submitted ${formatDateTime(r.submittedAt || r.createdAt)}`}</T>
            </View>
            {r.submittedBy?.name ? <T size={12} color={colors.muted} testID="partner-application-added-by">{`Added by ${r.submittedBy.name} (${r.submittedBy.platformRole === 'super_admin' ? 'Master Admin' : 'Partner'})`}</T> : null}
            {r.reviewedBy?.name ? <T size={12} color={colors.muted}>{`Reviewer: ${r.reviewedBy.name}`}</T> : null}
          </PCard>
          {r.status === 'rejected' && r.decisionReason ? <Hint tone="coral" icon="close-circle-outline">{`Rejection reason: ${r.decisionReason}`}</Hint> : null}
          <KVBlock
            title="Society"
            rows={[
              ['Name', r.societyName],
              [plot ? 'Plots' : pd ? 'Flats' : 'Units', r.totalUnits ? String(r.totalUnits) : '—'],
              ['Phone', r.phone],
              ['Email', r.email],
              ['Address', [r.addressLine, r.area].filter(Boolean).join(', ')],
              ['City / State', `${r.city || ''}, ${r.state || ''} – ${r.pincode || ''}`],
              ['Map location', r.location?.coordinates ? `${r.location.coordinates[1].toFixed(5)}, ${r.location.coordinates[0].toFixed(5)}` : 'Not given on the form'],
            ]}
          />
          {pd ? (
            <KVBlock
              title="Property"
              rows={[
                ['Type of property', PROPERTY_TYPES[pd.propertyType] || pd.propertyType],
                ['Registration status', REGISTRATION_STATUS[pd.registrationStatus] || pd.registrationStatus],
                [plot ? 'Total plots' : 'Total flats', r.totalUnits ? String(r.totalUnits) : '—'],
                ...(plot ? [] : [['Total buildings', pd.totalBuildings ? String(pd.totalBuildings) : '—'], ['Total floors', pd.totalFloors ? String(pd.totalFloors) : '—']]),
                ['Chief promoter', pd.chiefPromoter?.name],
                ['Chief promoter mobile', pd.chiefPromoter?.phone],
                ['Builder / developer', pd.builder?.name || 'None given'],
                ['Builder mobile', pd.builder?.phone],
              ]}
            />
          ) : null}
          <SocietyPhotosCard photos={r.photos} testID="partner-application-photos" />
          <PCard testID="partner-application-layout-plan">
            <T weight="bold" size={14} color={colors.navy}>
              Sanctioned layout plan
            </T>
            {r.layoutPlan?.url ? (
              <ListRow icon={r.layoutPlan.mimeType === 'application/pdf' ? 'document-text-outline' : 'image-outline'} title={r.layoutPlan.originalName || 'Layout plan'} subtitle="Opens in the browser" onPress={() => Linking.openURL(absoluteUrl(r.layoutPlan.url)).catch(() => {})} />
            ) : (
              <T size={12.5} color={colors.muted}>
                No layout plan was uploaded.
              </T>
            )}
          </PCard>
          <KVBlock
            title="Representative (first admin)"
            rows={[
              ['Name', r.representative?.name],
              ['Designation', r.representative?.designation || '—'],
              ['Mobile', r.representative?.phone],
              ['Email', r.representative?.email],
            ]}
          />
          <PCard>
            <T weight="bold" size={14} color={colors.navy}>
              Documents
            </T>
            {r.documents?.length ? (
              r.documents.map((d) => <ListRow key={d._id} icon={d.mimeType === 'application/pdf' ? 'document-text-outline' : 'image-outline'} title={d.originalName || 'Document'} subtitle="Opens in the browser" onPress={() => Linking.openURL(absoluteUrl(d.url)).catch(() => {})} />)
            ) : (
              <T size={12.5} color={colors.muted}>
                No documents were uploaded.
              </T>
            )}
          </PCard>
          {r.status === 'approved' && r.society && canView('societies') ? <Button title="Open society" variant="outline" small onPress={() => router.push(`/partner/societies/${r.society}`)} /> : null}
          {pending && own ? (
            <Hint icon="person-outline">You added this society — the platform owner or another partner approves it.</Hint>
          ) : null}
          {pending && manage && !own ? (
            <ActionRow>
              {r.status === 'submitted' ? <Button key="rv" small variant="outline" title="Mark under review" loading={reviewing} onPress={() => confirmThen({ title: 'Mark under review?', message: 'The applicant will see “Under review” on the status page.' }, review)} testID="partner-app-review" /> : null}
              <Button key="rj" small variant="danger" title="Reject" loading={rejecting} onPress={() => ask({ title: 'Reject application', message: 'The applicant sees this reason on the status page and can submit a corrected application.', label: 'Reason (shown to the applicant)', placeholder: 'e.g. Registration certificate is missing', confirmText: 'Reject', destructive: true }).then((v) => v && reject(v))} testID="partner-app-reject" />
              <Button key="ap" small variant="brand" title="Approve" loading={approving} onPress={() => ask({ title: 'Approve application', message: `This creates ${r.societyName}, makes ${r.representative?.email} its first admin and issues a society code.`, label: 'Internal note (optional)', min: 0, confirmText: 'Approve & create' }).then((v) => v !== null && approve(v))} testID="partner-app-approve" />
            </ActionRow>
          ) : null}
          {pending && !own ? <ViewOnlyNote area="applications" what="approve or reject applications" /> : null}
        </View>
      ) : null}
      {sheet}
    </PartnerScreen>
  );
}
