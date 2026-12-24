import { useMemo, useState } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Button, EmptyState, ErrorState, Field, LoadingList, SearchBar, T } from '../../../../components/ui';
import { NoAccess, PartnerScreen, PCard, usePartnerAction } from '../../../../components/PartnerKit';
import { CategoryIcon, resolveIconKey } from '../../../../components/CategoryIcon';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import ICON_SET from '../../../../lib/serviceIcons.json';
import { colors } from '../../../../theme';

const KINDS = ['service', 'product', 'complaint', 'marketplace'];
const KIND_LABEL = { service: 'Service', product: 'Product', complaint: 'Complaint', marketplace: 'Marketplace' };

/**
 * Partner → Categories → Add / Edit (Master Admin → Categories → Add category / Edit; permission categories.manage).
 * Params: kind, id (edit). Same fields and checks as Master Admin: service categories pick a NIVASA icon, product
 * categories may have a free-text icon name.
 */
export default function PartnerCategoryEdit() {
  const { canManage } = useAuth();
  const params = useLocalSearchParams();
  const kind = KINDS.includes(params.kind) ? params.kind : 'service';
  const id = params.id ? String(params.id) : null;
  const q = useApi(id ? '/platform/categories' : null, { query: { kind }, refetchOnFocus: false });
  const item = id ? (q.data?.items || []).find((c) => String(c._id) === id) : null;
  const manage = canManage('categories');
  const title = id ? 'Edit category' : `Add ${KIND_LABEL[kind]} category`;
  const ready = !id || item;

  return (
    <PartnerScreen area="categories" title={title} fallback="/partner/categories">
      {!manage ? <NoAccess message="Adding or editing categories needs “Categories · manage”. Ask the platform owner." /> : null}
      {manage && id && q.loading && !q.data ? <LoadingList rows={3} card={70} /> : null}
      {manage && id && q.error && !q.data ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {manage && id && q.data && !item ? <EmptyState icon="search-outline" title="Category not found" message="It may have been deleted. Go back and refresh the list." /> : null}
      {manage && ready ? <CategoryForm key={item?._id || 'new'} kind={kind} item={item} /> : null}
    </PartnerScreen>
  );
}

function CategoryForm({ kind, item }) {
  const service = kind === 'service';
  const freeIcon = kind === 'product'; // free-text icon name (only service categories use the NIVASA icon set)
  const [v, setV] = useState(() => ({ name: item?.name || '', icon: service ? (item ? resolveIconKey(item.icon, item.name) : '') : item?.icon || '', description: item?.description || '', active: item ? item.active !== false : true, sortOrder: String(item?.sortOrder ?? 0) }));
  const [errors, setErrors] = useState({});
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors((e) => ({ ...e, [k]: undefined })));
  const [save, busy] = usePartnerAction(
    () => {
      const body = { kind, name: v.name.trim(), description: v.description.trim() || undefined, active: v.active, sortOrder: Number(v.sortOrder || 0), ...(service && { icon: v.icon }), ...(freeIcon && v.icon.trim() && { icon: v.icon.trim() }) };
      return item ? api(`/platform/categories/${item._id}`, { method: 'PATCH', body }) : api('/platform/categories', { method: 'POST', body });
    },
    { success: item ? 'Category updated' : 'Category added', onDone: () => router.back() },
  );
  const submit = () => {
    const e = {};
    const name = v.name.trim();
    if (!name) e.name = 'Enter a name';
    else if (name.length < 2) e.name = 'Must be at least 2 characters';
    else if (name.length > 80) e.name = 'Must be at most 80 characters';
    if (v.description.trim().length > 300) e.description = 'Must be at most 300 characters';
    if (freeIcon && v.icon.trim().length > 60) e.icon = 'Must be at most 60 characters';
    if (v.sortOrder !== '' && !(/^-?\d+$/.test(v.sortOrder) && Number(v.sortOrder) >= 0 && Number(v.sortOrder) <= 1000)) e.sortOrder = 'Enter a whole number between 0 and 1000';
    if (service && !v.icon) e.icon = 'Choose an icon';
    setErrors(e);
    if (!Object.keys(e).length) save();
  };

  return (
    <View style={{ gap: 14 }} testID="partner-categories-form">
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-end' }}>
        <Field label="Name" value={v.name} onChangeText={set('name')} maxLength={80} placeholder={service ? 'e.g. Plumbing' : undefined} error={errors.name} style={{ flex: 1 }} testID="partner-categories-name" />
        {service ? (
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T weight="semibold" size={10.5} color={colors.muted}>
              App preview
            </T>
            <View style={{ width: 84, height: 74, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 4 }} testID="partner-categories-preview">
              <CategoryIcon icon={v.icon || 'others'} size={28} />
              <T weight="bold" size={10} color={colors.navy} numberOfLines={2} style={{ textAlign: 'center', lineHeight: 12 }}>
                {v.name || 'Name'}
              </T>
            </View>
          </View>
        ) : null}
      </View>
      {service ? (
        <View style={{ gap: 7 }}>
          <T weight="bold" size={12.5} color="#1e293b">
            Icon
          </T>
          <IconPicker value={v.icon} name={v.name} onChange={set('icon')} />
          {errors.icon ? (
            <T size={12} color={colors.danger}>
              {errors.icon}
            </T>
          ) : (
            <T size={12} color={colors.muted}>
              Two-tone NIVASA icons, drawn exactly like this in the app
            </T>
          )}
        </View>
      ) : null}
      {freeIcon ? <Field label="Icon" hint="Optional icon name the app can show with the category, e.g. basket, leaf, gift" value={v.icon} onChangeText={set('icon')} maxLength={60} autoCapitalize="none" autoCorrect={false} placeholder="e.g. basket" error={errors.icon} /> : null}
      <Field label="Description" value={v.description} onChangeText={set('description')} multiline maxLength={300} error={errors.description} inputStyle={{ minHeight: 70 }} />
      <Field label="Order" hint={service ? 'Lower numbers come first. The app shows the first tiles on Home Maintenance (5 + “Others” when there are more than 6).' : 'Lower numbers appear first'} value={v.sortOrder} onChangeText={(x) => set('sortOrder')(x.replace(/[^\d]/g, ''))} keyboardType="number-pad" maxLength={4} error={errors.sortOrder} />
      <PCard>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T weight="bold" size={13} color={colors.text}>
              Active
            </T>
            <T size={11.5} color={colors.muted}>
              Inactive categories are hidden in the app but stay on existing listings and requests.
            </T>
          </View>
          <Switch value={v.active} onValueChange={set('active')} accessibilityLabel="Active" trackColor={{ true: '#e7cf7d', false: '#cbd5e1' }} thumbColor={v.active ? colors.navy : '#f8fafc'} testID="partner-categories-active" />
        </View>
      </PCard>
      <Button title={item ? 'Save' : 'Add category'} variant="brand" loading={busy} onPress={submit} testID="partner-categories-save" />
    </View>
  );
}

/** Searchable grid of the NIVASA service icons (same set and search as Master Admin's IconPicker). */
function IconPicker({ value, name, onChange }) {
  const [q, setQ] = useState('');
  const icons = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? ICON_SET.icons.filter((i) => i.label.toLowerCase().includes(t) || i.keywords.some((k) => k.includes(t))) : ICON_SET.icons;
  }, [q]);
  const suggested = !value && name ? resolveIconKey(null, name) : null;
  const [showAll, setShowAll] = useState(false);
  const first = showAll || q ? icons : icons.slice(0, 15);
  // Keep the chosen icon visible even when it is not in the first rows.
  const chosen = value && !first.some((i) => i.key === value) && !q ? ICON_SET.icons.find((i) => i.key === value) : null;
  const shown = chosen ? [chosen, ...first] : first;
  return (
    <View style={{ gap: 10 }} testID="partner-categories-icons">
      <SearchBar value={q} onChangeText={setQ} placeholder={`Search ${ICON_SET.icons.length} icons — plumbing, salon, pest…`} />
      {suggested && suggested !== 'others' ? <Button title="Use suggested icon" small variant="alt" icon="sparkles-outline" onPress={() => onChange(suggested)} style={{ minHeight: 44 }} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel="Category icon">
        {shown.map((i) => {
          const on = i.key === value;
          return (
            <Pressable
              key={i.key}
              onPress={() => onChange(i.key)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={i.label}
              style={({ pressed }) => [{ flexBasis: '30%', flexGrow: 1, minHeight: 76, borderRadius: 12, borderWidth: 1.5, borderColor: on ? colors.navy : colors.border, backgroundColor: on ? colors.goldLight : colors.white, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 6 }, pressed && { opacity: 0.8 }]}
            >
              <CategoryIcon icon={i.key} size={26} />
              <T weight="semibold" size={10.5} color={colors.textSoft} numberOfLines={2} style={{ textAlign: 'center' }}>
                {i.label}
              </T>
            </Pressable>
          );
        })}
      </View>
      {!icons.length ? (
        <T size={12} color={colors.muted}>
          No icon matches. Try another word, or choose “Others”.
        </T>
      ) : null}
      {!q && !showAll && icons.length > first.length ?<Button title={`Show all ${icons.length} icons`} small variant="ghost" onPress={() => setShowAll(true)} style={{ minHeight: 44 }} /> : null}
    </View>
  );
}
