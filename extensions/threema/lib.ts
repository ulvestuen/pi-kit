import * as crypto from "node:crypto";
import nacl from "tweetnacl";

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new Error(
      `Hex string must have an even number of characters (got ${hex.length})`,
    );
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Hex string contains non-hex characters");
  }

  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function naclBox(
  plaintext: Uint8Array,
  nonce: Uint8Array,
  recipientPublicKey: Uint8Array,
  senderPrivateKey: Uint8Array,
): Uint8Array {
  return nacl.box(plaintext, nonce, recipientPublicKey, senderPrivateKey);
}

function pkcs7Pad(data: Uint8Array): Uint8Array {
  let padLen = crypto.randomInt(1, 256);
  if (data.length + padLen < 32) {
    padLen = 32 - data.length;
  }

  const padded = new Uint8Array(data.length + padLen);
  padded.set(data);
  padded.fill(padLen, data.length);
  return padded;
}

export function buildThreemaTextPayload(text: string): Uint8Array {
  const textBytes = new TextEncoder().encode(text);
  const paddedText = pkcs7Pad(textBytes);
  const payload = new Uint8Array(1 + paddedText.length);
  payload[0] = 0x01; // text message type
  payload.set(paddedText, 1);
  return payload;
}
