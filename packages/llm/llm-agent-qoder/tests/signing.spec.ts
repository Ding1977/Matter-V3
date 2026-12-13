import { describe, expect, it } from "vitest"
import { COSY_VERSION, authHeaders, encodeBody, signaturePath } from "../src/signing.ts"
import type { QoderCredential } from "../src/credential.ts"

const CREDENTIAL: QoderCredential = {
  userID: "u-1",
  token: "dt-test-token",
  name: "Qoder User",
  email: "q@example.test",
  machineID: "0123456789abcdef-machine",
}

const CUSTOM_ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"
const STANDARD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

function decodeBody(encoded: Buffer): string {
  const text = encoded.toString("latin1")
  const third = Math.floor(text.length / 3)
  const standard = text.slice(text.length - third)
    + text.slice(third, text.length - third)
    + text.slice(0, third)
  const map = new Map<string, string>()
  for (let index = 0; index < CUSTOM_ALPHABET.length; index += 1) {
    map.set(CUSTOM_ALPHABET[index], STANDARD_ALPHABET[index])
  }
  map.set("$", "=")
  return Buffer.from([...standard].map((char) => map.get(char) ?? char).join(""), "base64").toString("utf8")
}

describe("Qoder signing", () => {
  it("strips the gateway prefix from the signature path", () => {
    expect(signaturePath("https://gateway.qoder.com.cn/algo/api/v2/userinfo?x=1")).toBe("/api/v2/userinfo")
    expect(signaturePath("https://gateway.qoder.com.cn/api/v2/userinfo")).toBe("/api/v2/userinfo")
  })

  it("encodes the body with the custom alphabet and third rotation", () => {
    const body = JSON.stringify({ model: "qmodel", messages: [{ role: "user", content: "你好" }] })
    const encoded = encodeBody(body)

    expect(encoded).toBeInstanceOf(Buffer)
    expect(decodeBody(encoded)).toBe(body)
  })

  it("builds COSY headers over the exact body and path", () => {
    const body = encodeBody("{}")
    const url = "https://gateway.qoder.com.cn/algo/api/v2/service/pro/sse/agent_chat_generation?Encode=1"
    const headers = authHeaders(body, url, CREDENTIAL, () => 1_700_000_000_000)

    expect(headers.Authorization).toMatch(/^Bearer COSY\.[^.]+\.[0-9a-f]{32}$/)
    expect(headers["Cosy-Key"]).not.toBe("")
    expect(headers["Cosy-Date"]).toBe("1700000000")
    expect(headers["Cosy-Version"]).toBe(COSY_VERSION)
    expect(headers["Cosy-Sigpath"]).toBe("/api/v2/service/pro/sse/agent_chat_generation")
    expect(headers["Cosy-Machineid"]).toBe(CREDENTIAL.machineID)
    expect(headers["Cosy-Bodylength"]).toBe(String(body.length))
  })

  it("uses a fresh AES session key for each request", () => {
    const body = Buffer.alloc(0)
    const url = "https://gateway.qoder.com.cn/algo/api/v2/model/list?Encode=1"

    expect(authHeaders(body, url, CREDENTIAL)["Cosy-Key"]).not.toBe(authHeaders(body, url, CREDENTIAL)["Cosy-Key"])
  })
})
