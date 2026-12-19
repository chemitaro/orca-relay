# orca-relay

A minimal relay that passes messages between Orca and an outside MCP agent (first, OpenAI's Dot). It wraps every message in a fixed envelope (v2), keeps the Events subscription that Dot needs, drops exact duplicates by message id, and appends every message to a log. Nothing else.

- Orca → Dot: an agent sends text with `send`. The relay wraps it and notifies Dot's subscription. Dot reads it with `get_message`.
- Dot → Orca: Dot calls `post_message`. The relay resolves the first line to the original request and sends the envelope directly to its optional `reply_to` chat, terminal or bot as Orca agent mail. A `bot:<name or id>` receiver targets the current Home chat and never uses `agent send`. If chat mail fails, the relay tries `agent send` in the same chat before using the default receiver. Unknown or failed routes use `default_reply_to` in `attach.json` if configured. The append-only log retains routes and delivery outcomes.
- A bad message is rejected alone. The relay keeps running, and launchd restarts it after a crash.

Usage (Japanese): [docs/mini-ja.md](docs/mini-ja.md). License: MIT.
