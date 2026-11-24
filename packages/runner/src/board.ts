import { appendFileSync } from "node:fs";

export type BoardPost = {
  readonly n: number;
  readonly from: string;
  readonly at: number;
  readonly text: string;
};

export type MessageBoard = {
  readonly post: (from: string, text: string) => BoardPost;
  readonly since: (after: number, excluding: string) => ReadonlyArray<BoardPost>;
  readonly all: () => ReadonlyArray<BoardPost>;
};

const MAX_TEXT = 4_000;

export const makeBoard = (logFile: string): MessageBoard => {
  const posts: BoardPost[] = [];
  return {
    post: (from, text) => {
      const entry = { n: posts.length + 1, from, at: Date.now(), text: text.slice(0, MAX_TEXT) };
      posts.push(entry);
      appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
      return entry;
    },
    since: (after, excluding) => posts.filter((entry) => entry.n > after && entry.from !== excluding),
    all: () => posts,
  };
};

export const boardRoutes =
  (board: MessageBoard, seatOf: (key: string) => string | null) => async (request: Request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/board")) return null;
    const seat = seatOf(request.headers.get("x-assay-seat-key") ?? "");
    if (seat === null) return Response.json({ error: "unknown seat key" }, { status: 403 });
    if (request.method === "POST" && url.pathname === "/board/post") {
      const body = (await request.json().catch(() => ({}))) as { text?: unknown };
      if (typeof body.text !== "string" || body.text.trim() === "")
        return Response.json({ error: "send { text }" }, { status: 400 });
      return Response.json(board.post(seat, body.text));
    }
    if (request.method === "GET" && url.pathname === "/board/read") {
      const after = Number(url.searchParams.get("after") ?? 0);
      return Response.json({ you: seat, posts: board.since(Number.isFinite(after) ? after : 0, seat) });
    }
    return Response.json({ error: "no such board route" }, { status: 404 });
  };

export type BoardServer = {
  readonly url: string;
  readonly keyFor: (seat: string) => string;
  readonly board: MessageBoard;
  readonly stop: () => void;
};

export const startBoard = (logFile: string): BoardServer => {
  const board = makeBoard(logFile);
  const keys = new Map<string, string>();
  const routes = boardRoutes(board, (key) => keys.get(key) ?? null);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => (await routes(request)) ?? new Response("not found", { status: 404 }),
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    board,
    keyFor: (seat) => {
      const key = crypto.randomUUID();
      keys.set(key, seat);
      return key;
    },
    stop: () => server.stop(true),
  };
};
