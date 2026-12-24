import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Badge, Button, EmptyState, T } from '../../../../components/ui';
import { confirmThen, PagedList, PartnerScreen, PCard, usePagedList, usePartnerAction, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime, titleCase } from '../../../../lib/format';
import { colors } from '../../../../theme';

const CAT_ICON = { general: 'megaphone-outline', maintenance: 'construct-outline', meeting: 'people-outline', event: 'sparkles-outline', finance: 'cash-outline', security: 'shield-outline', emergency: 'warning-outline' };
const CAT_TONE = { general: colors.tileSlate, maintenance: colors.tileAmber, meeting: colors.tileBlue, event: colors.tileRose, finance: colors.tileGreen, security: colors.tileSlate, emergency: colors.tileRose };

/**
 * Partner → Notices (Master Admin → Platform announcements, permission announcements.view; publish / archive need
 * announcements.manage). Platform-wide notices from the Nivasa team. The platform API has no edit and no attachments.
 */
export default function PartnerAnnouncements() {
  const { canManage } = useAuth();
  const manage = canManage('announcements');
  const list = usePagedList('/platform/announcements', { sort: '-createdAt' }, { limit: 12 });
  // Back from “New notice”: reload so the new one is on top (the first focus is the initial load).
  const firstFocus = useRef(true);
  const reloadRef = useRef(list.reload);
  useEffect(() => {
    reloadRef.current = list.reload;
  });
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) firstFocus.current = false;
      else reloadRef.current();
    }, []),
  );
  const [busyId, setBusyId] = useState(null);
  const [archive] = usePartnerAction((id) => api(`/platform/announcements/${id}/archive`, { method: 'POST' }), { success: 'Notice archived', onDone: list.reload });
  const doArchive = (a) =>
    confirmThen({ title: 'Archive notice', message: `“${a.title}” will be hidden from residents. Archived notices stay in this list, marked Archived.`, confirmText: 'Archive', destructive: true }, async () => {
      setBusyId(a._id);
      try {
        await archive(a._id);
      } finally {
        setBusyId(null);
      }
    });

  return (
    <PartnerScreen area="announcements" title="Platform announcements" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12.5} color={colors.muted}>
        Platform-wide notices from the Nivasa team (e.g. maintenance windows, policy updates)
      </T>
      {manage ? <Button title="New notice" icon="add" onPress={() => router.push('/partner/announcements/new')} testID="partner-announcements-new" /> : null}
      <PagedList
        list={list}
        empty={<EmptyState icon="megaphone-outline" title="No notices yet" message="Create an announcement to inform every society on Nivasa." />}
        renderItem={(a) => {
          const tone = CAT_TONE[a.category] || CAT_TONE.general;
          return (
            <PCard testID={`partner-announcement-${a._id}`}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                <View style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: tone[0], alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name={CAT_ICON[a.category] || CAT_ICON.general} size={18} color={tone[1]} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <T weight="bold" size={14} color={colors.navy} numberOfLines={3}>
                    {a.title}
                  </T>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {a.important ? <Badge label="Important" tone="danger" /> : null}
                    {a.status === 'archived' ? <Badge status="archived" /> : null}
                  </View>
                  <T size={11.5} color={colors.subtle} numberOfLines={2}>
                    {`${titleCase(a.category || 'general')} · ${formatDateTime(a.createdAt)}${a.createdBy?.name ? ` · ${a.createdBy.name}` : ''}`}
                  </T>
                </View>
              </View>
              <T size={12.5} color={colors.textSoft} numberOfLines={4} style={{ lineHeight: 18 }}>
                {a.body}
              </T>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: 8 }}>
                <T size={11.5} color={colors.subtle} style={{ flexShrink: 1 }} numberOfLines={2}>
                  {a.eventDate ? `Event ${formatDateTime(a.eventDate)}` : `Posted ${formatDate(a.createdAt)}`}
                </T>
                {a.status === 'published' && manage ? <Button small variant="danger" icon="archive-outline" title="Archive" loading={busyId === a._id} onPress={() => doArchive(a)} style={{ minHeight: 44 }} testID={`partner-announcement-archive-${a._id}`} /> : null}
              </View>
            </PCard>
          );
        }}
      />
      <ViewOnlyNote area="announcements" what="publish or archive notices" />
    </PartnerScreen>
  );
}
