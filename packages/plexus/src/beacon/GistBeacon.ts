import type { BeaconEntry, BeaconProvider } from "./BeaconProvider.js";

export interface GistBeaconOptions {
  token: string;
  lobbyGistId: string;
  passphrase: string;
}

export class GistBeacon implements BeaconProvider {
  private readonly options: GistBeaconOptions;

  constructor(options: GistBeaconOptions) {
    this.options = options;
  }

  async publish(_entry: BeaconEntry): Promise<void> {
    // TODO(@efficimo/cipher):
    //   1. key = await cipher.deriveKey(passphrase)    — PBKDF2, salt fixe par lobbyGistId
    //   2. ct  = await cipher.encrypt(JSON.stringify(entry), key)   — AES-GCM
    //   3. Écrire { [nodeId]: ct } dans le fichier lobby du Gist via GitHub API
    //   BeaconEntry.publicKey est inclus dans l'entrée chiffrée (distribué avec les SDPs)
    throw new Error("TODO: implement GistBeacon.publish");
  }

  async withdraw(_nodeId: string): Promise<void> {
    // TODO: supprimer la clé nodeId du fichier lobby dans le Gist via GitHub API
    throw new Error("TODO: implement GistBeacon.withdraw");
  }

  async list(): Promise<BeaconEntry[]> {
    // TODO(@efficimo/cipher):
    //   1. Lire le fichier lobby du Gist via GitHub API
    //   2. key = await cipher.deriveKey(passphrase)
    //   3. Pour chaque entrée : JSON.parse(await cipher.decrypt(ct, key))
    //   4. Filtrer les entrées dont le déchiffrement échoue (mauvaise passphrase ou corrompues)
    throw new Error("TODO: implement GistBeacon.list");
  }

  async reply(_targetNodeId: string, _sdpAnswer: string): Promise<void> {
    // TODO(@efficimo/cipher):
    //   1. key = await cipher.deriveKey(passphrase)
    //   2. ct  = await cipher.encrypt(sdpAnswer, key)
    //   3. Ajouter { ct } dans replies[targetNodeId] du Gist via GitHub API
    throw new Error("TODO: implement GistBeacon.reply");
  }

  async readReplies(_nodeId: string): Promise<string[]> {
    // TODO(@efficimo/cipher):
    //   1. Lire replies[nodeId] du Gist via GitHub API
    //   2. key = await cipher.deriveKey(passphrase)
    //   3. Pour chaque entrée : await cipher.decrypt(ct, key)
    throw new Error("TODO: implement GistBeacon.readReplies");
  }

  async clearReplies(_nodeId: string): Promise<void> {
    // TODO: supprimer replies[nodeId] du Gist via GitHub API
    throw new Error("TODO: implement GistBeacon.clearReplies");
  }
}
