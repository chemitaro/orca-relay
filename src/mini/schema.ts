import { z } from "zod";
export const ref = z.string().min(1).max(256);
const generation = z.int().positive();
export const dotLimit = 32768;
export const post = z.strictObject({
  context_ref: ref,
  client_msg_id: ref,
  kind: z.enum(["request", "message", "question", "answer", "progress", "result"]),
  text: z
    .string()
    .min(1)
    .refine((x) => x.isWellFormed() && Buffer.byteLength(x) <= dotLimit),
  task_ref: ref.optional(),
  reply_ref: ref.optional(),
  scope_ref: ref.optional(),
  response_due_at: z.iso.datetime({ offset: true }).optional(),
  processing_generation: generation.optional(),
  claim_ref: ref.optional(),
});
export type Post = z.infer<typeof post>;
export const tools = {
  post_message: post,
  list_pending: z
    .strictObject({ context_ref: ref })
    .describe(
      "過去24時間の未完了依頼と追加発言のIDを古い順に最大50件返します。本文はget_messageで取得してください。",
    ),
  get_receipts: z.strictObject({ original: ref }),
  get_message: z.strictObject({ message_id: ref }),
};
export const definitions = Object.entries(tools).map(([name, schema]) => ({
  name,
  inputSchema: z.toJSONSchema(schema, { io: "input" }),
  annotations: { readOnlyHint: name !== "post_message" },
}));

export const reference = z.strictObject({ request_ref: ref });
export const simplePost = reference.extend({
  kind: z.enum(["progress", "question", "result"]),
  text: post.shape.text,
});
const progress = {
  kind: z.literal("progress"),
  start: z.boolean().optional(),
  estimate_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/)
    .optional(),
};
export const dailySchemas = {
  ...tools,

  post_message: z.union([post.extend(progress), simplePost.extend(progress), post, simplePost]),
};
export const dailyDefinitions = definitions.map((item) => ({
  ...item,
  ...(item.name === "get_receipts"
    ? { description: "元依頼Rをoriginalに指定し、Dotの各投稿の保存とOrca配送を確認します。" }
    : {}),
  inputSchema: z.toJSONSchema(dailySchemas[item.name as keyof typeof dailySchemas], {
    io: "input",
  }),
}));
