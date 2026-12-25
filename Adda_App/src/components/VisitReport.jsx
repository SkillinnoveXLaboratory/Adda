import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button, Field, Hint, T } from './ui';
import { PCard } from './PartnerKit';
import { currentFix, placeName } from '../lib/location';
import { distanceM, FAR_M, formatDistance, OUTCOMES, STALE_MS } from '../lib/visits';
import { timeAgo } from '../lib/format';
import { colors } from '../theme';

/**
 * Visit report (skills/partner-visits): "Use my current location" (precise GPS — never a searched address), what
 * happened (outcome chips) and a note. Controlled: value = { fix, outcome, note }, onChange(patch). `planned` = the
 * spot the admin pinned (shows how far away the partner is). `errors` = { location, outcome, note }.
 */
export function VisitReport({ value, onChange, planned, errors = {}, disabled }) {
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState(null);
  const { fix, outcome, note } = value;
  const away = fix && planned ? distanceM(fix, planned) : null;

  const locate = async () => {
    if (locating) return;
    setLocating(true);
    setGpsError(null);
    try {
      const p = await currentFix();
      const at = Date.now();
      onChange({ fix: { ...p, at } });
      const name = await placeName(p.lat, p.lng);
      if (name) onChange({ fix: { ...p, at, label: name.slice(0, 200) } });
    } catch (err) {
      setGpsError(err?.message || 'Could not get your location.');
    } finally {
      setLocating(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <PCard testID="visit-location">
        <T weight="bold" size={14} color={colors.navy}>
          Where you are
        </T>
        {fix ? (
          <View style={styles.fix}>
            <Ionicons name="location" size={20} color={colors.goldDark} />
            <View style={{ flex: 1, gap: 2 }}>
              <T weight="semibold" size={13} color={colors.text} numberOfLines={3}>
                {fix.label || 'Current location'}
              </T>
              <T size={11.5} color={colors.muted}>
                {`${fix.lat.toFixed(6)}, ${fix.lng.toFixed(6)}${fix.accuracyM !== undefined ? ` · ± ${formatDistance(fix.accuracyM)}` : ''} · ${timeAgo(new Date(fix.at))}`}
              </T>
            </View>
          </View>
        ) : (
          <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
            The visit is saved with your phone’s location at the society. Tap the button when you are there (it is taken again if it is more than 5 minutes old when you save).
          </T>
        )}
        <Button title={locating ? 'Finding you…' : fix ? 'Update my location' : 'Use my current location'} icon="locate" variant={fix ? 'alt' : 'brand'} small={Boolean(fix)} loading={locating} disabled={disabled} onPress={locate} testID="visit-locate" />
        {gpsError ? (
          <T size={12} color={colors.danger} accessibilityLiveRegion="polite" testID="visit-gps-error">
            {gpsError}
          </T>
        ) : errors.location ? (
          <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
            {errors.location}
          </T>
        ) : null}
        {away !== null ? (
          <Hint tone={away > FAR_M ? 'amber' : 'green'} icon={away > FAR_M ? 'warning-outline' : 'checkmark-circle-outline'}>
            {away > FAR_M ? `You are ${formatDistance(away)} from the planned spot. You can still save — the admin will see the distance.` : `You are ${formatDistance(away)} from the planned spot.`}
          </Hint>
        ) : null}
      </PCard>

      <PCard testID="visit-outcome">
        <T weight="bold" size={14} color={colors.navy}>
          What happened?
        </T>
        <View style={styles.outcomes} accessibilityRole="radiogroup" accessibilityLabel="What happened">
          {OUTCOMES.map((o) => {
            const on = outcome === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => !disabled && onChange({ outcome: o.value })}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, disabled }}
                accessibilityLabel={o.label}
                style={({ pressed }) => [styles.outcome, on && styles.outcomeOn, pressed && { opacity: 0.85 }]}
                testID={`visit-outcome-${o.value}`}
              >
                <Ionicons name={o.icon} size={17} color={on ? colors.navy : colors.muted} />
                <T weight={on ? 'bold' : 'semibold'} size={12.5} color={on ? colors.navy : colors.text} style={{ flexShrink: 1 }}>
                  {o.label}
                </T>
              </Pressable>
            );
          })}
        </View>
        {errors.outcome ? (
          <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
            {errors.outcome}
          </T>
        ) : null}
        <Field
          label={outcome === 'other' ? 'Note' : 'Note (optional)'}
          value={note}
          onChangeText={(t) => onChange({ note: t })}
          multiline
          maxLength={1000}
          placeholder="e.g. Secretary is not interested right now"
          hint={`${(note || '').length}/1000 · The admin sees this note.`}
          error={errors.note}
          editable={!disabled}
          testID="visit-note"
        />
      </PCard>
    </View>
  );
}

const styles = StyleSheet.create({
  fix: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: colors.bg, borderRadius: 12, padding: 10 },
  outcomes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  outcome: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white, flexGrow: 1, flexBasis: '46%' },
  outcomeOn: { borderColor: colors.gold, backgroundColor: colors.goldLight },
});

/** The fix to save: a fix older than 5 minutes is taken again (the label is kept only if the phone barely moved). */
export async function freshFix(fix) {
  if (!fix || Date.now() - fix.at <= STALE_MS) return fix;
  const p = await currentFix();
  return { ...p, at: Date.now(), ...(fix.label && distanceM(p, fix) < 100 ? { label: fix.label } : {}) };
}
