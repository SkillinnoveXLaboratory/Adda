import { useState } from 'react';
import { View } from 'react-native';
import { Badge, Chips, EmptyState, T } from '../../../../components/ui';
import { PagedList, PartnerScreen, PCard, usePagedList } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { formatDateTime, timeAgo, titleCase } from '../../../../lib/format';
import { PLATFORM_AUDIT_ACTIONS } from '../../../../lib/partnerOversight';
import { colors } from '../../../../theme';

const ACTIONS = [{ value: '', label: 'All actions' }, ...PLATFORM_AUDIT_ACTIONS.map((a) => ({ value: a, label: titleCase(a) }))];

/**
 * Audit log (Master Admin → Audit log, permission audit.view — read-only, tamper-evident). Every sign-in, approval and
 * money movement. GET /platform/audit-logs (action prefix, societyId); the society filter needs societies.view.
 */
export default function PartnerAudit() {
  const { canView } = useAuth();
  const canSeeSocieties = canView('societies');
  const [action, setAction] = useState('');
  const [societyId, setSocietyId] = useState('');
  const societies = useApi(canSeeSocieties ? '/platform/societies' : null, { query: { limit: 100, sort: 'name' }, enabled: canSeeSocieties, refetchOnFocus: false });
  const list = usePagedList('/platform/audit-logs', { action, societyId, sort: '-createdAt' }, { limit: 25 });
  const societyOptions = [{ value: '', label: 'All societies' }, ...(societies.data?.items || []).map((s) => ({ value: s._id, label: s.name }))];

  return (
    <PartnerScreen area="audit" title="Audit log" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted}>
        Every sign-in, approval and money movement — entries can’t be edited or deleted
      </T>
      <Chips options={ACTIONS} value={action} onChange={setAction} />
      {canSeeSocieties && societies.data?.items?.length ? <Chips options={societyOptions} value={societyId} onChange={setSocietyId} /> : null}
      <PagedList
        list={list}
        empty={<EmptyState icon="time-outline" title="No audit entries" message={action ? 'Nothing recorded for this action yet.' : undefined} />}
        renderItem={(a) => (
          <PCard testID={`partner-audit-${a._id}`}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T weight="bold" size={13.5} color={colors.navy} numberOfLines={2}>
                  {a.actor ? a.actor.name || a.actor.email : 'System'}
                </T>
                {a.actor?.name && a.actor?.email ? (
                  <T size={11.5} color={colors.muted} numberOfLines={1}>
                    {a.actor.email}
                  </T>
                ) : null}
              </View>
              <T size={11.5} color={colors.muted}>
                {timeAgo(a.createdAt)}
              </T>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <View style={{ backgroundColor: colors.goldLight, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, maxWidth: '100%' }}>
                <T weight="bold" size={11} color={colors.navy} selectable>
                  {a.action}
                </T>
              </View>
              {a.actorRole ? <Badge tone="neutral" label={titleCase(a.actorRole.replace(/^society_/, ''))} /> : null}
            </View>
            <T size={12} color={colors.muted}>
              {[a.targetType ? titleCase(a.targetType) : null, a.society?.name, formatDateTime(a.createdAt)].filter(Boolean).join(' · ')}
            </T>
            {a.summary ? (
              <T size={12.5} color={colors.textSoft} style={{ lineHeight: 18 }} selectable>
                {a.summary}
              </T>
            ) : null}
          </PCard>
        )}
      />
    </PartnerScreen>
  );
}
