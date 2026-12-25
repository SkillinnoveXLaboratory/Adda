import { cloneElement, isValidElement, useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Chips, DetailHeader, Hero, EmptyState, ErrorState, Field, KeyValue, LoadingList, Screen, SearchBar, T } from './ui';
import { useAuth } from '../context/auth';
import { useToast } from '../context/toast';
import { useAction } from '../hooks/useApi';
import { api } from '../lib/api';
import { confirm } from '../lib/dialog';
import { NO_ACCESS } from '../lib/partner';
import { colors } from '../theme';

/**
 * Shared building blocks for the Partner screens (skills/partner-app). Every Partner screen:
 *  - is wrapped in <PartnerScreen area="…"> → "No access" instead of the screen when the partner can't view the area;
 *  - shows write buttons only when `canManage(area)`;
 *  - runs writes through usePartnerAction (toast, 403 → refresh permissions, error kept on screen).
 */

/** Screen with a back header (`tab`: a bottom-tab screen — title bar without back). Without `<area>.view` (or for non-partners) it shows "No access". */
export function PartnerScreen({ area, title, fallback = '/partner', right, children, footer, refreshing, onRefresh, tab = false }) {
  const { isPartner, canView } = useAuth();
  const allowed = isPartner && (!area || canView(area));
  return (
    <Screen header={tab ? <Hero title={title} right={allowed ? right : null} /> : <DetailHeader title={title} fallback={fallback} right={allowed ? right : null} />} footer={allowed ? footer : null} refreshing={allowed ? refreshing : undefined} onRefresh={allowed ? onRefresh : undefined}>
      {allowed ? children : <NoAccess />}
    </Screen>
  );
}

export function NoAccess({ message }) {
  return <EmptyState icon="lock-closed-outline" title="No access" message={message || 'This area isn’t part of your partner permissions. Ask the platform owner if you need it.'} />;
}

/**
 * Paged platform list: GET path?page&limit&…query → { items, total, page, pages } (also accepts { items } only).
 * Returns { items, total, loading, error, refreshing, refresh, reload, loadMore, hasMore, loadingMore, data }.
 */
export function usePagedList(path, query = {}, { limit = 20, enabled = true } = {}) {
  const key = JSON.stringify([path, query, limit]);
  const [s, set] = useState({ items: [], total: 0, page: 0, pages: 1, loading: true, error: null, refreshing: false, loadingMore: false, data: null });
  const seq = useRef(0);
  const run = useCallback(
    async (mode = 'load', page = 1) => {
      if (!enabled || !path) return;
      const my = ++seq.current;
      if (mode !== 'silent') set((x) => ({ ...x, error: mode === 'more' ? x.error : null, loading: mode === 'load', refreshing: mode === 'refresh', loadingMore: mode === 'more' }));
      try {
        const d = await api(path, { query: { ...query, page, limit } });
        if (my !== seq.current) return;
        const items = d.items || d.data || [];
        set((x) => ({ items: mode === 'more' ? [...x.items, ...items] : items, total: d.total ?? items.length, page: d.page || page, pages: d.pages || 1, loading: false, refreshing: false, loadingMore: false, error: null, data: d }));
      } catch (error) {
        if (my !== seq.current) return;
        set((x) => ({ ...x, loading: false, refreshing: false, loadingMore: false, error }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, enabled],
  );
  useEffect(() => {
    run('load');
  }, [run]);
  // Coming back from a detail screen (after approve / reject …) quietly reloads the first page.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      run('silent');
    }, [run]),
  );
  return { ...s, hasMore: s.page < s.pages, reload: () => run('load'), refresh: () => run('refresh'), loadMore: () => run('more', s.page + 1) };
}

/** Renders a paged list: skeleton, error, empty state, rows and "Load more". */
export function PagedList({ list, renderItem, empty, skeleton }) {
  if (list.loading && !list.items.length) return skeleton || <LoadingList rows={4} card={78} />;
  if (list.error && !list.items.length) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.items.length) return empty || <EmptyState title="Nothing here" message="No items match." />;
  return (
    <View style={{ gap: 10 }}>
      {list.total > list.items.length || list.total > 0 ? (
        <T size={11.5} color={colors.muted}>
          {`Showing ${list.items.length} of ${list.total}`}
        </T>
      ) : null}
      {list.items.map((item, i) => (
        <View key={item._id || i}>{renderItem(item, i)}</View>
      ))}
      {list.hasMore ? <Button title="Load more" variant="alt" small loading={list.loadingMore} onPress={list.loadMore} /> : null}
    </View>
  );
}

/** Search box + filter chips above a list. `search` is applied on submit or after a short pause. */
export function ListFilters({ search, onSearch, placeholder = 'Search', filters, value, onChange }) {
  const [text, setText] = useState(search || '');
  useEffect(() => {
    const t = setTimeout(() => {
      if (text !== (search || '')) onSearch?.(text.trim());
    }, 450);
    return () => clearTimeout(t);
  }, [text, search, onSearch]);
  return (
    <View style={{ gap: 10 }}>
      {onSearch ? <SearchBar value={text} onChangeText={setText} placeholder={placeholder} onSubmit={() => onSearch(text.trim())} /> : null}
      {filters ? <Chips options={filters} value={value} onChange={onChange} /> : null}
    </View>
  );
}

/** White card with rows (a list item or a detail block). */
export function PCard({ children, onPress, style, testID }) {
  const body = <View style={[styles.card, style]}>{children}</View>;
  return onPress ? (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && { opacity: 0.9 }} testID={testID}>
      {body}
    </Pressable>
  ) : (
    <View testID={testID}>{body}</View>
  );
}

/** Title line of a list card: title, optional right badge/value, subtitle lines. */
export function CardHead({ title, right, lines = [], chevron }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T weight="bold" size={14} color={colors.navy} numberOfLines={2}>
          {title}
        </T>
        {lines.filter(Boolean).map((l, i) => (
          <T key={i} size={12} color={colors.muted} numberOfLines={2}>
            {l}
          </T>
        ))}
      </View>
      {right}
      {chevron ? <Ionicons name="chevron-forward" size={16} color={colors.subtle} style={{ marginTop: 2 }} /> : null}
    </View>
  );
}

/** Label / value rows inside a detail card. `rows` = [[label, value], …]; empty values are skipped. */
export function KVBlock({ title, rows, children }) {
  const shown = (rows || []).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return (
    <PCard>
      {title ? (
        <T weight="bold" size={14} color={colors.navy} style={{ marginBottom: 2 }}>
          {title}
        </T>
      ) : null}
      {shown.map(([k, v]) => (
        <KeyValue key={k} label={k} value={typeof v === 'number' ? String(v) : v} />
      ))}
      {children}
    </PCard>
  );
}

/**
 * Write actions on Partner screens: busy state, success toast, the error shown as a toast, and a 403 (permission
 * changed by the owner) refreshes the partner's permissions so buttons disappear.
 */
export function usePartnerAction(fn, { success, onDone } = {}) {
  const toast = useToast();
  const { refreshProfile } = useAuth();
  return useAction(
    useCallback(
      async (...args) => {
        try {
          const r = await fn(...args);
          if (success) toast.success(typeof success === 'function' ? success(r) : success);
          await onDone?.(r);
          return r;
        } catch (err) {
          if (err?.code === 'PERMISSION_DENIED' || err?.code === 'OWNER_ONLY') {
            refreshProfile().catch(() => {});
            toast.error(err.code === 'OWNER_ONLY' ? 'Only the platform owner can do this.' : NO_ACCESS);
          } else toast.error(err?.message || 'Something went wrong. Please try again.');
          return undefined;
        }
      },
      [fn, success, onDone, toast, refreshProfile],
    ),
  );
}

/** Asks "Are you sure?" then runs the action. */
export async function confirmThen(opts, run) {
  if (await confirm({ confirmText: 'Confirm', ...opts })) return run();
  return undefined;
}

/**
 * Bottom sheet asking for text (a reason, a note, a reference). `min` = minimum length; resolves through onSubmit.
 * Use: const [ask, sheet] = useTextPrompt(); … ask({ title, label, min, confirmText }).then((text) => …); render {sheet}.
 */
export function useTextPrompt() {
  const [state, setState] = useState(null);
  const ask = useCallback((opts) => new Promise((resolve) => setState({ ...opts, resolve })), []);
  const close = (value) => {
    state?.resolve(value);
    setState(null);
  };
  const sheet = state ? <TextPromptSheet {...state} onClose={() => close(null)} onSubmit={(v) => close(v)} /> : null;
  return [ask, sheet];
}

function TextPromptSheet({ title, message, label = 'Reason', placeholder, min = 3, max = 500, confirmText = 'Submit', destructive, multiline = true, keyboardType, initial = '', onClose, onSubmit }) {
  const insets = useSafeAreaInsets();
  const [text, setText] = useState(initial);
  const [error, setError] = useState(null);
  const submit = () => {
    const v = text.trim();
    if (v.length < min) return setError(min > 1 ? `Enter at least ${min} characters` : 'This is required');
    onSubmit(v);
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]} accessibilityViewIsModal testID="partner-prompt">
          <T weight="extrabold" size={16} color={colors.navy}>
            {title}
          </T>
          {message ? (
            <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
              {message}
            </T>
          ) : null}
          <Field label={label} value={text} onChangeText={(v) => (setText(v), setError(null))} placeholder={placeholder} multiline={multiline} maxLength={max} error={error} keyboardType={keyboardType} autoFocus testID="partner-prompt-input" />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Cancel" variant="alt" onPress={onClose} style={{ flex: 1 }} />
            <Button title={confirmText} variant={destructive ? 'danger' : 'brand'} onPress={submit} style={{ flex: 1.3 }} testID="partner-prompt-submit" />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Row of action buttons under a detail; renders nothing when empty. */
export function ActionRow({ children }) {
  const items = (Array.isArray(children) ? children : [children]).flat().filter(Boolean);
  if (!items.length) return null;
  // Small buttons are 40 px; the row lifts every action to the 44 px touch target.
  return <View style={styles.actions}>{items.map((el) => (isValidElement(el) ? cloneElement(el, { style: [{ minHeight: 44 }, el.props.style] }) : el))}</View>;
}

/** "View only" note under a list or detail when the partner has view but not manage. */
export function ViewOnlyNote({ area, what = 'make changes here' }) {
  const { canManage } = useAuth();
  if (canManage(area)) return null;
  return (
    <View style={styles.note}>
      <Ionicons name="eye-outline" size={16} color={colors.hintText} />
      <T size={12} color={colors.hintText} style={{ flex: 1 }}>{`View only — to ${what}, the platform owner has to give you “manage” for this area.`}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.hint, borderRadius: 12, padding: 10 },
});
