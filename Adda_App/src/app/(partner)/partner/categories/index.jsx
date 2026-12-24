import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, Chips, EmptyState, ErrorState, LoadingList, T } from '../../../../components/ui';
import { ActionRow, confirmThen, PartnerScreen, PCard, usePartnerAction, ViewOnlyNote } from '../../../../components/PartnerKit';
import { CategoryIcon } from '../../../../components/CategoryIcon';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { colors } from '../../../../theme';

const KINDS = ['service', 'product', 'complaint', 'marketplace'];
const KIND_LABEL = { service: 'Service', product: 'Product', complaint: 'Complaint', marketplace: 'Marketplace' };
const KIND_HELP = {
  service: 'Home services (plumbing, electrical, cleaning …). Shown as tiles with these icons in the app’s Home Maintenance screen, in this order.',
  complaint: 'Shown when residents raise a complaint.',
  marketplace: 'Used to classify marketplace listings.',
  product: 'Vendor products (groceries, home decor …). Members filter the Products tab by these; vendors pick one for each product.',
};
const SMALL = { minHeight: 44 };

/**
 * Partner → Categories (Master Admin → Categories, permission categories.view; add / edit / delete need
 * categories.manage). Categories for home services, vendor products, complaints and the marketplace.
 */
export default function PartnerCategories() {
  const { canManage } = useAuth();
  const manage = canManage('categories');
  const [kind, setKind] = useState('service');
  const q = useApi('/platform/categories', { query: { kind } });
  const items = q.data?.items || [];
  const [busyId, setBusyId] = useState(null);
  const [remove] = usePartnerAction((id) => api(`/platform/categories/${id}`, { method: 'DELETE' }), { success: 'Category deleted', onDone: q.reload });
  const del = (c) =>
    confirmThen({ title: `Delete “${c.name}”?`, message: 'It disappears from the app. A category that is already used by listings or requests can’t be deleted — turn off “Active” to hide it instead.', confirmText: 'Delete category', destructive: true }, async () => {
      setBusyId(c._id);
      try {
        await remove(c._id);
      } finally {
        setBusyId(null);
      }
    });

  return (
    <PartnerScreen area="categories" title="Categories" refreshing={q.refreshing} onRefresh={q.refresh}>
      <T size={12.5} color={colors.muted}>
        Categories for home services, vendor products, complaints and the marketplace
      </T>
      <Chips options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} value={kind} onChange={setKind} />
      <T size={12} color={colors.textSoft}>
        {KIND_HELP[kind]}
      </T>
      {manage ? <Button title={`Add ${KIND_LABEL[kind]} category`} icon="add" onPress={() => router.push({ pathname: '/partner/categories/edit', params: { kind } })} testID="partner-categories-add" /> : null}
      {q.loading && !q.data ? <LoadingList rows={4} card={78} /> : null}
      {q.error && !q.data ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {q.data ? (
        items.length ? (
          <View style={{ gap: 10, opacity: q.loading ? 0.6 : 1 }} testID="partner-categories-list">
            <T size={11.5} color={colors.muted}>{`${items.length} categories`}</T>
            {items.map((c) => (
              <PCard key={c._id} testID={`partner-category-${c._id}`}>
                <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                  {kind === 'service' ? <CategoryIcon icon={c.icon} name={c.name} size={30} /> : null}
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
                      {c.name}
                    </T>
                    {c.description ? (
                      <T size={12} color={colors.muted} numberOfLines={2}>
                        {c.description}
                      </T>
                    ) : null}
                    <T size={11.5} color={colors.subtle} numberOfLines={1}>
                      {`Order ${c.sortOrder ?? 0}${kind === 'product' && c.icon ? ` · icon ${c.icon}` : ''}`}
                    </T>
                  </View>
                  <Badge status={c.active === false ? 'inactive' : 'active'} />
                </View>
                {manage ? (
                  <ActionRow>
                    <Button key="edit" small variant="alt" icon="create-outline" title="Edit" onPress={() => router.push({ pathname: '/partner/categories/edit', params: { kind, id: c._id } })} style={SMALL} testID={`partner-category-edit-${c._id}`} />
                    <Button key="del" small variant="danger" icon="trash-outline" title="Delete" loading={busyId === c._id} onPress={() => del(c)} style={SMALL} testID={`partner-category-delete-${c._id}`} />
                  </ActionRow>
                ) : null}
              </PCard>
            ))}
          </View>
        ) : (
          <EmptyState icon="pricetags-outline" title="No categories yet" />
        )
      ) : null}
      <ViewOnlyNote area="categories" what="add, edit or delete categories" />
    </PartnerScreen>
  );
}
