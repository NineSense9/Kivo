import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import { collectionLimit } from "./artifact.js";
import type { ArtifactProof } from "./types.js";

export const collectionWindow = 30 * 60_000;
const alg = "ECDH-ES", enc = "A256GCM";

// One receiver per controller process. Bind the recipient when requesting approval,
// never accept a destination, filename or key in a later download RPC.
export class FileReceiver {
  private readonly keys = generateKeyPairSync("ec", { namedCurve:"prime256v1" });
  readonly address = this.keys.publicKey.export({format:"der",type:"spki"}).toString("base64");
  async open(packet:unknown, proof:ArtifactProof) {
    if (typeof packet !== "string" || packet.length > 4 * Math.ceil(collectionLimit/3) + 2048)
      throw Error("invalid packet");
    const { plaintext, protectedHeader } = await compactDecrypt(packet, this.keys.privateKey,
      { keyManagementAlgorithms:[alg], contentEncryptionAlgorithms:[enc] });
    if (proof.status!=="verified" || protectedHeader.kid!==proof.ruleHash || !proof.bytes ||
        proof.bytes > collectionLimit || plaintext.length!==proof.bytes ||
        createHash("sha256").update(plaintext).digest("hex")!==proof.sha256) throw Error("wrong file");
    return plaintext;
  }
}

export function fileRecipient(address:string) {
  if (typeof address!=="string" || address.length>160) throw Error("invalid receiver");
  const key = createPublicKey({key:Buffer.from(address,"base64"),format:"der",type:"spki"});
  if (key.asymmetricKeyType!=="ec" || key.asymmetricKeyDetails?.namedCurve!=="prime256v1")
    throw Error("invalid receiver");
  return (bytes:Buffer,ruleHash:string) =>
    new CompactEncrypt(bytes).setProtectedHeader({alg,enc,kid:ruleHash}).encrypt(key);
}
