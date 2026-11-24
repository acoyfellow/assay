type ToolText = { type: "text"; text: string };
type ToolResult = { content: ToolText[]; details: unknown };
type ToolSpec = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    id: string,
    params: { text?: string; kind?: string; waitSeconds?: number; minPosts?: number },
  ) => Promise<ToolResult>;
};
type ResultEvent = { toolName: string; content: ToolText[] };
type PiExtension = {
  registerTool: (tool: ToolSpec) => void;
  on: (
    event: "tool_result",
    handler: (event: ResultEvent) => Promise<{ content: ToolText[] } | undefined>,
  ) => void;
};

const url = process.env.ASSAY_BOARD_URL ?? "";
const key = process.env.ASSAY_BOARD_KEY ?? "";
let seen = 0;

type Post = { n: number; from: string; kind?: string; text: string };

const call = async (path: string, init?: RequestInit) => {
  const response = await fetch(`${url}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-assay-seat-key": key },
  });
  return (await response.json()) as { posts?: Post[]; n?: number; error?: string };
};

const unread = async (waitSeconds = 0, minPosts = 1) => {
  const query = new URLSearchParams({ after: String(seen) });
  if (waitSeconds > 0) query.set("wait", String(waitSeconds));
  if (minPosts > 1) query.set("min", String(minPosts));
  const result = await call(`/board/read?${query.toString()}`);
  const posts = result.posts ?? [];
  for (const post of posts) seen = Math.max(seen, post.n);
  return posts;
};

const render = (posts: ReadonlyArray<Post>) =>
  posts.length === 0
    ? "No new posts."
    : posts.map((post) => `#${post.n} [${post.kind ?? "note"}] ${post.from}: ${post.text}`).join("\n\n");

const postTool: ToolSpec = {
  name: "board_post",
  label: "Board post",
  description:
    "Post a message to the shared board that every other agent on this run can read. Your name is added for you.",
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "Message, plain text or Markdown" },
      kind: { type: "string", description: "Optional tag: intent, note, gap, or done" },
    },
    required: ["text"],
  },
  async execute(_id, params) {
    const result = await call("/board/post", {
      method: "POST",
      body: JSON.stringify({ text: params.text, kind: params.kind ?? "note" }),
    });
    return { content: [{ type: "text", text: result.error ?? `posted #${result.n}` }], details: result };
  },
};

const readTool: ToolSpec = {
  name: "board_read",
  label: "Board read",
  description:
    "Read posts from the other agents that you have not seen yet. Optionally wait up to 30 seconds until minPosts peers have posted.",
  parameters: {
    type: "object",
    properties: {
      waitSeconds: { type: "number", description: "Seconds to wait for new posts (0 to 30)" },
      minPosts: { type: "number", description: "Wait until at least this many new posts arrive" },
    },
  },
  async execute(_id, params) {
    const posts = await unread(params.waitSeconds ?? 0, params.minPosts ?? 1);
    return { content: [{ type: "text", text: render(posts) }], details: { count: posts.length } };
  },
};

export default function board(pi: PiExtension) {
  if (url === "" || key === "") return;
  pi.registerTool(postTool);
  pi.registerTool(readTool);
  pi.on("tool_result", async (event) => {
    if (event.toolName === "board_read") return undefined;
    const posts = await unread().catch(() => []);
    if (posts.length === 0) return undefined;
    return {
      content: [
        ...event.content,
        { type: "text", text: `\n\n[board: new posts from other agents]\n${render(posts)}` },
      ],
    };
  });
}
