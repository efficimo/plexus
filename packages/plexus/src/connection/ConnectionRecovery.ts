export class ConnectionRecovery {
  // TODO: reconcile — tenter reconnexion des pairs failed/suspected dans desiredDirect
  //   priorité : diversity links > hot links > autres
  //   limite : recoveryParallelism tentatives WebRTC simultanées
  // TODO: probe — envoyer DIRECT_PROBE via le mesh vers un pair perdu
  // TODO: onVisibilityVisible — marquer "suspected" les DataChannels non-open, déclencher reconcile
}
