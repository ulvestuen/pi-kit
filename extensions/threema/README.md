# Threema extension for pi

Send Threema text notifications from pi. End-to-End mode encrypts messages
locally; Basic mode sends plaintext to Threema Gateway. The extension is
outbound only: replies in Threema do not reach the pi session.

## Message flow

```mermaid
sequenceDiagram
    participant Pi as pi
    participant Ext as Threema extension
    participant API as Threema Gateway
    Pi->>Ext: threema_send(message, recipient?)
    alt End-to-End mode
        Ext->>API: GET recipient public key
        Ext->>Ext: encrypt with X25519 + nonce
        Ext->>API: POST /send_e2e
    else Basic mode
        Ext->>API: POST /send_simple
    end
    API-->>Ext: message ID
    Ext-->>Pi: sent confirmation
```

Only text messages are supported.

## Requirements

- pi and Node.js 22 or newer
- a Threema Gateway ID and API secret
- E2E mode: a 32-byte X25519 private key
- Basic mode: no key material

## Installation

Install the repository as a pi package:

```sh
pi install https://github.com/ulvestuen/pi-kit
```

Pin with `git:github.com/ulvestuen/pi-kit@<tag-or-commit>`. To try a checkout
without installation, run:

```sh
pi -e /absolute/path/to/pi-kit/extensions/threema/index.ts
```

## Configuration

Copy `threema.example.json` to the private default location and restrict it:

```sh
mkdir -p ~/.pi/agent/extensions/pi-threema
cp /absolute/path/to/pi-kit/extensions/threema/threema.example.json \
  ~/.pi/agent/extensions/pi-threema/threema.json
chmod 600 ~/.pi/agent/extensions/pi-threema/threema.json
```

End-to-End mode (default):

```json
{
  "mode": "e2e",
  "apiId": "*MYAPID",
  "apiSecret": "your_api_secret_here",
  "privateKey": "0000000000000000000000000000000000000000000000000000000000000000",
  "recipientId": "ABCD1234"
}
```

Basic mode:

```json
{
  "mode": "basic",
  "apiId": "*MYAPID",
  "apiSecret": "your_api_secret_here",
  "recipientId": "ABCD1234"
}
```

| Field | Required | Purpose |
| --- | --- | --- |
| `apiId` | yes | 8-character Gateway ID |
| `apiSecret` | yes | Gateway API calls |
| `recipientId` | yes | Default recipient |
| `mode` | no | `e2e` (default) or `basic`; must match the Gateway registration |
| `privateKey` | E2E | 64 hex characters for local encryption |

Older configs may still contain `allowedSenders` and `webhookPort`; they are
ignored and can be removed.

To create a new E2E key pair, run `node extensions/threema/generate-keys.js`
from the repository root. It prints an X25519 public and secret key in hex:
register the public key with the Gateway and put the secret key in
`privateKey`. Do not paste the output into logs or shared chats.

Recipient public keys are fetched from `/pubkeys/<recipientId>` and cached in
memory; do not put them in config.

Set `THREEMA_CONFIG_PATH` to use another JSON file. `PI_CODING_AGENT_DIR`
changes the default config root. Legacy
environment configuration from `env.example` is used only when no JSON file
exists; `THREEMA_MODE` selects its mode.

## Usage

The agent calls `threema_send` with required `message` text and an optional
`recipient` ID. Use it for completion notifications, blockers, and short
status updates.

Inside pi, `/threema` shows mode, API ID, recipient, config source, and
Gateway credits. Use `/reload` after changing configuration.

## Verification

From the repository root:

```sh
npm test
```

The tests cover config loading, message encryption, and both send modes against
a stubbed Gateway; no real messages are sent.

## Troubleshooting and safety

- **Extension disabled:** verify the config path and required mode-specific
  fields, protect the file with mode `600`, then `/reload`.
- Never log the API secret or private key. Basic mode sends plaintext to the
  Gateway by design; use E2E mode when local encryption is required.
