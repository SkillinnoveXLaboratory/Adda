import { useEffect, useState } from 'react';

/** Countdown in whole seconds that stops at 0. Returns [left, setLeft] — call setLeft(n) to start again. */
export function useCountdown(initial) {
  const [left, setLeft] = useState(initial);
  useEffect(() => {
    if (left <= 0) return undefined;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return [left, setLeft];
}
