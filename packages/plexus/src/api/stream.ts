import type { SubscriptionInterface } from "@efficimo/observable";
import type { DropReason } from "../types.js";
import type { Message } from "./handles.js";

/**
 * Ce qui peut arriver à un message, en dehors de sa livraison normale :
 * - `invalid` : corps refusé par le schéma du canal (émetteur vérifié, corps tel que reçu) ;
 * - `handler` : le handler d'une requête a levé (l'appelant reçoit l'échec) ;
 * - `crossed` : le message a traversé des nœuds que son émetteur demandait d'éviter — il est
 *   livré quand même ;
 * - `dropped` : abandonné par ce nœud avant livraison (signature, déchiffrement, doublon…). Rien
 *   n'en est vérifié : `claimedFrom` est ce que le message prétend, pas un `Peer`.
 */
export type MessageError<T = unknown> =
  | {
      kind: "invalid";
      message: Message<unknown>;
      issues: ReadonlyArray<{ readonly message: string }>;
    }
  | { kind: "handler"; message: Message<T>; error: unknown }
  | { kind: "crossed"; message: Message<T>; crossed: string[] }
  | { kind: "dropped"; type: string; claimedFrom: string; reason: DropReason };

/** Forme « Observable » de `subscribe` : chaque membre est facultatif. */
export interface MessageObserver<T = unknown> {
  next?(message: Message<T>): void;
  error?(error: MessageError<T>): void;
  complete?(): void;
}

/**
 * Un abonnement à des messages. `catch` reçoit chaque erreur de message sans arrêter le flux ;
 * `finally` est appelé une fois, quand l'abonnement s'arrête (`unsubscribe`, `mesh.close`). Pas de
 * `then` : ce n'est pas une promesse, `await` ne l'attend pas.
 */
export interface MessageSubscription<T = unknown> extends SubscriptionInterface {
  catch(handler: (error: MessageError<T>) => void): this;
  finally(handler: () => void): this;
}

/** Un flux de messages : `subscribe(…).catch(…).finally(…)`. */
export interface MessageStream<T = unknown> {
  subscribe(next: (message: Message<T>) => void): MessageSubscription<T>;
  subscribe(observer: MessageObserver<T>): MessageSubscription<T>;
}

export type Report = (context: string, error: unknown) => void;

/** Un abonnement vivant : remet messages et erreurs à ses handlers, et s'arrête une fois. */
export class Subscription<T = unknown> implements MessageSubscription<T> {
  private readonly nexts: ((message: Message<T>) => void)[] = [];
  private readonly catches: ((error: MessageError<T>) => void)[] = [];
  private readonly finals: (() => void)[] = [];
  private ended = false;

  constructor(
    observer: MessageObserver<T>,
    private readonly detach: () => void,
    private readonly report: Report,
  ) {
    if (observer.next) this.nexts.push(observer.next.bind(observer));
    if (observer.error) this.catches.push(observer.error.bind(observer));
    if (observer.complete) this.finals.push(observer.complete.bind(observer));
  }

  get closed(): boolean {
    return this.ended;
  }

  catch(handler: (error: MessageError<T>) => void): this {
    if (!this.ended) this.catches.push(handler);
    return this;
  }

  finally(handler: () => void): this {
    // Déjà arrêté : appelé tout de suite, pour ne jamais être oublié.
    if (this.ended) this.call(handler, undefined);
    else this.finals.push(handler);
    return this;
  }

  unsubscribe(): void {
    if (this.ended) return;
    this.ended = true;
    this.detach();
    for (const handler of this.finals.splice(0)) this.call(handler, undefined);
    this.nexts.length = 0;
    this.catches.length = 0;
  }

  /** Remet un message, sauf si l'abonnement est arrêté. */
  next(message: Message<T>): void {
    if (this.ended) return;
    for (const handler of this.nexts) this.call(handler, message);
  }

  fail(error: MessageError<T>): void {
    if (this.ended) return;
    for (const handler of this.catches) this.call(handler, error);
  }

  private call<V>(handler: (value: V) => void, value: V): void {
    try {
      handler(value);
    } catch (error) {
      this.report("message subscriber", error);
    }
  }
}

export function observerOf<T>(
  arg: ((message: Message<T>) => void) | MessageObserver<T>,
): MessageObserver<T> {
  return typeof arg === "function" ? { next: arg } : arg;
}

/** Source d'un flux : émet messages et erreurs à ses abonnés, et les arrête tous à la fin. */
export class MessageFeed<T = unknown> implements MessageStream<T> {
  private readonly subscriptions = new Set<Subscription<T>>();
  private ended = false;

  constructor(private readonly report: Report) {}

  subscribe(arg: ((message: Message<T>) => void) | MessageObserver<T>): MessageSubscription<T> {
    const subscription: Subscription<T> = new Subscription(
      observerOf(arg),
      () => this.subscriptions.delete(subscription),
      this.report,
    );
    if (this.ended) subscription.unsubscribe();
    else this.subscriptions.add(subscription);
    return subscription;
  }

  next(message: Message<T>): void {
    for (const subscription of [...this.subscriptions]) subscription.next(message);
  }

  fail(error: MessageError<T>): void {
    for (const subscription of [...this.subscriptions]) subscription.fail(error);
  }

  /** Arrête tous les abonnements, et ceux à venir : `finally` est appelé pour chacun. */
  complete(): void {
    this.ended = true;
    for (const subscription of [...this.subscriptions]) subscription.unsubscribe();
  }
}
