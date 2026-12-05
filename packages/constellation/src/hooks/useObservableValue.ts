import type { ReadonlyObservableValue } from "@efficimo/plexus";
import { useCallback, useSyncExternalStore } from "react";

/** Valeur courante d'une valeur réactive Plexus, re-rendue à chaque changement. */
export function useObservableValue<T>(observable: ReadonlyObservableValue<T>): T {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscription = observable.subscribe(() => onChange());
      return () => subscription.unsubscribe();
    },
    [observable],
  );
  const getSnapshot = useCallback(() => observable.getValue(), [observable]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
