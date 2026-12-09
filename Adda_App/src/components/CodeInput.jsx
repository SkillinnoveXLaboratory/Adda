import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { colors } from '../theme';
import { T } from './Text';

/**
 * Six boxes for an email / delivery code. One real TextInput sits on top (transparent), so paste and the
 * keyboard's one-time-code suggestion work; the boxes only draw the digits. Digits only, max 6.
 */
export function CodeInput({ value, onChange, error, autoFocus = true, onComplete, label = 'Code', testID }) {
  const ref = useRef(null);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (autoFocus) setTimeout(() => ref.current?.focus(), 250);
  }, [autoFocus]);
  const digits = String(value || '').split('');
  return (
    <View style={{ gap: 8 }}>
      <Pressable onPress={() => ref.current?.focus()} accessibilityRole="none" style={styles.row}>
        {Array.from({ length: 6 }).map((_, i) => {
          const active = focused && i === Math.min(digits.length, 5);
          return (
            <View key={i} style={[styles.box, digits[i] && styles.filled, active && styles.active, error && styles.err]}>
              <T weight="extrabold" size={22} color={colors.navy}>
                {digits[i] || ''}
              </T>
            </View>
          );
        })}
        <TextInput
          ref={ref}
          value={value}
          onChangeText={(t) => {
            const v = t.replace(/\D/g, '').slice(0, 6);
            onChange(v);
            if (v.length === 6) onComplete?.(v);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          keyboardType="number-pad"
          inputMode="numeric"
          maxLength={6}
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          accessibilityLabel={`${label}, 6 digits`}
          caretHidden
          style={styles.hidden}
          testID={testID}
        />
      </Pressable>
      {error ? (
        <T size={12} color={colors.danger} accessibilityLiveRegion="polite">
          {error}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  box: { flex: 1, maxWidth: 54, height: 56, borderRadius: 12, borderWidth: 1.5, borderColor: '#cbd5e1', backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  filled: { borderColor: colors.navy },
  active: { borderColor: colors.gold, borderWidth: 2 },
  err: { borderColor: colors.danger },
  hidden: { ...StyleSheet.absoluteFillObject, opacity: 0.02, color: 'transparent', fontSize: 16 },
});
