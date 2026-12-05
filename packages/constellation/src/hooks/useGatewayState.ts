import type { Plexus } from "@efficimo/plexus";
import { useEffect, useState } from "react";

export function useGatewayState(plexus: Plexus): { isGateway: boolean; tabId: string } {
  const [state, setState] = useState({ isGateway: false, tabId: "" });

  useEffect(() => {
    const sub = plexus.gatewayState.subscribe(setState);
    return () => sub.unsubscribe();
  }, [plexus]);

  return state;
}
