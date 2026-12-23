import type { Entry } from "./relay.ts";

type Request = {
  original: string;
  webhookAt: number | null;
  posted: boolean;
  final: boolean;
  lastSupplementAt: number | null;
  supplementIds: string[];
  answerIds: string[];
};

// Unlike stall notices, discovery stays open through progress and questions.
export function pendingIndex() {
  const requests = new Map<string, Request>();
  const kinds = new Map<string, string>();
  const cancelled = new Set<string>();
  function record(entry: Entry) {
    if ("cancel" in entry) return void cancelled.add(entry.cancel);
    if ("cancelled" in entry) return void cancelled.add(entry.cancelled);
    if ("type" in entry && entry.type === "cancel") {
      const id = entry.original ?? entry.id;
      if (id) cancelled.add(id);
      return;
    }
    if ("status" in entry && ["cancel", "cancelled", "canceled"].includes(entry.status))
      return void cancelled.add(("original" in entry && entry.original) || entry.id);
    if ("key" in entry && entry.local && entry.lines[0]?.startsWith("Orca｜取消｜"))
      return void cancelled.add(entry.original ?? entry.id);
    if (!("original" in entry) || !entry.original || !("key" in entry || "webhookAt" in entry))
      return;
    const original = entry.original;
    let row = requests.get(original);
    if (!row) {
      row = {
        original,
        webhookAt: null,
        posted: false,
        final: false,
        lastSupplementAt: null,
        supplementIds: [],
        answerIds: [],
      };
      requests.set(original, row);
    }
    if ("key" in entry) {
      if (entry.local) {
        if (entry.id !== original) kinds.set(entry.id, entry.lines[0]?.split("｜")[1]);
      } else {
        row.posted = true;
        row.final ||= entry.lines[1]?.startsWith("Dot｜最終｜") ?? false;
        row.supplementIds = [];
        row.answerIds = [];
      }
      return;
    }
    if (entry.id === original) row.webhookAt = entry.webhookAt;
    else {
      const kind = kinds.get(entry.id);
      kinds.delete(entry.id);
      if (kind === "補足") {
        row.lastSupplementAt = entry.webhookAt;
        if (!entry.answered) row.supplementIds.push(entry.id);
      }
      if (kind === "回答" && !entry.answered) row.answerIds.push(entry.id);
    }
  }
  function list(now: number) {
    const cutoff = now - 86400000;
    const rows = Array.from(requests.values())
      .filter(
        (row) =>
          !cancelled.has(row.original) &&
          row.webhookAt !== null &&
          ((!row.final && row.webhookAt >= cutoff) ||
            (row.final &&
              row.supplementIds.length &&
              row.lastSupplementAt !== null &&
              row.lastSupplementAt >= cutoff)),
      )
      .sort((a, b) => Number(a.webhookAt) - Number(b.webhookAt));
    return {
      requests: rows.slice(0, 50).map(({ final: _, ...row }) => row),
      more: rows.length > 50,
    };
  }
  function refusal(root: string, id: string) {
    if (cancelled.has(root) || cancelled.has(id)) return "cancelled";
    const row = requests.get(root);
    if (!row) return "unknown_request";
    if (id === root ? !row.posted : row.final && row.supplementIds.includes(id)) return;
    return "already_started";
  }
  return { record, list, refusal };
}
