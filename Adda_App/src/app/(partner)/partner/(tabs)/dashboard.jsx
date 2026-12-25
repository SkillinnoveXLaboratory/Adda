import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Badge, EmptyState, ErrorState, LoadingList, SectionTitle, T } from '../../../../components/ui';
import { PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { formatDate, money, moneyRound, timeAgo, titleCase } from '../../../../lib/format';
import { colors } from '../../../../theme';

const num = (n) => (Number(n) || 0).toLocaleString('en-IN');
/** "2026-07" → "Jul" */
const monthShort = (p) => {
  if (!/^\d{4}-\d{2}$/.test(p || '')) return p || '';
  const [y, m] = p.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
};
const SERIES = { purple: '#9333ea', cyan: colors.link, green: '#059669', orange: colors.gold };

/**
 * Partner → Dashboard (Master Admin → Dashboard, permission dashboard.view). Platform-wide numbers; the counts, payments
 * and billing blocks only appear for the areas the partner can see (the server drops the rest from /platform/overview).
 */
export default function PartnerDashboard() {
  const { canView } = useAuth();
  const showApps = canView('dashboard') && canView('applications');
  const enabled = canView('dashboard');
  const overview = useApi('/platform/overview', { enabled });
  const insights = useApi('/platform/overview/insights', { enabled });
  const regs = useApi(showApps ? '/platform/society-registrations' : null, { query: { limit: 5, sort: '-createdAt' } });
  const refreshing = overview.refreshing || insights.refreshing || regs.refreshing;
  const refresh = () => {
    overview.refresh();
    insights.refresh();
    if (showApps) regs.refresh();
  };
  const o = overview.data;
  const ins = insights.data;
  const loading = (overview.loading && !o) || (insights.loading && !ins);
  const error = (!o && overview.error) || (!ins && insights.error);

  return (
    <PartnerScreen tab area="dashboard" title="Dashboard" refreshing={refreshing} onRefresh={refresh}>
      {loading ? <LoadingList rows={4} card={96} /> : null}
      {!loading && error ? <ErrorState error={error} onRetry={() => (overview.reload(), insights.reload())} /> : null}
      {o && ins ? <Body o={o} ins={ins} regs={regs} showApps={showApps} canView={canView} /> : null}
    </PartnerScreen>
  );
}

function Body({ o, ins, regs, showApps, canView }) {
  const counts = o.counts || {};
  const has = (k) => counts[k] !== undefined;
  const go = (area, href) => (canView(area) ? () => router.push(href) : undefined);
  const payments = o.payments30d;
  const statuses = [...new Set((payments || []).map((p) => p.status))];
  const amount = (channel, status) => (payments || []).filter((p) => p.channel === channel && p.status === status).reduce((s, p) => s + p.totalPaise, 0);
  const payCount = (payments || []).reduce((s, p) => s + p.count, 0);
  const billed = o.billing?.billedPaise || 0;
  const collected = o.billing?.collectedPaise || 0;
  const rate = billed ? Math.round((collected / billed) * 1000) / 10 : 0;
  const attention = [
    { label: 'Applications to review', count: counts.pendingRegistrations, icon: 'document-text-outline', tone: 'blue', onPress: go('applications', '/partner/applications') },
    { label: 'Vendor KYC to review', count: counts.pendingKyc, icon: 'id-card-outline', tone: 'purple', onPress: go('vendors', '/partner/vendors') },
    { label: 'Ads to review', count: counts.pendingAds, icon: 'rocket-outline', tone: 'green', onPress: go('ads', '/partner/ads') },
    { label: 'Listings to moderate', count: counts.pendingListings, icon: 'storefront-outline', tone: 'blue', onPress: go('listings', '/partner/listings') },
    { label: 'Open content reports', count: counts.openReports, icon: 'flag-outline', tone: 'rose', onPress: go('reports', '/partner/reports') },
    { label: 'Open complaints', count: counts.openComplaints, icon: 'construct-outline', tone: 'amber' },
    { label: 'Pending memberships', count: counts.pendingMembers, icon: 'person-add-outline', tone: 'blue', onPress: go('members', '/partner/members') },
    { label: 'Suspended societies', count: counts.suspended, icon: 'ban-outline', tone: 'slate', onPress: go('societies', '/partner/societies') },
  ].filter((x) => x.count !== undefined); // a partner gets only the counts of areas they can see
  const metrics = [
    has('societies') && { key: 'societies', label: 'Active societies', value: num(counts.societies), foot: `${num(counts.suspended)} suspended`, icon: 'business-outline', tone: 'purple', onPress: go('societies', '/partner/societies') },
    has('pendingRegistrations') && { key: 'applications', label: 'Pending applications', value: num(counts.pendingRegistrations), foot: 'In the review queue', icon: 'document-text-outline', tone: 'amber', onPress: go('applications', '/partner/applications') },
    has('users') && { key: 'users', label: 'User accounts', value: num(counts.users), foot: `${num(counts.vendors || 0)} vendors · ${num(counts.newUsers30d)} new in 30 days`, icon: 'people-outline', tone: 'green', onPress: go('accounts', '/partner/accounts') },
    has('members') && { key: 'members', label: 'Approved members', value: num(counts.members), foot: `${num(counts.pendingMembers)} awaiting approval`, icon: 'home-outline', tone: 'blue', onPress: go('members', '/partner/members') },
  ].filter(Boolean);
  const months = ins.months || [];

  return (
    <View style={{ gap: 14 }} testID="partner-dashboard">
      <T size={12.5} color={colors.muted}>
        Platform-wide activity across every society
      </T>
      {metrics.length ? (
        <View style={styles.grid}>
          {metrics.map((m) => (
            <Metric key={m.key} label={m.label} value={m.value} foot={m.foot} icon={m.icon} tone={m.tone} onPress={m.onPress} testID={`partner-dashboard-card-${m.key}`} />
          ))}
        </View>
      ) : null}

      <SectionTitle title="Payments · last 30 days" />
      <PCard testID="partner-dashboard-payments">
        {!payments ? (
          <EmptyState icon="lock-closed-outline" title="Payments are not in your permissions" message="Ask the platform owner for “Payments monitor” to see payment totals here." />
        ) : statuses.length ? (
          <>
            <Legend items={[['Online', SERIES.purple], ['Offline', SERIES.cyan]]} />
            <Bars
              rows={statuses.map((s) => ({
                label: titleCase(s),
                values: [
                  [amount('online', s), SERIES.purple],
                  [amount('offline', s), SERIES.cyan],
                ],
              }))}
              format={money}
            />
            <T size={11.5} color={colors.muted}>{`${num(payCount)} payment records in the last 30 days, grouped by status.`}</T>
          </>
        ) : (
          <EmptyState icon="cash-outline" title="No payments in the last 30 days" message="Offline and online maintenance payments recorded by societies appear here." />
        )}
      </PCard>

      {showApps ? (
        <>
          <SectionTitle title="Recent applications" action="View all" onAction={() => router.push('/partner/applications')} />
          <PCard>
            {regs.loading && !regs.data ? <LoadingList rows={2} card={44} /> : null}
            {regs.error && !regs.data ? <ErrorState error={regs.error} onRetry={regs.reload} /> : null}
            {regs.data ? (
              regs.data.items?.length ? (
                regs.data.items.map((r) => <LinkRow key={r._id} title={r.societyName} sub={`${r.city || ''} · ${r.referenceCode}`} right={<Badge status={r.status} />} meta={timeAgo(r.submittedAt || r.createdAt)} onPress={() => router.push(`/partner/applications/${r._id}`)} />)
              ) : (
                <Empty title="Queue is clear" message="New society applications will show up here." />
              )
            ) : null}
          </PCard>
        </>
      ) : null}

      {o.billing ? (
        <>
          <SectionTitle title="Maintenance billing · all time" />
          <PCard testID="partner-dashboard-billing">
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 10 }}>
              <View style={{ flexShrink: 1, minWidth: 0 }}>
                <T size={11.5} color={colors.muted}>
                  Collected
                </T>
                <T weight="extrabold" size={20} color={colors.navy} numberOfLines={1} adjustsFontSizeToFit>
                  {moneyRound(collected)}
                </T>
              </View>
              <View style={{ alignItems: 'flex-end', flexShrink: 1, minWidth: 0 }}>
                <T size={11.5} color={colors.muted}>
                  Billed
                </T>
                <T weight="bold" size={14} color={colors.textSoft} numberOfLines={1}>
                  {moneyRound(billed)}
                </T>
              </View>
            </View>
            <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Collection rate" accessibilityValue={{ min: 0, max: 100, now: rate }}>
              <View style={[styles.fill, { width: `${Math.min(rate, 100)}%`, backgroundColor: SERIES.green }]} />
            </View>
            <T size={12} color={colors.textSoft}>{`Collection rate ${billed ? `${rate}%` : '—'}${billed > 0 ? ` · ${moneyRound(billed - collected)} outstanding` : ''}`}</T>
          </PCard>
        </>
      ) : null}

      {attention.length ? (
        <>
          <SectionTitle title="Needs attention" />
          <View style={styles.grid}>
            {attention.map((x) => (
              <AttentionTile key={x.label} {...x} />
            ))}
          </View>
        </>
      ) : null}

      <SectionTitle title="Billed vs collected · last 6 months" />
      <PCard>
        <Legend items={[['Billed', SERIES.purple], ['Collected', SERIES.green]]} />
        <Bars
          rows={months.map((m, i) => ({
            label: monthShort(m),
            values: [
              [ins.trends.billedPaise[i], SERIES.purple],
              [ins.trends.collectedPaise[i], SERIES.green],
            ],
          }))}
          format={moneyRound}
        />
      </PCard>

      <SectionTitle title="Residents & complaints · last 6 months" />
      <PCard>
        <Legend items={[['New residents', SERIES.cyan], ['Complaints', SERIES.orange], ['Resolved', SERIES.green]]} />
        <Bars
          rows={months.map((m, i) => ({
            label: monthShort(m),
            values: [
              [ins.trends.newResidents[i], SERIES.cyan],
              [ins.trends.complaintsOpened[i], SERIES.orange],
              [ins.trends.complaintsResolved[i], SERIES.green],
            ],
          }))}
          format={num}
        />
      </PCard>

      <SectionTitle title="Applications waiting > 3 days" />
      <PCard testID="partner-dashboard-stale-applications">
        {ins.attention.staleApplications.length ? (
          ins.attention.staleApplications.map((r) => <LinkRow key={r._id} title={r.societyName} sub={`${r.city || ''} · ${r.referenceCode}`} meta={timeAgo(r.submittedAt)} metaColor={colors.amber} onPress={canView('applications') ? () => router.push(`/partner/applications/${r._id}`) : undefined} />)
        ) : (
          <Empty title="No application is waiting long" />
        )}
      </PCard>

      <SectionTitle title="Complaints open > 14 days" />
      <PCard>
        {ins.attention.staleComplaints.length ? (
          ins.attention.staleComplaints.map((c) => <LinkRow key={c._id} title={c.title} sub={`${c.society?.name || ''} · ${c.ticketNumber} · ${titleCase(c.status)}`} meta={formatDate(c.createdAt)} />)
        ) : (
          <Empty title="No old open complaints" />
        )}
      </PCard>

      <SectionTitle title="Societies without an active admin" />
      <PCard>
        {ins.attention.societiesWithoutAdmin.length ? (
          ins.attention.societiesWithoutAdmin.map((s) => <LinkRow key={s._id} title={s.name} sub={`${s.code} · ${s.city || ''}`} onPress={canView('societies') ? () => router.push(`/partner/societies/${s._id}`) : undefined} />)
        ) : (
          <Empty title="Every society has an admin" />
        )}
      </PCard>

      <SectionTitle title="Top societies" />
      {[
        ['By residents', ins.top.bySize, (r) => num(r.residents)],
        ['By outstanding dues', ins.top.byDues, (r) => moneyRound(r.duePaise)],
        ['By open complaints', ins.top.byOpenComplaints, (r) => num(r.openComplaints)],
      ].map(([title, rows, value]) => (
        <PCard key={title}>
          <T weight="bold" size={11} color={colors.subtle} style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>
            {title}
          </T>
          {rows.length ? (
            rows.slice(0, 5).map((r, i) => (
              <LinkRow key={String(r.society._id)} rank={i + 1} title={r.society.name} right={<T weight="bold" size={13} color={colors.text} style={{ flexShrink: 0 }}>{value(r)}</T>} onPress={canView('societies') ? () => router.push(`/partner/societies/${r.society._id}`) : undefined} />
            ))
          ) : (
            <T size={12.5} color={colors.subtle}>
              No data yet
            </T>
          )}
        </PCard>
      ))}
    </View>
  );
}

const TONES = { blue: colors.tileBlue, purple: colors.tilePurple, green: colors.tileGreen, amber: colors.tileAmber, rose: colors.tileRose, slate: colors.tileSlate };

function Metric({ label, value, foot, icon, tone, onPress, testID }) {
  const t = TONES[tone] || TONES.blue;
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : 'summary'} accessibilityLabel={`${label}: ${value}`} style={({ pressed }) => [styles.tile, pressed && { opacity: 0.85 }]} testID={testID}>
      <View style={[styles.tileIcon, { backgroundColor: t[0] }]}>
        <Ionicons name={icon} size={18} color={t[1]} />
      </View>
      <T weight="extrabold" size={20} color={colors.navy} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </T>
      <T weight="bold" size={12} color={colors.textSoft} numberOfLines={2}>
        {label}
      </T>
      <T size={11} color={colors.muted} numberOfLines={2}>
        {foot}
      </T>
    </Pressable>
  );
}

function AttentionTile({ label, count, icon, tone, onPress }) {
  const t = TONES[tone] || TONES.blue;
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : 'summary'} accessibilityLabel={`${label}: ${count || 0}`} style={({ pressed }) => [styles.attention, pressed && { opacity: 0.85 }]}>
      <View style={[styles.tileIcon, { backgroundColor: t[0] }]}>
        <Ionicons name={icon} size={18} color={t[1]} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T weight="extrabold" size={17} color={colors.navy}>
          {num(count || 0)}
        </T>
        <T size={11} color={colors.muted} numberOfLines={2}>
          {label}
        </T>
      </View>
      {onPress ? <Ionicons name="chevron-forward" size={14} color={colors.subtle} /> : null}
    </Pressable>
  );
}

function LinkRow({ title, sub, meta, metaColor, right, rank, onPress }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : 'text'} style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>
      {rank ? (
        <T weight="bold" size={11} color={colors.subtle} style={{ width: 16 }}>
          {rank}
        </T>
      ) : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T weight="semibold" size={13} color={colors.text} numberOfLines={1}>
          {title}
        </T>
        {sub ? (
          <T size={11.5} color={colors.muted} numberOfLines={1}>
            {sub}
          </T>
        ) : null}
      </View>
      {meta ? (
        <T weight="semibold" size={11} color={metaColor || colors.subtle} style={{ flexShrink: 0 }}>
          {meta}
        </T>
      ) : null}
      {right}
      {onPress ? <Ionicons name="chevron-forward" size={14} color={colors.subtle} /> : null}
    </Pressable>
  );
}

function Empty({ title, message }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingVertical: 6 }}>
      <Ionicons name="checkmark-circle-outline" size={18} color={colors.green} />
      <View style={{ flex: 1 }}>
        <T weight="semibold" size={12.5} color={colors.text}>
          {title}
        </T>
        {message ? (
          <T size={11.5} color={colors.muted}>
            {message}
          </T>
        ) : null}
      </View>
    </View>
  );
}

function Legend({ items }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {items.map(([label, color]) => (
        <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: color }} />
          <T size={11.5} color={colors.muted}>
            {label}
          </T>
        </View>
      ))}
    </View>
  );
}

/** Horizontal bar groups: one row per label, one thin bar per series, value on the right. */
function Bars({ rows, format }) {
  const max = Math.max(1, ...rows.flatMap((r) => r.values.map(([v]) => Number(v) || 0)));
  return (
    <View style={{ gap: 10 }}>
      {rows.map((r) => (
        <View key={r.label} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <T weight="semibold" size={11.5} color={colors.textSoft} numberOfLines={2} style={{ width: 72 }}>
            {r.label}
          </T>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            {r.values.map(([v, color], i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ flex: 1, minWidth: 0, height: 8, borderRadius: 4, backgroundColor: colors.divider }}>
                  <View style={{ width: `${Math.max(v ? 2 : 0, ((Number(v) || 0) / max) * 100)}%`, height: 8, borderRadius: 4, backgroundColor: color }} />
                </View>
                <T size={10.5} color={colors.muted} numberOfLines={1} style={{ width: 78, textAlign: 'right' }}>
                  {format(v || 0)}
                </T>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexBasis: '47%', flexGrow: 1, minWidth: 0, backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4 },
  tileIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  attention: { flexBasis: '47%', flexGrow: 1, minWidth: 0, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.white, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 10 },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.divider, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 4 },
});
