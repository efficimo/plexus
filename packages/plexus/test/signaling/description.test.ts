import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { packDescription, unpackDescription } from "../../src/signaling/description.js";

const FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).padStart(2, "0"))
  .join(":")
  .toUpperCase();
const MDNS = "ad55b861-6254-4014-82f9-c5e8e4aa0951.local";

/** Un SDP tel que l'écrit un navigateur, ordre et champs superflus compris. */
function browserSdp({
  ufrag = "rymO",
  pwd = "16NvIdBTixS0tHPW8m8zl/+a",
  setup = "actpass",
  candidates = [`1 1 udp 2113937151 ${MDNS} 45113 typ host generation 0 network-cost 999`],
  extra = "",
} = {}): string {
  return [
    "v=0",
    "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=group:BUNDLE 0",
    "a=extmap-allow-mixed",
    "a=msid-semantic: WMS",
    "m=application 45113 UDP/DTLS/SCTP webrtc-datachannel",
    "c=IN IP4 0.0.0.0",
    ...candidates.map((candidate) => `a=candidate:${candidate}`),
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    "a=ice-options:trickle",
    `a=fingerprint:sha-256 ${FINGERPRINT}`,
    `a=setup:${setup}`,
    "a=mid:0",
    "a=sctp-port:5000",
    "a=max-message-size:262144",
    ...(extra ? [extra] : []),
    "",
  ].join("\r\n");
}

const addresses = (sdp: string) =>
  [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (\S+)/gm)].map(
    ([, address, port, type]) => `${type} ${address}:${port}`,
  );

describe("Description WebRTC réduite", () => {
  it("garde tout ce qui change d'une connexion à l'autre", () => {
    const packed = packDescription(browserSdp());
    // Tête, taille, empreinte, identifiants (4 et 24 caractères), une adresse mDNS.
    assert.equal(packed.length, 1 + 1 + 32 + (1 + 3) + (1 + 18) + (1 + 16 + 2));
    const sdp = unpackDescription(packed);
    for (const line of [
      "a=ice-ufrag:rymO",
      "a=ice-pwd:16NvIdBTixS0tHPW8m8zl/+a",
      `a=fingerprint:sha-256 ${FINGERPRINT}`,
      "a=setup:actpass",
      "a=max-message-size:262144",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    ]) {
      assert.ok(sdp.split("\r\n").includes(line), line);
    }
    assert.deepEqual(addresses(sdp), [`host ${MDNS}:45113`]);
    // Le résultat se réduit à nouveau à l'identique.
    assert.deepEqual(packDescription(sdp), packed);
  });

  it("identifiants de Firefox (hexadécimal) et de longueurs diverses", () => {
    for (const [ufrag, pwd] of [
      ["a1b2c3d4", "00112233445566778899aabbccddeeff"],
      ["Hyyk", "KaW0p3vo1ewAOOcCG72Ttx"],
      ["abcde", "abcdefabcdefabcdefabcde"],
      ["ABCDEF", "A".repeat(63)],
    ] as const) {
      const sdp = unpackDescription(packDescription(browserSdp({ ufrag, pwd })));
      assert.ok(sdp.includes(`a=ice-ufrag:${ufrag}\r\n`), ufrag);
      assert.ok(sdp.includes(`a=ice-pwd:${pwd}\r\n`), pwd);
    }
  });

  it("adresses IPv4, IPv6, publiques et de relais ; TCP écarté", () => {
    const candidates = [
      "1 1 tcp 1518280447 192.168.1.4 9 typ host tcptype active",
      "2 1 UDP 2122260223 192.168.1.4 50000 typ host",
      "3 1 udp 2122197247 2001:db8::1:0:a 50001 typ host",
      "4 1 udp 1686052607 203.0.113.9 50002 typ srflx raddr 192.168.1.4 rport 50000",
      "5 1 udp 41885439 198.51.100.7 50003 typ relay raddr 203.0.113.9 rport 50002",
      "6 1 udp 100 box.home.arpa 50004 typ host",
    ];
    const sdp = unpackDescription(packDescription(browserSdp({ candidates })));
    assert.deepEqual(addresses(sdp), [
      "host 192.168.1.4:50000",
      "srflx 203.0.113.9:50002",
      "relay 198.51.100.7:50003",
      "host 2001:db8:0:0:0:1:0:a:50001",
      "host box.home.arpa:50004",
    ]);
    assert.ok(!sdp.includes("rport 50000"), "l'adresse locale derrière un NAT n'est pas révélée");
  });

  it("maxBytes écarte les adresses de trop, jamais la première", () => {
    const candidates = Array.from(
      { length: 12 },
      (_, i) => `${i} 1 udp ${1000 - i} 10.0.0.${i} 5000 typ host`,
    );
    const sdp = browserSdp({ candidates });
    assert.equal(addresses(unpackDescription(packDescription(sdp))).length, 8);
    const base = packDescription(browserSdp({ candidates: [] })).length;
    const two = packDescription(sdp, { maxBytes: base + 14 });
    assert.deepEqual(addresses(unpackDescription(two)), [
      "host 10.0.0.0:5000",
      "host 10.0.0.1:5000",
    ]);
    assert.equal(addresses(unpackDescription(packDescription(sdp, { maxBytes: 1 }))).length, 1);
  });

  it("un SDP hors du cadre voyage en texte, tel quel", () => {
    const audio = `${browserSdp()}m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n`;
    for (const sdp of ["jeton-de-test", audio, browserSdp({ ufrag: "a-b_c" })]) {
      assert.equal(unpackDescription(packDescription(sdp)), sdp);
    }
  });

  it("des octets incohérents sont refusés, et rien ne s'injecte dans le SDP", () => {
    const packed = packDescription(browserSdp());
    assert.throws(() => unpackDescription(packed.slice(0, -1)), /Malformed signal/);
    assert.throws(() => unpackDescription(new Uint8Array([...packed, 0])), /Malformed signal/);
    assert.throws(() => unpackDescription(new Uint8Array()), /Malformed signal/);
    const named = packDescription(
      browserSdp({ candidates: ["1 1 udp 1 box.home.arpa 5000 typ host"] }),
    );
    named[named.length - 5] = 10; // Un saut de ligne au milieu du nom.
    assert.throws(() => unpackDescription(named), /Malformed signal/);
  });
});
