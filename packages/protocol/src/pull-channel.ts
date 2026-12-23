import {CompactEncrypt,compactDecrypt} from "jose";

// Independent random 256-bit key, handed over outside the paired socket.
// Authenticate the entire RPC including its direction, node and unique nonce.
export async function sealPull(secret:string,payload:unknown){
  return new CompactEncrypt(Buffer.from(JSON.stringify(payload))).setProtectedHeader({alg:"dir",enc:"A256GCM"})
    .encrypt(Buffer.from(secret,"base64url"));
}
export async function openPull(secret:string,packet:unknown){
  if(typeof packet!=="string"||packet.length>2100000)throw Error("CHANNEL");
  const {plaintext}=await compactDecrypt(packet,Buffer.from(secret,"base64url"),{
    keyManagementAlgorithms:["dir"],contentEncryptionAlgorithms:["A256GCM"]
  });
  return JSON.parse(Buffer.from(plaintext).toString());
}
