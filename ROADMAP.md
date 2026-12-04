# Threebot roadmap

Threebot turns T3 Code threads into personal Bots that live on your own machines and run on your own subscriptions. This page says where it's heading, so you can pick work that fits. It's a direction, not a promise of dates. It's updated about once a month.

## Principles

- **Bots are threads, not roles.** New features build on T3 Code's primitives (threads, routines, projects, environments) instead of duplicating them.
- **Self-hosted first.** Your Bots, files, memory and Vault stay on your machines. Anything that reaches a third-party service is opt-in and listed in [PRIVACY.md](PRIVACY.md).
- **Small changes, with a test.** See [CONTRIBUTING.md](CONTRIBUTING.md).

## Now (being built)

- **Animated avatars from Petdex** ([#174](https://github.com/swk-tools/threebot/issues/174)): pick an animated pet that acts out what the Bot is doing.
- **Faster, lighter chat:** loading earlier messages while scrolling up, compressed chat data and a quicker Bot list (#184, #185).
- **Sidebar sections you can drag Bots between** (#186).
- **Daily security checks:** dependency audits and GitHub alerts run every day, and high-severity fixes ship the same day.

## Next

- **Multi-machine, phase 2:** a Bot can live on any of your machines, not only the one running Threebot, and one Threebot spans all of them instead of a separate install per machine.
- **Make a Bot from a project on another machine:** the remote half of "make a Bot from an existing project".
- **Translations, starting with Spanish** ([#137](https://github.com/swk-tools/threebot/issues/137)).
- **Docs site and project home** ([#128](https://github.com/swk-tools/threebot/issues/128)): a proper docs site for install, self-hosting, Bots, routines and the Vault.

## Later / exploring

- **A sandboxed desktop per Bot** ([#37](https://github.com/swk-tools/threebot/issues/37)): watch a Bot work, or take control, on this machine or a linked one.
- **1Password as an optional Vault source:** read logins from a dedicated 1Password vault through a service account.

## Not planned

- **A hosted cloud version.** Threebot runs where your T3 Code runs.
- **Features that duplicate T3 Code itself.** Those belong upstream in [pingdotgg/t3code](https://github.com/pingdotgg/t3code).

## Help wanted

Issues labelled [`help wanted`](https://github.com/swk-tools/threebot/labels/help%20wanted) and [`good first issue`](https://github.com/swk-tools/threebot/labels/good%20first%20issue) are open for anyone. For something bigger, open an issue with a short proposal first, like #174 did, and you'll get a yes or no before you build it.

## How changes ship

PRs that are ready for review are reviewed, tested and merged every day. Each day's merges go out together in one release, with notes that credit everyone who contributed. Security fixes ship right away.
