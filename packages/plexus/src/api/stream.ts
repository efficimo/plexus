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
export type MessageError<M = Message> =
  | {
      kind: "invalid";
      message: Unchecked<M>;
      issues: ReadonlyArray<{ readonly message: string }>;
    }
  | { kind: "handler"; message: M; error: unknown }
  | { kind: "crossed"; message: M; crossed: string[] }
  | { kind: "dropped"; type: string; claimedFrom: string; reason: DropReason };

/** Un message tel que reçu, avant que le schéma de son canal ne valide son corps. */
export type Unchecked<M> = M extends { body: unknown } ? Omit<M, "body"> & { body: unknown } : M;

/**
 * Forme « Observable » de `subscribe` : chaque membre est facultatif. `M` : le message reçu, dont
 * la forme dépend de la portée (`Message` pour `mesh`, sans `from` pour un pair…).
 */
export interface MessageObserver<M = Message> {
  next?(message: M): void;
  error?(error: MessageError<M>): void;
  complete?(): void;
}

/**
 * Un abonnement à des messages. `catch` reçoit chaque erreur de message sans arrêter le flux ;
 * `finally` est appelé une fois, quand l'abonnement s'arrête (`unsubscribe`, `mesh.close`). Pas de
 * `then` : ce n'est pas une promesse, `await` ne l'attend pas.
 */
export interface MessageSubscription<M = Message> extends SubscriptionInterface {
  catch(handler: (error: MessageError<M>) => void): this;
  finally(handler: () => void): this;
}

/** Un flux de messages : `subscribe(…).catch(…).finally(…)`. */
export interface MessageStream<M = Message> {
  subscribe(next: (message: M) => void): MessageSubscription<M>;
  subscribe(observer: MessageObserver<M>): MessageSubscription<M>;
}

export type Report = (context: string, error: unknown) => void;

/** Un abonnement vivant : remet messages et erreurs à ses handlers, et s'arrête une fois. */
export class Subscription<M = Message> implements MessageSubscription<M> {
  private readonly nexts: ((message: M) => void)[] = [];
  private readonly catches: ((error: MessageError<M>) => void)[] = [];
  private readonly finals: (() => void)[] = [];
  private ended = false;

  constructor(
    observer: MessageObserver<M>,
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

  catch(handler: (error: MessageError<M>) => void): this {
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
  next(message: M): void {
    if (this.ended) return;
    for (const handler of this.nexts) this.call(handler, message);
  }

  fail(error: MessageError<M>): void {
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

export function observerOf<M>(
  arg: ((message: M) => void) | MessageObserver<M>,
): MessageObserver<M> {
  return typeof arg === "function" ? { next: arg } : arg;
}

/** Source d'un flux : émet messages et erreurs à ses abonnés, et les arrête tous à la fin. */
export class MessageFeed<M = Message> implements MessageStream<M> {
  private readonly subscriptions = new Set<Subscription<M>>();
  private ended = false;

  constructor(private readonly report: Report) {}

  subscribe(arg: ((message: M) => void) | MessageObserver<M>): MessageSubscription<M> {
    const subscription: Subscription<M> = new Subscription(
      observerOf(arg),
      () => this.subscriptions.delete(subscription),
      this.report,
    );
    if (this.ended) subscription.unsubscribe();
    else this.subscriptions.add(subscription);
    return subscription;
  }

  next(message: M): void {
    for (const subscription of [...this.subscriptions]) subscription.next(message);
  }

  fail(error: MessageError<M>): void {
    for (const subscription of [...this.subscriptions]) subscription.fail(error);
  }

  /** Arrête tous les abonnements, et ceux à venir : `finally` est appelé pour chacun. */
  complete(): void {
    this.ended = true;
    for (const subscription of [...this.subscriptions]) subscription.unsubscribe();
  }
}

/**
 * Une portée dérivée d'un flux : `setup` reçoit l'abonnement de la portée et rend l'observateur à
 * brancher sur la source (filtre, forme, validation). La portée s'arrête avec la source.
 */
export function derive<A, B>(
  source: (observer: MessageObserver<A>) => MessageSubscription<A>,
  arg: ((message: B) => void) | MessageObserver<B>,
  report: Report,
  setup: (scope: Subscription<B>) => Omit<MessageObserver<A>, "complete">,
): MessageSubscription<B> {
  let upstream: MessageSubscription<A> | undefined;
  const scope: Subscription<B> = new Subscription(
    observerOf(arg),
    () => upstream?.unsubscribe(),
    report,
  );
  upstream = source({ ...setup(scope), complete: () => scope.unsubscribe() });
  // Source déjà terminée : `complete` est passé avant que `upstream` soit connu.
  if (scope.closed) upstream.unsubscribe();
  return scope;
}

/** La même erreur, son message mis à la forme de la portée. */
export function reshape<A, B>(error: MessageError<A>, shape: (message: A) => B): MessageError<B> {
  if (error.kind === "dropped") return error;
  if (error.kind === "invalid") {
    return { ...error, message: shape(error.message as A) as Unchecked<B> };
  }
  return { ...error, message: shape(error.message) };
}
