import type { Router } from "./Router.js";

export class RouteAuditor {
  constructor(private readonly router: Router) {}

  // TODO: reconcile — sweep routes par lastSeen, émettre onRouteExpired/onRouteRestored
  // TODO: onWake — sweep complet + STATE_REQUEST proactif à tous les pairs directs
  // TODO: detectInconsistencies — ne jamais adopter une route sur la seule parole d'un pair :
  //   la fraîcheur se juge au numéro de séquence signé par la destination (DSDV), et la fiabilité
  //   d'un relais à ses accusés de réception signés (voir docs/threat-model.md, « Trou noir »)
}
