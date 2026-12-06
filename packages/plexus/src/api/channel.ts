import type { Message, RequestOptions, SendOptions } from "./handles.js";
import type { HandleOptions, Mesh, Recipient, RequestHandler } from "./Mesh.js";
import { PlexusValidationError, type StandardSchema, validate } from "./schema.js";
import {
  type MessageError,
  type MessageObserver,
  type MessageSubscription,
  observerOf,
  type Report,
  Subscription,
} from "./stream.js";

/**
 * Le contrat d'un canal : son nom (le type sur le réseau) et, pour chaque forme d'échange, un
 * schéma facultatif. Il se déclare une fois (`defineChannel`) et se partage entre les deux côtés.
 * `M` : corps d'un message (`send`, `broadcast`, `subscribe`) ; `Q` : corps d'une requête ; `R` :
 * sa réponse. `never` ferme une forme : ses méthodes disparaissent du canal.
 */
export interface ChannelContract<M = never, Q = never, R = unknown> {
  readonly name: string;
  readonly schemas: {
    readonly message?: StandardSchema<M>;
    readonly request?: StandardSchema<Q>;
    readonly response?: StandardSchema<R>;
  };
}

/** Schémas d'un contrat, tous facultatifs (Standard Schema : Zod, Valibot, ArkType…). */
export interface ChannelSchemas {
  message?: StandardSchema<unknown>;
  request?: StandardSchema<unknown>;
  response?: StandardSchema<unknown>;
}

type Output<S, K extends keyof ChannelSchemas, Absent> = K extends keyof S
  ? NonNullable<S[K]> extends StandardSchema<infer O>
    ? O
    : Absent
  : Absent;

/**
 * Déclare un canal. Avec des schémas, chaque forme est typée par le sien et validée à l'arrivée ;
 * une forme sans schéma est fermée (la réponse sans schéma reste `unknown`). Sans schémas, le
 * typage seul : `defineChannel<Message, Request, Response>(name)`.
 */
export function defineChannel<M = never, Q = never, R = unknown>(
  name: string,
): ChannelContract<M, Q, R>;
export function defineChannel<const S extends ChannelSchemas>(
  name: string,
  schemas: S,
): ChannelContract<
  Output<S, "message", never>,
  Output<S, "request", never>,
  Output<S, "response", unknown>
>;
export function defineChannel(
  name: string,
  schemas: ChannelSchemas = {},
): ChannelContract<unknown, unknown, unknown> {
  if (typeof name !== "string" || name.length === 0) {
    throw new TypeError("A channel needs a non-empty name");
  }
  return Object.freeze({ name, schemas: Object.freeze({ ...schemas }) });
}

/** Options d'envoi par défaut d'un canal (`mesh.channel(C, defaults)`), remplacées par appel. */
export type ChannelDefaults = RequestOptions;

/** Les méthodes de la forme `message` : envoyer, diffuser, s'abonner. */
export interface MessageMethods<M> {
  send(to: Recipient, body: M, options?: SendOptions): Promise<void>;
  broadcast(body: M, options?: SendOptions): Promise<number>;
  /**
   * Les messages de ce canal, au corps validé. `.catch` reçoit ceux que le schéma refuse
   * (`invalid`), ceux passés par un nœud à éviter (`crossed`) et ceux abandonnés (`dropped`).
   */
  subscribe(next: (message: Message<M>) => void): MessageSubscription<M>;
  subscribe(observer: MessageObserver<M>): MessageSubscription<M>;
}

/** Les méthodes de la forme `request` : demander, répondre. */
export interface RequestMethods<Q, R> {
  /** La réponse est validée à l'arrivée : refusée, `PlexusValidationError`. */
  request(to: Recipient, body: Q, options?: RequestOptions): Promise<R>;
  /**
   * Répond aux requêtes de ce canal. Un corps refusé fait échouer la requête (`INVALID`) et
   * arrive dans `.catch` (`invalid`) ; une réponse refusée, ou une exception du handler, la fait
   * échouer et arrive dans `.catch` (`handler`).
   */
  handle(handler: RequestHandler<Q, R>, options?: HandleOptions): MessageSubscription<Q>;
}

/** Un canal ouvert sur un contrat : le type est fixé ; seules ses formes ouvertes ont des méthodes. */
export type Channel<M = never, Q = never, R = unknown> = { readonly name: string } & ([M] extends [
  never,
]
  ? unknown
  : MessageMethods<M>) &
  ([Q] extends [never] ? unknown : RequestMethods<Q, R>);

/**
 * La portée d'un canal sur `mesh`. Sur le réseau, rien ne change : `stamps.type` vaut le nom du
 * contrat. Ce qui arrive est validé par ses schémas ; ce qui part ne l'est pas (le typage suffit),
 * sauf la réponse d'un handler, validée avant de partir.
 * @internal
 */
export class MeshChannel {
  readonly name: string;

  constructor(
    private readonly mesh: Mesh,
    private readonly contract: ChannelContract<unknown, unknown, unknown>,
    private readonly defaults: ChannelDefaults,
    private readonly report: Report,
  ) {
    this.name = contract.name;
  }

  send(to: Recipient, body: unknown, options?: SendOptions): Promise<void> {
    return this.mesh.send(to, this.name, body, { ...this.defaults, ...options });
  }

  broadcast(body: unknown, options?: SendOptions): Promise<number> {
    return this.mesh.broadcast(this.name, body, { ...this.defaults, ...options });
  }

  async request(to: Recipient, body: unknown, options?: RequestOptions): Promise<unknown> {
    const response = await this.mesh.request(to, this.name, body, {
      ...this.defaults,
      ...options,
    });
    const schema = this.contract.schemas.response;
    return schema ? validate(schema, response) : response;
  }

  handle(handler: RequestHandler, options?: HandleOptions): MessageSubscription {
    const { request, response } = this.contract.schemas;
    return this.mesh.register(this.name, handler, options ?? {}, {
      ...(request && { parse: (message) => withBody(message, validate(request, message.body)) }),
      ...(response && { check: (value) => validate(response, value) }),
    });
  }

  subscribe(arg: ((message: Message) => void) | MessageObserver): MessageSubscription {
    const { name, report } = this;
    const schema = this.contract.schemas.message;
    let upstream: MessageSubscription | undefined;
    const subscription: Subscription = new Subscription(
      observerOf(arg),
      () => upstream?.unsubscribe(),
      report,
    );
    upstream = this.mesh.subscribe({
      next: (message) => {
        if (message.type !== name) return;
        const parsed = schema ? withBody(message, validate(schema, message.body)) : message;
        Promise.resolve(parsed).then(
          (valid) => {
            subscription.next(valid);
            const crossed = crossedError(valid);
            if (crossed) subscription.fail(crossed);
          },
          (error) => {
            report(`channel ${name}`, error);
            if (error instanceof PlexusValidationError) {
              subscription.fail({ kind: "invalid", message, issues: error.issues });
            }
          },
        );
      },
      error: (error) => {
        if (error.kind === "dropped" && error.type === name) subscription.fail(error);
      },
      complete: () => subscription.unsubscribe(),
    });
    // Flux déjà terminé : `complete` est passé avant que `upstream` soit connu.
    if (subscription.closed) upstream.unsubscribe();
    return subscription;
  }
}

async function withBody(message: Message, body: Promise<unknown>): Promise<Message> {
  return { ...message, body: await body };
}

/** `crossed` si le message est passé par des nœuds que son émetteur demandait d'éviter. */
export function crossedError<T>(message: Message<T>): MessageError<T> | undefined {
  const { crossed } = message.route;
  return crossed.length > 0 ? { kind: "crossed", message, crossed } : undefined;
}
