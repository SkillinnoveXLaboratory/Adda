import { Badge, T } from './ui';
import { CardHead, PCard } from './PartnerKit';
import { formatDate, formatDateTime, istDay } from '../lib/format';
import { dueLine, formatDistance, outcomeOf } from '../lib/visits';
import { colors } from '../theme';

/** One visit card: society, where / when, and what was reported. */
export function VisitCard({ v, onPress, showPartner = false }) {
  const o = outcomeOf(v.outcome);
  const due = v.status === 'assigned' ? dueLine(v.dueDate, istDay(), formatDate) : null;
  const lines = [
    showPartner ? v.partner?.name : null,
    v.address || v.location?.label,
    v.status === 'visited' ? `Visited ${formatDateTime(v.visitedAt)}${v.distanceM !== null ? ` · ${formatDistance(v.distanceM)} from the plan` : ''}` : null,
    v.status === 'assigned' ? (v.source === 'assigned' ? `From ${v.assignedBy?.name || 'the admin'}` : null) : null,
    v.status === 'cancelled' ? `Cancelled${v.cancelReason ? ` — ${v.cancelReason}` : ''}` : null,
  ].filter(Boolean);
  return (
    <PCard onPress={onPress} testID={`visit-card-${v._id}`}>
      <CardHead title={v.societyName} right={v.status === 'visited' && o ? <Badge tone={o.tone} label={o.label} /> : <Badge status={v.status} label={v.status === 'assigned' ? 'To visit' : undefined} />} chevron={Boolean(onPress)} lines={lines} />
      {due ? (
        <T size={12} weight="bold" color={due.overdue ? colors.danger : colors.goldText}>
          {due.text}
        </T>
      ) : null}
      {v.status === 'assigned' && v.instructions ? (
        <T size={12} color={colors.textSoft} numberOfLines={2}>
          {v.instructions}
        </T>
      ) : null}
      {v.status === 'visited' && v.note ? (
        <T size={12} color={colors.textSoft} numberOfLines={2}>
          {`“${v.note}”`}
        </T>
      ) : null}
    </PCard>
  );
}

