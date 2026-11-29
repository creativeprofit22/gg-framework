import http from "node:http";
import type { AddressInfo } from "node:net";

/** A recorded request to the fake kie.ai server. `path` is the raw, undecoded URL. */
export interface FakeKieRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** The exact bytes received, for multipart and other binary bodies. */
  rawBody: Buffer;
}

export interface FakeKieReply {
  status?: number;
  headers?: Record<string, string>;
  /** Sent as JSON unless it is already a string or a Buffer (sent as raw bytes). */
  body: unknown;
}

export type FakeKieHandler = (request: FakeKieRequest) => FakeKieReply | Promise<FakeKieReply>;

export interface FakeKieServer {
  baseUrl: string;
  requests: FakeKieRequest[];
  /** Answer a route with a handler, or with queued replies (the last one repeats). */
  route(method: string, path: string, reply: FakeKieHandler | FakeKieReply[]): void;
  close(): Promise<void>;
}

/** kie.ai's usual envelope: `{ code, msg, data }`, always over HTTP 200. */
export function kieOk(data: unknown): FakeKieReply {
  return { body: { code: 200, msg: "success", data } };
}

export function kieFail(code: number, msg: string, status = 200): FakeKieReply {
  return { status, body: { code, msg, data: null } };
}

/** Start a local fake kie.ai on 127.0.0.1 with a free port. Unknown routes answer 404. */
export async function startFakeKie(): Promise<FakeKieServer> {
  const routes = new Map<string, FakeKieHandler>();
  const requests: FakeKieRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      const recorded: FakeKieRequest = {
        method: req.method ?? "GET",
        path: req.url ?? "/",
        authorization: req.headers.authorization,
        headers: req.headers,
        body: rawBody.toString("utf8"),
        rawBody,
      };
      requests.push(recorded);
      const handler = routes.get(`${recorded.method} ${recorded.path}`);
      void Promise.resolve(
        handler ? handler(recorded) : { status: 404, body: { code: 404, msg: "Not found" } },
      )
        .then((reply) => {
          const text =
            typeof reply.body === "string" || Buffer.isBuffer(reply.body)
              ? reply.body
              : JSON.stringify(reply.body);
          res.writeHead(reply.status ?? 200, {
            "Content-Type": "application/json",
            ...reply.headers,
          });
          res.end(text);
        })
        .catch((err: unknown) => {
          res.writeHead(500);
          res.end(String(err));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    route(method, path, reply) {
      if (typeof reply === "function") {
        routes.set(`${method} ${path}`, reply);
        return;
      }
      const queue = [...reply];
      routes.set(`${method} ${path}`, () => (queue.length > 1 ? queue.shift()! : queue[0]!));
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
