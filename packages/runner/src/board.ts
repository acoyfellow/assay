import { appendFileSync } from "node:fs";

export type BoardPost = {
  readonly n: number;
  readonly from: string;
  readonly kind: string;
  readonly at: number;
  readonly text: string;
};

export type MessageBoard = {
  readonly post: (from: string, text: string, kind?: string) => BoardPost;
  readonly since: (after: number, excluding: string) => ReadonlyArray<BoardPost>;
  readonly waitSince: (
    after: number,
    excluding: string,
    minCount: number,
    waitMs: number,
  ) => Promise<ReadonlyArray<BoardPost>>;
  readonly all: () => ReadonlyArray<BoardPost>;
};

const MAX_TEXT = 4_000;
const MAX_WAIT_MS = 30_000;

export const makeBoard = (logFile: string): MessageBoard => {
  const posts: BoardPost[] = [];
  const waiters = new Set<() => void>();
  const since = (after: number, excluding: string) =>
    posts.filter((entry) => entry.n > after && entry.from !== excluding);

  return {
    post: (from, text, kind = "note") => {
      const entry = {
        n: posts.length + 1,
        from,
        kind: kind.trim() || "note",
        at: Date.now(),
        text: text.slice(0, MAX_TEXT),
      };
      posts.push(entry);
      appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
      for (const wake of [...waiters]) wake();
      return entry;
    },
    since,
    waitSince: (after, excluding, minCount, waitMs) => {
      const target = Math.max(1, minCount);
      const bounded = Math.max(0, Math.min(MAX_WAIT_MS, waitMs));
      const initial = since(after, excluding);
      if (bounded === 0 || initial.length >= target) return Promise.resolve(initial);
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(since(after, excluding));
        };
        const check = () => {
          if (since(after, excluding).length >= target) finish();
        };
        const timer = setTimeout(finish, bounded);
        waiters.add(check);
      });
    },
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
      const body = (await request.json().catch(() => ({}))) as { text?: unknown; kind?: unknown };
      if (typeof body.text !== "string" || body.text.trim() === "")
        return Response.json({ error: "send { text }" }, { status: 400 });
      const kind = typeof body.kind === "string" ? body.kind : "note";
      return Response.json(board.post(seat, body.text, kind));
    }
    if (request.method === "GET" && url.pathname === "/board/read") {
      const after = Number(url.searchParams.get("after") ?? 0);
      const waitSeconds = Number(url.searchParams.get("wait") ?? 0);
      const minPosts = Number(url.searchParams.get("min") ?? 1);
      const posts = await board.waitSince(
        Number.isFinite(after) ? after : 0,
        seat,
        Number.isFinite(minPosts) ? minPosts : 1,
        Number.isFinite(waitSeconds) ? waitSeconds * 1000 : 0,
      );
      return Response.json({ you: seat, posts, total: board.all().length });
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
    idleTimeout: 0,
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
