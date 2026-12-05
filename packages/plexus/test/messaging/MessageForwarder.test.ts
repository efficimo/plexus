import { describe, it } from "node:test";

describe("MessageForwarder", () => {
  // TODO: DROP si myNodeId déjà dans hops (boucle)
  // TODO: DROP silencieux si msgId déjà dans seenMessages (doublon)
  // TODO: livrer si stamps.to === myNodeId, markSeen
  // TODO: livrer ET retransmettre à tous les pairs sauf source si stamps.to === "broadcast"
  // TODO: DROP si hops.length >= maxHops
  // TODO: mettre en file pendante si destination inconnue (reason: noRoute), sans markSeen
  // TODO: transmettre au nextHop connu, markSeen
});
