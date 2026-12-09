# Threebot — Antigravity Prep Brief

*Source: @githubsignals reel, Dec 8, 2026 — "Threebot Turns Your AI Into Personal Assistants You Host Yourself." Repo verified Dec 8, 2026 by clone. Read the repo before running anything.*

## What it is

Threebot is an open-source, self-hosted app that turns coding agents into long-lived personal AI bots you host on your own machine. Each bot is a long-running thread with a face, a Markdown memory file it updates as it learns, scheduled routines, an encrypted login vault, connected apps, and a messaging app on your phone. Nothing new to pay for — bots run on the AI subscriptions you already have. No database, no cloud service reselling your prompts.

- **Repo:** n1stal/threebot (the README's install commands point at swk-tools/threebot — same code, same HEAD commit 236d321, checked Dec 8, 2026; swk-tools is the org, n1stal the author)
- **Version checked:** 0.1.39
- **License:** MIT
- **Size:** ~20 MB clone
- **Stack:** Node 22.18 or newer; web + server + gateway
- **Website/docs:** threebot.dev

## What it needs (read first)

1. **T3 Code on the same machine, with a provider signed in.** Threebot is built on T3 Code (pingdotgg/t3code) — a bot is a T3 thread. Without T3 Code installed and signed in, Threebot has no model to run on. This is the first install step, not an optional extra.
2. **A provider that works in T3 Code.** Tested on Claude and Codex. Antigravity works — see below. Local models also work.
3. **Node 22.18+** on the machine that hosts it (your Windows laptop).

## Antigravity works — with a bridge the gateway writes itself

Antigravity's session only receives T3's own server, so it loads the Threebot tools through a stdio bridge. Per the repo's own harness docs: the gateway keeps a `threebot` bridge entry in each Antigravity profile's MCP config automatically, so Antigravity bots get the `bot` (Vault, Projects) and `executor` tools with no manual setup. Memory needs no tools — the bot edits its Markdown files directly.

## Install routes (do not run blind)

- **Installer (pipe-to-shell):** `curl -fsSL https://raw.githubusercontent.com/swk-tools/threebot/main/install.sh | sh` then `threebot up`. **Held for review:** read install.sh in full before running it — same rule as the earlier gateway repos. It installs to `~/.threebot`, verifies the release SHA-256, starts Threebot as a background service, and prints its address (http://127.0.0.1:3780).
- **Windows one-click:** `Threebot-Setup-<version>.exe` from Releases, or the portable zip — installs to `%LOCALAPPDATA%\Programs\Threebot`, adds Start Menu and Startup shortcuts. Node comes with it.
- **From source:** `git clone https://github.com/swk-tools/threebot.git`, `npm run setup`, copy `.env.example` to `.env`, put a T3 token in `T3_TOKEN` (`t3 auth session issue --ttl 30d --label threebot --token-only`), `npm start`. Update with `git pull && npm run setup`.

## Phone access

Settings → Remote access: **Tailscale, one click** (private link only your devices can open — same Tailscale you already use for Immich); Cloudflare, one click after setting a password; or your own domain with Google sign-in through Cloudflare Access. The phone app is an installable PWA with notifications, search, themes, and @-mentions of your bots. Threebot listens on 127.0.0.1 by default with no sign-in — read the self-hosting guide before opening remote access.

## Flags

- **Vault holds real logins.** Bots can type a login into a site without reading the password. That is the design — and it means the vault is the most sensitive part of the install. Treat its encryption accordingly and don't hand a bot logins it doesn't need.
- **Telemetry is opt-in and off by default.** Settings → Usage stats shares anonymous usage stats only if you turn it on, and shows the exact data before sending. See PRIVACY.md.
- **Projects and the tidy-sidebar are beta, off by default.** Switch on in Settings → Beta.
- **Updates are self-serve:** Settings → Updates installs new releases and rolls back if the new one doesn't start; or `threebot update` from a terminal.

## Why this one fits Brandon

- **Routines are the point.** A bot with a schedule is the shape his Muse Dash, Micro-Cinema weekly episode, and bookkeeping monthly close already live in — a bot that runs the six-stop close, or watches a refund, or nudges the year-end checklist, without a new subscription.
- **Memory that persists.** Each bot keeps its own Markdown memory file plus one shared by all bots — readable and editable, not a black box.
- **Antigravity is already his workspace,** and the bridge for it is automatic.
- **It runs on his laptop, not in Muse's cloud.** Same as AutoClip and Hallmark: Antigravity installs and runs it; Muse works with what comes back.

## Suggested first run (Antigravity, on the laptop)

1. Install T3 Code, sign in one provider (Claude or Codex first — the tested ones).
2. Read install.sh, then install Threebot; run `threebot up`; open http://127.0.0.1:3780.
3. Create one bot with a narrow job first — e.g. a bookkeeping-close bot that walks the six-stop close, or a Dash bot that watches one refund. Give it instructions in its Details tab.
4. Set one routine (e.g. weekday 8 AM check-in) and confirm it fires.
5. Turn on phone access via Tailscale and send the bot one message from the phone.
6. Only then consider the Vault — one low-stakes login first.

## Fork

Brandon's fork naming: **BhaadhGuru/threebotVV**. Fork n1stal/threebot on github.com (the Muse GitHub App cannot fork). This brief goes into the fork once it exists.
