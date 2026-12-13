/**
 * COSY request signing and Qoder's transported-body encoding.
 *
 * The gateway expects three independent transformations on every request:
 * the COSY authorization header, the custom-alphabet body encoding when
 * `Encode=1`, and a signature over the exact encoded bytes. A missing piece
 * surfaces as an opaque 403, so this module keeps each step explicit.
 *
 * @module @matter/llm-agent-qoder/signing
 */

import {
  constants,
  createCipheriv,
  createHash,
  publicEncrypt,
  randomUUID,
} from "node:crypto"
import type { QoderCredential } from "./credential.ts"

/** COSY protocol version accepted by the tested Qoder clients. */
export const COSY_VERSION = "1.1.64"

const RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc
4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l
6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17
XcW+ML9FoCI6AOvOzwIDAQAB
-----END PUBLIC KEY-----`

const CUSTOM_ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"
const STANDARD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

const ENCODE_TABLE = buildEncodeTable()

/** Remove the gateway prefix the signature path must not include. */
export function signaturePath(url: string): string {
  let path = new URL(url).pathname
  if (path.startsWith("/algo")) path = path.slice("/algo".length)
  return path
}

/** Encode one JSON body for an `Encode=1` request. */
export function encodeBody(input: string | Buffer): Buffer {
  const source = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const encoded = source.toString("base64")
  const third = Math.floor(encoded.length / 3)
  const output = Buffer.allocUnsafe(encoded.length)
  let cursor = 0
  for (let index = encoded.length - third; index < encoded.length; index += 1) {
    output[cursor] = ENCODE_TABLE[encoded.charCodeAt(index)]
    cursor += 1
  }
  for (let index = third; index < encoded.length - third; index += 1) {
    output[cursor] = ENCODE_TABLE[encoded.charCodeAt(index)]
    cursor += 1
  }
  for (let index = 0; index < third; index += 1) {
    output[cursor] = ENCODE_TABLE[encoded.charCodeAt(index)]
    cursor += 1
  }
  return output
}

/**
 * Build the COSY headers for one exact request body and URL.
 * @param body - encoded body bytes included in the signature; empty for GET.
 * @param url - full gateway URL.
 * @param credential - decrypted login record.
 * @param clock - epoch-millisecond clock override.
 * @returns headers to merge into the provider request.
 */
export function authHeaders(
  body: Buffer,
  url: string,
  credential: QoderCredential,
  clock: () => number = Date.now,
): Record<string, string> {
  const aesKey = randomUUID().replaceAll("-", "").slice(0, 16)
  const info = aesEncrypt(
    JSON.stringify({
      uid: credential.userID,
      security_oauth_token: credential.token,
      name: credential.name ?? "",
      aid: "",
      email: credential.email ?? "",
    }),
    aesKey,
  )
  const cosyKey = publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(aesKey),
  ).toString("base64")
  const date = Math.floor(clock() / 1000).toString()
  const payload = Buffer.from(JSON.stringify({
    version: "v1",
    requestId: randomUUID(),
    info,
    cosyVersion: COSY_VERSION,
    ideVersion: "",
  })).toString("base64")
  const path = signaturePath(url)
  const signature = createHash("md5")
    .update(payload).update("\n")
    .update(cosyKey).update("\n")
    .update(date).update("\n")
    .update(body).update("\n")
    .update(path)
    .digest("hex")
  const machineID = credential.machineID
  return {
    Authorization: `Bearer COSY.${payload}.${signature}`,
    "Cosy-Key": cosyKey,
    "Cosy-User": credential.userID,
    "Cosy-Date": date,
    "Cosy-Version": COSY_VERSION,
    "Cosy-Machineid": machineID,
    "Cosy-Machinetoken": machineID,
    "Cosy-Machinetype": "5",
    "Cosy-Machineos": machineOs(),
    "Cosy-Clienttype": "5",
    "Cosy-Clientip": "127.0.0.1",
    "Cosy-Bodyhash": createHash("md5").update(body).digest("hex"),
    "Cosy-Bodylength": String(body.length),
    "Cosy-Sigpath": path,
    "Cosy-Data-Policy": "disagree",
    "Cosy-Organization-Id": "",
    "Cosy-Organization-Tags": "",
    "Login-Version": "v2",
    "X-Request-Id": randomUUID(),
  }
}

function aesEncrypt(plaintext: string, keyString: string): string {
  const cipher = createCipheriv("aes-128-cbc", Buffer.from(keyString), Buffer.from(keyString))
  return cipher.update(plaintext, "utf8", "base64") + cipher.final("base64")
}

function machineOs(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64"
  if (process.platform === "win32") return `${arch}_windows`
  if (process.platform === "darwin") return `${arch}_darwin`
  return `${arch}_linux`
}

function buildEncodeTable(): Uint8Array {
  const table = new Uint8Array(256)
  for (let index = 0; index < 256; index += 1) table[index] = index
  for (let index = 0; index < STANDARD_ALPHABET.length; index += 1) {
    table[STANDARD_ALPHABET.charCodeAt(index)] = CUSTOM_ALPHABET.charCodeAt(index)
  }
  table["=".charCodeAt(0)] = "$".charCodeAt(0)
  return table
}
