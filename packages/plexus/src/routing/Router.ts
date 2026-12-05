import type * as z from "zod/mini";
import type { RouteOfferSchema } from "../wire.js";
import type { RouteAdvert } from "./advert.js";

/** Route connue vers une destination. */
export interface RouteEntry {
  advert: RouteAdvert;
  nextHop: string;
  /** Nombre de sauts jusqu'à la destination (1 = voisin direct). */
  distance: number;
  /** Instant local du dernier rafraîchissement par une annonce plus récente. */
  updatedAt: number;
}

/** Route telle qu'un voisin l'annonce : distance depuis lui (0 = lui-même). */
export type RouteOffer = z.infer<typeof RouteOfferSchema>;

export interface RouterOptions {
  /** Distance considérée comme infinie (défaut : 16). */
  maxHops?: number;
  now?: () => number;
}

/**
 * Table de routage à vecteur de distances, règles DSDV : une annonce plus récente (numéro de
 * séquence signé par la destination) l'emporte ; à numéro égal, la distance la plus courte.
 * Les annonces doivent avoir été vérifiées avant d'arriver ici.
 */
export class Router {
  private readonly table = new Map<string, RouteEntry>();
  /**
   * Numéro de séquence des routes perdues. Une annonce de même numéro, encore en circulation
   * chez les voisins, décrit un chemin qui n'existe peut-être plus : seule une annonce plus
   * récente de la destination rétablit la route (comme le numéro impair « infini » de DSDV).
   */
  private readonly lost = new Map<string, { seq: number; at: number }>();
  private readonly maxHops: number;
  private readonly now: () => number;

  constructor(
    private readonly selfId: string,
    options: RouterOptions = {},
  ) {
    this.maxHops = options.maxHops ?? 16;
    this.now = options.now ?? Date.now;
  }

  get(nodeId: string): RouteEntry | undefined {
    return this.table.get(nodeId);
  }

  all(): ReadonlyMap<string, RouteEntry> {
    return this.table;
  }

  /**
   * Intègre les routes annoncées par un voisin. Retourne les destinations mises à jour (annonce
   * plus récente ou chemin plus court), à propager aux autres voisins.
   */
  apply(neighbor: string, offers: RouteOffer[]): string[] {
    const updated: string[] = [];
    for (const { advert, distance: theirs } of offers) {
      if (advert.nodeId === this.selfId || !Number.isInteger(theirs) || theirs < 0) continue;
      const distance = theirs + 1;
      if (distance >= this.maxHops) continue;
      if (advert.seq <= (this.lost.get(advert.nodeId)?.seq ?? -1)) continue;
      const current = this.table.get(advert.nodeId);
      const fresher = !current || advert.seq > current.advert.seq;
      const shorter = current && advert.seq === current.advert.seq && distance < current.distance;
      if (!fresher && !shorter) continue;
      this.table.set(advert.nodeId, {
        advert,
        nextHop: neighbor,
        distance,
        updatedAt: fresher ? this.now() : (current?.updatedAt ?? this.now()),
      });
      this.lost.delete(advert.nodeId);
      updated.push(advert.nodeId);
    }
    return updated;
  }

  /** Routes à annoncer à un voisin, sans celles apprises par lui (split horizon). */
  exportFor(neighbor: string): RouteOffer[] {
    const offers: RouteOffer[] = [];
    for (const entry of this.table.values()) {
      if (entry.nextHop === neighbor || entry.advert.nodeId === neighbor) continue;
      offers.push({ advert: entry.advert, distance: entry.distance });
    }
    return offers;
  }

  /** Retrait annoncé par un voisin : n'affecte que les routes qui passent par lui. */
  withdraw(neighbor: string, nodeIds: string[]): string[] {
    return nodeIds.filter((nodeId) => {
      if (this.table.get(nodeId)?.nextHop !== neighbor) return false;
      this.remove(nodeId);
      return true;
    });
  }

  /** Lien direct perdu : toutes les routes qui passaient par ce voisin disparaissent. */
  removeVia(neighbor: string): string[] {
    const removed: string[] = [];
    for (const [nodeId, entry] of this.table) {
      if (entry.nextHop === neighbor) {
        this.remove(nodeId);
        removed.push(nodeId);
      }
    }
    return removed;
  }

  /** Oublie les routes dont l'annonce n'a pas été rafraîchie depuis `maxAgeMs`. */
  expire(maxAgeMs: number): string[] {
    const deadline = this.now() - maxAgeMs;
    const removed: string[] = [];
    for (const [nodeId, entry] of this.table) {
      if (entry.updatedAt < deadline) {
        this.remove(nodeId);
        removed.push(nodeId);
      }
    }
    for (const [nodeId, { at }] of this.lost) {
      if (at < deadline) this.lost.delete(nodeId);
    }
    return removed;
  }

  clear(): void {
    this.table.clear();
    this.lost.clear();
  }

  private remove(nodeId: string): void {
    const entry = this.table.get(nodeId);
    if (!entry) return;
    this.table.delete(nodeId);
    this.lost.set(nodeId, { seq: entry.advert.seq, at: this.now() });
  }
}
