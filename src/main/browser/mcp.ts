// A Model Context Protocol server (Streamable HTTP, JSON responses only) on 127.0.0.1 that
// hands the agent CLIs Harness's own tools. Each session gets its own address: the path holds a
// random token that says which session is calling, so an agent only reaches its own browser.
import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Tool, ToolResult } from "./tools";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 4 * 1024 * 1024;

export interface McpHandler {
  tools(): Tool[];
  call(sessionId: string, name: string, args: unknown): Promise<ToolResult>;
  instructions: string;
}

export class McpServer {
  private server?: http.Server;
  private port?: Promise<number>;
  private tokens = new Map<string, string>();
  private sessions = new Map<string, string>();

  constructor(private handler: McpHandler) {}

  /** The address a session's agent connects to. Starts the server the first time. */
  async url(sessionId: string): Promise<string> {
    const port = await this.listen();
    let token = this.sessions.get(sessionId);
    if (!token) {
      token = randomBytes(24).toString("base64url");
      this.sessions.set(sessionId, token);
      this.tokens.set(token, sessionId);
    }
    return `http://127.0.0.1:${port}/mcp/${token}`;
  }

  close() {
    this.server?.close();
  }

  private listen(): Promise<number> {
    this.port ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => void this.serve(req, res));
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
      this.server = server;
    });
    return this.port;
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse) {
    const m = /^\/mcp\/([A-Za-z0-9_-]+)\/?$/.exec(req.url?.split("?")[0] ?? "");
    const sessionId = m ? this.tokens.get(m[1]) : undefined;
    // Only local clients that know a session's token; no browser pages (DNS rebinding).
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!sessionId || !["127.0.0.1", "localhost"].includes(host) || req.headers.origin) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(200).end();
      return;
    }
    if (req.method !== "POST") {
      // No server-to-client stream: everything is a reply to a request.
      res.writeHead(405, { Allow: "POST, DELETE" }).end();
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return json(res, 400, rpcError(null, -32700, "Parse error"));
    }
    const batch = Array.isArray(body);
    const messages = (batch ? body : [body]) as any[];
    const replies: unknown[] = [];
    for (const msg of messages) {
      const reply = await this.handle(sessionId, msg);
      if (reply) replies.push(reply);
    }
    if (replies.length === 0) {
      res.writeHead(202).end();
      return;
    }
    json(res, 200, batch ? replies : replies[0]);
  }

  /** One JSON-RPC message; notifications get no reply. */
  private async handle(sessionId: string, msg: any): Promise<unknown> {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return rpcError(msg?.id ?? null, -32600, "Invalid request");
    const { id, method, params } = msg;
    if (id === undefined || id === null) return undefined;
    switch (method) {
      case "initialize": {
        const asked = String(params?.protocolVersion ?? "");
        return rpcResult(id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "harness", title: "Harness", version: "1.0.0" },
          instructions: this.handler.instructions,
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, {
          tools: this.handler.tools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
        });
      case "tools/call": {
        const name = String(params?.name ?? "");
        if (!this.handler.tools().some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
        return rpcResult(id, await this.handler.call(sessionId, name, params?.arguments ?? {}));
      }
      case "resources/list":
        return rpcResult(id, { resources: [] });
      case "prompts/list":
        return rpcResult(id, { prompts: [] });
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
