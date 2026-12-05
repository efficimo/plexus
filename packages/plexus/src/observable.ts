import type { SubscriptionInterface } from "@efficimo/observable";

/** Flux d'événements en lecture seule : les consommateurs s'abonnent mais ne peuvent pas émettre. */
export interface ReadonlyObservable<T> {
  subscribe(subscriber: (value: T) => void): SubscriptionInterface;
}

/** Valeur réactive en lecture seule. `subscribe` émet immédiatement la valeur courante. */
export interface ReadonlyObservableValue<T> extends ReadonlyObservable<T> {
  getValue(): T;
}
