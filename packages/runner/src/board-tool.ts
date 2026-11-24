type ToolText = { type: "text"; text: string };
type ToolResult = { content: ToolText[]; details: unknown };
type ToolSpec = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (id: string, params: { text?: string }) => Promise<ToolResult>;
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

type Post = { n: number; from: string; text: string };

const call = async (path: string, init?: RequestInit) => {
  const response = await fetch(`${url}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-assay-seat-key": key },
  });
  return (await response.json()) as { posts?: Post[]; n?: number; error?: string };
};

const unread = async () => {
  const result = await call(`/board/read?after=${seen}`);
  const posts = result.posts ?? [];
  for (const post of posts) seen = Math.max(seen, post.n);
  return posts;
};

const render = (posts: ReadonlyArray<Post>) =>
  posts.length === 0
    ? "No new posts."
    : posts.map((post) => `#${post.n} ${post.from}: ${post.text}`).join("\n\n");

const postTool: ToolSpec = {
  name: "board_post",
  label: "Board post",
  description:
    "Post a message to the shared board that every other agent on this run can read. Your name is added for you.",
  parameters: {
    type: "object",
    properties: { text: { type: "string", description: "Message, plain text or Markdown" } },
    required: ["text"],
  },
  async execute(_id, params) {
    const result = await call("/board/post", { method: "POST", body: JSON.stringify({ text: params.text }) });
    return { content: [{ type: "text", text: result.error ?? `posted #${result.n}` }], details: result };
  },
};

const readTool: ToolSpec = {
  name: "board_read",
  label: "Board read",
  description: "Read posts from the other agents that you have not seen yet.",
  parameters: { type: "object", properties: {} },
  async execute() {
    const posts = await unread();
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
