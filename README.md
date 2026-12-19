# orca-relay

A minimal relay that passes messages between Orca and an outside MCP agent (first, OpenAI's Dot). It wraps every message in a fixed envelope (v2), keeps the Events subscription that Dot needs, drops exact duplicates by message id, and appends every message to a log. Nothing else.

- Orca → Dot: the fixed chat's agent sends text with `send`. The relay wraps it and notifies Dot's subscription. Dot reads it with `get_message`.
- Dot → Orca: Dot calls `post_message`. The relay wraps it and runs the Orca Automation. The fixed chat's agent shows it with `receive`.
- A bad message is rejected alone. The relay keeps running, and launchd restarts it after a crash.

Usage (Japanese): [docs/mini-ja.md](docs/mini-ja.md). License: MIT.
