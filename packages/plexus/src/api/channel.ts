import type { ChannelMessage, Message, Received, RequestOptions, SendOptions } from "./handles.js";
import type { HandleOptions, HandlerChecks, Mesh, Recipient, Registration } from "./Mesh.js";
import { PlexusValidationError, type StandardSchema, validate } from "./schema.js";
import {
  derive,
  type MessageError,
  type MessageObserver,
  type MessageSubscription,
  type Report,
  reshape,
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

/** Options d'envoi par défaut d'un canal (`x.channel(C, defaults)`), remplacées par appel. */
export type ChannelDefaults = RequestOptions;

/** S'abonner aux messages d'une portée : une fonction ou un observateur. */
export interface Subscribe<T> {
  subscribe(next: (message: T) => void): MessageSubscription<T>;
  subscribe(observer: MessageObserver<T>): MessageSubscription<T>;
}

/**
 * La forme `message` sur `mesh` : envoyer, diffuser, s'abonner. `subscribe` reçoit les messages
 * au corps validé ; `.catch`, ceux que le schéma refuse (`invalid`), ceux passés par un nœud à
 * éviter (`crossed`) et ceux abandonnés (`dropped`).
 */
export interface MessageMethods<M> extends Subscribe<ChannelMessage<M>> {
  send(to: Recipient, body: M, options?: SendOptions): Promise<void>;
  broadcast(body: M, options?: SendOptions): Promise<number>;
}

/** Traite une requête d'un canal : la valeur retournée répond, après validation. */
export type ChannelHandler<Q, R> = (request: ChannelMessage<Q>) => R | Promise<R>;

/** La forme `request` sur `mesh` : demander, répondre. */
export interface RequestMethods<Q, R> {
  /** La réponse est validée à l'arrivée : refusée, `PlexusValidationError`. */
  request(to: Recipient, body: Q, options?: RequestOptions): Promise<R>;
  /**
   * Répond aux requêtes de ce canal. Un corps refusé fait échouer la requête (`INVALID`) et
   * arrive dans `.catch` (`invalid`) ; une réponse refusée, ou une exception du handler, la fait
   * échouer et arrive dans `.catch` (`handler`).
   */
  handle(
    handler: ChannelHandler<Q, R>,
    options?: HandleOptions,
  ): MessageSubscription<ChannelMessage<Q>>;
}

/** Les formes d'un canal dont le destinataire est fixé (un pair, un utilisateur). */
export interface PinnedMessageMethods<M, T> extends Subscribe<T> {
  send(body: M, options?: SendOptions): Promise<void>;
}

/** `T` : la requête reçue, à la forme de la portée. */
export interface PinnedRequestMethods<Q, R, T = Received<Q>> {
  /** La réponse est validée à l'arrivée : refusée, `PlexusValidationError`. */
  request(body: Q, options?: RequestOptions): Promise<R>;
  /**
   * Répond aux requêtes de ce canal venues de ce pair : passe avant le handler du canal pour tous
   * (`mesh.channel(C).handle`). Mêmes contrôles que lui.
   */
  handle(handler: (request: T) => R | Promise<R>): MessageSubscription<T>;
}

type Open<X, Methods> = [X] extends [never] ? unknown : Methods;

/** Un canal sur `mesh` : le type est fixé ; seules ses formes ouvertes ont des méthodes. */
export type Channel<M = never, Q = never, R = unknown> = { readonly name: string } & Open<
  M,
  MessageMethods<M>
> &
  Open<Q, RequestMethods<Q, R>>;

/**
 * Un canal avec un pair (`peer.channel(C)`) : nœud et type fixés, les messages reçus n'ont ni
 * `from` ni `type`. Pas de `broadcast` : il irait à tout le maillage.
 */
export type PeerChannel<M = never, Q = never, R = unknown> = { readonly name: string } & Open<
  M,
  PinnedMessageMethods<M, Received<M>>
> &
  Open<Q, PinnedRequestMethods<Q, R, Received<Q>>>;

/**
 * Un canal avec un utilisateur (`user.channel(C)`) : `send` écrit à chacun de ses nœuds,
 * `request` prend la première réponse ; `from` dit lequel de ses nœuds a écrit.
 */
export type UserChannel<M = never, Q = never, R = unknown> = { readonly name: string } & Open<
  M,
  PinnedMessageMethods<M, ChannelMessage<M>>
> &
  Open<Q, PinnedRequestMethods<Q, R, ChannelMessage<Q>>>;

/** Les contrats, une fois leurs types effacés : ce que manipulent les portées. */
type AnyContract = ChannelContract<unknown, unknown, unknown>;

/** Ce qu'une portée sait faire sans le type : la source de ses messages et leurs destinataires. */
interface ChannelTarget {
  /** Les messages (au format de `mesh`) de la portée, avant filtre sur le type. */
  source(observer: MessageObserver<Message>): MessageSubscription<Message>;
  /** Le message reçu, à la forme de la portée. */
  shape(message: Message): unknown;
}

/** S'abonner aux messages d'un canal : filtre sur le nom, validation, forme de la portée. */
function subscribeChannel(
  contract: AnyContract,
  target: ChannelTarget,
  report: Report,
  arg: ((message: unknown) => void) | MessageObserver<unknown>,
): MessageSubscription<unknown> {
  const { name } = contract;
  const schema = contract.schemas.message;
  return derive<Message, unknown>(
    (observer) => target.source(observer),
    arg,
    report,
    (scope) => ({
      next: (message) => {
        if (message.type !== name) return;
        const checked = schema ? withBody(message, validate(schema, message.body)) : message;
        Promise.resolve(checked).then(
          (valid) => {
            const shaped = target.shape(valid);
            scope.next(shaped);
            if (valid.route.crossed.length > 0) {
              scope.fail({ kind: "crossed", message: shaped, crossed: valid.route.crossed });
            }
          },
          (error) => {
            report(`channel ${name}`, error);
            if (error instanceof PlexusValidationError) {
              scope.fail({ kind: "invalid", message: target.shape(message), issues: error.issues });
            }
          },
        );
      },
      error: (error) => {
        // Les `crossed` sont signalés après validation ; un `dropped` n'a pas d'émetteur vérifié.
        if (error.kind === "dropped" && error.type === name) scope.fail(error);
      },
    }),
  );
}

/** Les contrôles d'un handler de canal : sa requête avant, sa réponse après. */
function channelChecks(contract: AnyContract): HandlerChecks {
  const { request, response } = contract.schemas;
  return {
    ...(request && { parse: (message) => withBody(message, validate(request, message.body)) }),
    ...(response && { check: (value) => validate(response, value) }),
  };
}

async function validated(contract: AnyContract, response: Promise<unknown>): Promise<unknown> {
  const schema = contract.schemas.response;
  return schema ? validate(schema, await response) : response;
}

/**
 * Un canal sur `mesh`. Sur le réseau, rien ne change : `stamps.type` vaut le nom du contrat. Ce
 * qui arrive est validé par ses schémas ; ce qui part ne l'est pas (le typage suffit), sauf la
 * réponse d'un handler, validée avant de partir.
 * @internal
 */
export class MeshChannel {
  readonly name: string;
  private readonly target: ChannelTarget;

  constructor(
    private readonly mesh: Mesh,
    private readonly contract: AnyContract,
    private readonly defaults: ChannelDefaults,
    private readonly report: Report,
  ) {
    this.name = contract.name;
    this.target = {
      source: (observer) => mesh.subscribe(observer),
      shape: ({ from, body, route }) => ({ from, body, route }),
    };
  }

  send(to: Recipient, body: unknown, options?: SendOptions): Promise<void> {
    return this.mesh.send(to, this.name, body, { ...this.defaults, ...options });
  }

  broadcast(body: unknown, options?: SendOptions): Promise<number> {
    return this.mesh.broadcast(this.name, body, { ...this.defaults, ...options });
  }

  request(to: Recipient, body: unknown, options?: RequestOptions): Promise<unknown> {
    const options_ = { ...this.defaults, ...options };
    return validated(this.contract, this.mesh.request(to, this.name, body, options_));
  }

  handle(
    handler: ChannelHandler<unknown, unknown>,
    options?: HandleOptions,
  ): MessageSubscription<unknown> {
    return this.mesh.register(this.name, handler, options ?? {}, {
      checks: channelChecks(this.contract),
      shape: this.target.shape,
    });
  }

  subscribe(
    arg: ((message: unknown) => void) | MessageObserver<unknown>,
  ): MessageSubscription<unknown> {
    return subscribeChannel(this.contract, this.target, this.report, arg);
  }
}

/** Ce qu'un canal au destinataire fixé demande à sa poignée (pair ou utilisateur). */
export interface PinnedTarget extends ChannelTarget {
  send(type: string, body: unknown, options: SendOptions): Promise<void>;
  request(type: string, body: unknown, options: RequestOptions): Promise<unknown>;
  /** Enregistre un handler pour ce pair (sa portée est fixée par la poignée). */
  handle(
    type: string,
    handler: (message: never) => unknown,
    registration: Registration,
  ): MessageSubscription<unknown>;
}

/**
 * Un canal dont le destinataire est fixé : un pair (`peer.channel`) ou un utilisateur
 * (`user.channel`). Mêmes règles de validation que sur `mesh`.
 * @internal
 */
export class PinnedChannel {
  readonly name: string;

  constructor(
    private readonly target: PinnedTarget,
    private readonly contract: AnyContract,
    private readonly defaults: ChannelDefaults,
    private readonly report: Report,
  ) {
    this.name = contract.name;
  }

  send(body: unknown, options?: SendOptions): Promise<void> {
    return this.target.send(this.name, body, { ...this.defaults, ...options });
  }

  request(body: unknown, options?: RequestOptions): Promise<unknown> {
    const options_ = { ...this.defaults, ...options };
    return validated(this.contract, this.target.request(this.name, body, options_));
  }

  handle(handler: (request: never) => unknown): MessageSubscription<unknown> {
    return this.target.handle(this.name, handler, {
      checks: channelChecks(this.contract),
      shape: this.target.shape,
    });
  }

  subscribe(
    arg: ((message: unknown) => void) | MessageObserver<unknown>,
  ): MessageSubscription<unknown> {
    return subscribeChannel(this.contract, this.target, this.report, arg);
  }
}

/** Une portée sans type, au destinataire fixé : ses messages, à sa forme. */
export function subscribeShaped<T>(
  target: ChannelTarget,
  report: Report,
  arg: ((message: T) => void) | MessageObserver<T>,
): MessageSubscription<T> {
  const shape = (message: Message) => target.shape(message) as T;
  return derive<Message, T>(
    (observer) => target.source(observer),
    arg,
    report,
    (scope) => ({
      next: (message) => scope.next(shape(message)),
      error: (error) => scope.fail(reshape(error, shape)),
    }),
  );
}

async function withBody(message: Message, body: Promise<unknown>): Promise<Message> {
  return { ...message, body: await body };
}

/** `crossed` si le message est passé par des nœuds que son émetteur demandait d'éviter. */
export function crossedError<M extends { route: Message["route"] }>(
  message: M,
): MessageError<M> | undefined {
  const { crossed } = message.route;
  return crossed.length > 0 ? { kind: "crossed", message, crossed } : undefined;
}
