# orca-relay

A minimal relay that passes messages between Orca and an outside MCP agent (first, OpenAI's Dot). It wraps every message in a directional envelope (v3 to Dot, v2 to Orca), keeps the Events subscription that Dot needs, drops exact duplicates by message id, and appends every message to a log. Nothing else.

- Orca → Dot: an agent sends text with `send`. The relay identifies the original request and any question being answered, adds the reply ID as a footer and notifies Dot's subscription. Dot reads it with `get_message`.
- Dot → Orca: Dot calls `post_message`. The relay resolves the first line to the original request and sends the envelope directly to its optional `reply_to` chat, terminal or bot as Orca agent mail. A `bot:<name or id>` receiver targets the current Home chat. Unknown requests and requests without a receiver use `default_reply_to` in `attach.json` if configured. Failed mail is logged and never resent. The default receiver gets one failure notice without the Dot body. The requester can read the log with `dot-send answer <R>`.
- A request sent with `"delivery":"none"` is record-only: replies to it are saved to the log with a `record_only` row and mailed to nobody, not even the default receiver. It cannot be combined with `reply_to`. Stall notices and repeated notifications still apply.
- If Dot does not read a request within 3 minutes, or reads it but posts nothing within 10 minutes of the last notification, the relay repeats the notification. Each happens at most once per request.
- A bad message is rejected alone. The relay keeps running, and launchd restarts it after a crash.

Usage (Japanese): [docs/mini-ja.md](docs/mini-ja.md). License: MIT.
