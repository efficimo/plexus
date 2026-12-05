import type { Router } from "./Router.js";

export class RouteAuditor {
  constructor(private readonly router: Router) {}

  // TODO: reconcile — sweep routes par lastSeen, émettre onRouteExpired/onRouteRestored
  // TODO: onWake — sweep complet + STATE_REQUEST proactif à tous les pairs directs
  // TODO: detectInconsistencies — adopter la vue d'un pair si plus fraîche
}
