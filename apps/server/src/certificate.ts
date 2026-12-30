import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The server's own certificate for the home network, and its private key (both PEM). */
export type Certificate = { key: string; cert: string; sha256: string };

const YEARS = 30;

/** One DER element: tag, length, contents. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
/** GeneralizedTime: YYYYMMDDHHMMSSZ. */
const time = (at: Date) =>
  der(0x18, Buffer.from(at.toISOString().replace(/\.\d+/, "").replace(/[-:T]/g, "")));

const ECDSA_SHA256 = sequence(oid("2a8648ce3d040302"));
const COMMON_NAME = oid("550403");

/**
 * A certificate signed by its own key. Node can read certificates but not make them, and this one
 * only has to be recognized, by its hash: devices don't look at its name or its dates.
 */
export function selfSigned(privateKey: KeyObject, publicKey: KeyObject, now: Date): Buffer {
  const name = sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from("Cairn")))));
  // Positive and without a leading zero byte, as DER integers must be.
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + YEARS);

  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    ECDSA_SHA256,
    name,
    // Valid from the day before, for a device whose clock is behind.
    sequence(time(new Date(now.getTime() - 24 * 60 * 60 * 1000)), time(until)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  return sequence(
    body,
    ECDSA_SHA256,
    der(0x03, Buffer.from([0]), sign("sha256", body, privateKey)),
  );
}

function read(pem: string): Certificate {
  const cert = new X509Certificate(pem);
  const key = /-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/.exec(pem)?.[0];
  if (!key) throw new Error("The home network certificate file has no private key.");
  return {
    key,
    cert: cert.toString(),
    sha256: createHash("sha256").update(cert.raw).digest("hex"),
  };
}

/**
 * The certificate in the server's folder, made on the first run. Paired devices know it by its hash,
 * so it's kept: a new one cuts them off from the home network until they next reach the server
 * through Tailscale.
 */
export function loadCertificate(serverDir: string, now: Date): Certificate {
  const file = path.join(serverDir, "tls", "home-network.pem");
  if (existsSync(file)) return read(readFileSync(file, "utf8"));

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const cert = new X509Certificate(selfSigned(privateKey, publicKey, now));
  const pem = `${privateKey.export({ type: "pkcs8", format: "pem" }).toString()}${cert.toString()}`;
  mkdirSync(path.dirname(file), { recursive: true });
  // In one step, so a crash can't leave half a file behind.
  writeFileSync(`${file}.new`, pem, { mode: 0o600 });
  renameSync(`${file}.new`, file);
  return read(pem);
}
