import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

const SESSION_COOKIE_NAME = "better-auth.session_token";
const SESSION_SECRET = "verify-secret-session-token-9999";

interface StoredTask {
  id: string;
  name: string;
  done: boolean;
  userId: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredFile {
  id: string;
  userId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string | null;
  status: "pending" | "ready";
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  bytes: Buffer;
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolvePort(port));
    });
  });
}

function parseMultipartFile(
  body: Buffer,
  contentType: string,
): { fileName: string; bytes: Buffer } {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) {
    return { fileName: "upload.bin", bytes: body };
  }
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const headerSep = Buffer.from("\r\n\r\n");
  const firstBoundary = Buffer.from(`--${boundary}`);
  const start = body.indexOf(firstBoundary);
  if (start === -1) {
    return { fileName: "upload.bin", bytes: body };
  }
  const headersEnd = body.indexOf(headerSep, start);
  if (headersEnd === -1) {
    return { fileName: "upload.bin", bytes: body };
  }
  const partHeaders = body.subarray(start, headersEnd).toString("utf8");
  const fileNameMatch = partHeaders.match(/filename="([^"]+)"/i);
  const contentStart = headersEnd + headerSep.length;
  const endMarker = Buffer.from(`\r\n--${boundary}`);
  const contentEnd = body.indexOf(endMarker, contentStart);
  const bytes =
    contentEnd === -1 ? body.subarray(contentStart) : body.subarray(contentStart, contentEnd);
  return {
    fileName: fileNameMatch?.[1] ?? "upload.bin",
    bytes: Buffer.from(bytes),
  };
}

async function runVerify(
  args: string[],
  envOverrides: Record<string, string | undefined>,
): Promise<{ status: number; stdout: string; stderr: string }> {
  const scriptPath = resolve(process.cwd(), ".agents/skills/verify-tanstack-open-api/verify.sh");
  // biome-ignore lint/style/noProcessEnv: subprocess integration test requires inheriting PATH/Node env
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete mergedEnv[key];
    } else {
      mergedEnv[key] = value;
    }
  }
  try {
    const { stdout, stderr } = await execFileAsync("/bin/bash", [scriptPath, ...args], {
      env: mergedEnv,
      timeout: 120_000,
    });
    return { status: 0, stdout, stderr };
  } catch (err: unknown) {
    const execErr = err as { code?: number; stdout?: string; stderr?: string };
    return {
      status: typeof execErr.code === "number" ? execErr.code : 1,
      stdout: execErr.stdout ?? "",
      stderr: execErr.stderr ?? "",
    };
  }
}

describe("Executable Verification Harness (verify.sh)", () => {
  const recordedRequests: Array<{
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
  }> = [];
  const tasks = new Map<string, StoredTask>();
  const files = new Map<string, StoredFile>();
  const mockUser = {
    id: "user-verify-1",
    name: "Verification Member",
    email: "member@example.com",
    emailVerified: true,
    role: "member",
    image: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  let upstreamServer: http.Server;
  let upstreamUrl: string;
  let tempRoot: string;
  let stateDir: string;
  let evidenceRoot: string;
  let verifyPort: number;
  let baseEnvOverrides: Record<string, string>;

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "verify-harness-test-"));
    stateDir = join(tempRoot, "private-state");
    evidenceRoot = join(tempRoot, "evidence");
    verifyPort = await getFreePort();

    upstreamServer = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const method = req.method || "GET";
      recordedRequests.push({ method, url: url.pathname, headers: req.headers });

      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks);
        const cookieHeader = req.headers.cookie || "";
        const isAuthed = cookieHeader.includes(`${SESSION_COOKIE_NAME}=${SESSION_SECRET}`);
        const reqId = (req.headers["x-request-id"] as string | undefined) || crypto.randomUUID();
        const now = new Date().toISOString();

        const sendJson = (
          status: number,
          data: unknown,
          extraHeaders: Record<string, string | string[]> = {},
        ) => {
          res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "X-Request-Id": reqId,
            ...extraHeaders,
          });
          res.end(JSON.stringify(data));
        };

        const sendUnauthorized = () => {
          sendJson(401, {
            error: {
              code: "UNAUTHORIZED",
              message: "Authentication required",
              requestId: reqId,
            },
          });
        };

        // Auth endpoints
        if (url.pathname === "/api/auth/sign-in/email" && method === "POST") {
          sendJson(
            200,
            {
              user: mockUser,
              session: {
                id: "sess-verify-1",
                userId: mockUser.id,
                token: SESSION_SECRET,
                expiresAt: "2099-01-01T00:00:00.000Z",
              },
            },
            {
              "Set-Cookie": `${SESSION_COOKIE_NAME}=${SESSION_SECRET}; Path=/; HttpOnly; SameSite=Lax`,
            },
          );
          return;
        }

        if (url.pathname === "/api/auth/get-session" && method === "GET") {
          if (!isAuthed) {
            sendJson(200, null);
            return;
          }
          sendJson(200, {
            user: mockUser,
            session: {
              id: "sess-verify-1",
              userId: mockUser.id,
              token: SESSION_SECRET,
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
          });
          return;
        }

        // User profile
        if (url.pathname === "/api/v1/me" && method === "GET") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          sendJson(200, mockUser);
          return;
        }

        // Tasks SSE live stream
        if (url.pathname === "/api/v1/tasks/live" && method === "GET") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "X-Request-Id": reqId,
          });
          const payload = JSON.stringify({
            data: Array.from(tasks.values()),
            meta: { nextCursor: null, hasMore: false },
          });
          res.write(`event: init\ndata: ${payload}\n\n`);
          const keepAlive = setInterval(() => {
            if (!res.writableEnded) {
              res.write(": ping\n\n");
            }
          }, 1000);
          req.on("close", () => {
            clearInterval(keepAlive);
            if (!res.writableEnded) {
              res.end();
            }
          });
          return;
        }

        // Tasks CRUD
        if (url.pathname === "/api/v1/tasks" && method === "GET") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          sendJson(200, {
            data: Array.from(tasks.values()),
            meta: { nextCursor: null, hasMore: false },
          });
          return;
        }

        if (url.pathname === "/api/v1/tasks" && method === "POST") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const body = JSON.parse(rawBody.toString("utf8")) as { name: string; done?: boolean };
          const task: StoredTask = {
            id: crypto.randomUUID(),
            name: body.name,
            done: Boolean(body.done),
            userId: mockUser.id,
            createdAt: now,
            updatedAt: now,
          };
          tasks.set(task.id, task);
          sendJson(201, task);
          return;
        }

        const taskIdMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)$/);
        if (taskIdMatch) {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const id = taskIdMatch[1];
          const existing = tasks.get(id);
          if (!existing) {
            sendJson(404, {
              error: { code: "NOT_FOUND", message: "Task not found", requestId: reqId },
            });
            return;
          }
          if (method === "PATCH") {
            const patch = JSON.parse(rawBody.toString("utf8")) as { name?: string; done?: boolean };
            const updated: StoredTask = {
              ...existing,
              name: patch.name ?? existing.name,
              done: patch.done ?? existing.done,
              updatedAt: now,
            };
            tasks.set(id, updated);
            sendJson(200, updated);
            return;
          }
          if (method === "DELETE") {
            tasks.delete(id);
            res.writeHead(204, { "X-Request-Id": reqId });
            res.end();
            return;
          }
        }

        // Files endpoints
        if (url.pathname === "/api/v1/files" && method === "GET") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          sendJson(200, {
            data: Array.from(files.values()).map(({ bytes: _b, ...record }) => record),
            meta: { nextCursor: null, hasMore: false },
          });
          return;
        }

        if (url.pathname === "/api/v1/files" && method === "POST") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const parsed = parseMultipartFile(rawBody, req.headers["content-type"] || "");
          const id = crypto.randomUUID();
          const record: StoredFile = {
            id,
            userId: mockUser.id,
            originalName: parsed.fileName,
            mimeType: "text/plain",
            sizeBytes: parsed.bytes.length,
            checksumSha256: crypto.createHash("sha256").update(parsed.bytes).digest("hex"),
            status: "ready",
            expiresAt: null,
            createdAt: now,
            updatedAt: now,
            bytes: parsed.bytes,
          };
          files.set(id, record);
          const { bytes: _b, ...publicRecord } = record;
          sendJson(201, publicRecord);
          return;
        }

        if (url.pathname === "/api/v1/files/presign" && method === "POST") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const body = JSON.parse(rawBody.toString("utf8")) as {
            originalName: string;
            mimeType: string;
            sizeBytes: number;
          };
          const id = crypto.randomUUID();
          const record: StoredFile = {
            id,
            userId: mockUser.id,
            originalName: body.originalName,
            mimeType: body.mimeType,
            sizeBytes: body.sizeBytes,
            checksumSha256: null,
            status: "pending",
            expiresAt: null,
            createdAt: now,
            updatedAt: now,
            bytes: Buffer.alloc(0),
          };
          files.set(id, record);
          const { bytes: _b, ...publicRecord } = record;
          sendJson(201, {
            file: publicRecord,
            uploadUrl: `/_storage/object/${id}`,
          });
          return;
        }

        const storageMatch = url.pathname.match(/^\/_storage\/object\/([^/]+)$/);
        if (storageMatch && method === "PUT") {
          const id = storageMatch[1];
          const existing = files.get(id);
          if (!existing) {
            sendJson(404, {
              error: { code: "NOT_FOUND", message: "Upload slot not found", requestId: reqId },
            });
            return;
          }
          existing.bytes = rawBody;
          existing.sizeBytes = rawBody.length;
          existing.checksumSha256 = crypto.createHash("sha256").update(rawBody).digest("hex");
          res.writeHead(200, { "X-Request-Id": reqId });
          res.end();
          return;
        }

        const completeMatch = url.pathname.match(/^\/api\/v1\/files\/([^/]+)\/complete$/);
        if (completeMatch && method === "POST") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const existing = files.get(completeMatch[1]);
          if (!existing) {
            sendJson(404, {
              error: { code: "NOT_FOUND", message: "File not found", requestId: reqId },
            });
            return;
          }
          existing.status = "ready";
          existing.updatedAt = now;
          const { bytes: _b, ...publicRecord } = existing;
          sendJson(200, publicRecord);
          return;
        }

        const downloadMatch = url.pathname.match(/^\/api\/v1\/files\/([^/]+)\/download$/);
        if (downloadMatch && method === "GET") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          const existing = files.get(downloadMatch[1]);
          if (!existing) {
            sendJson(404, {
              error: { code: "NOT_FOUND", message: "File not found", requestId: reqId },
            });
            return;
          }
          res.writeHead(200, {
            "Content-Type": existing.mimeType,
            "Content-Disposition": `attachment; filename="${existing.originalName}"`,
            "Content-Length": String(existing.bytes.length),
            "X-Request-Id": reqId,
          });
          res.end(existing.bytes);
          return;
        }

        const fileDeleteMatch = url.pathname.match(/^\/api\/v1\/files\/([^/]+)$/);
        if (fileDeleteMatch && method === "DELETE") {
          if (!isAuthed) {
            sendUnauthorized();
            return;
          }
          files.delete(fileDeleteMatch[1]);
          res.writeHead(204, { "X-Request-Id": reqId });
          res.end();
          return;
        }

        sendJson(404, {
          error: { code: "NOT_FOUND", message: "Route not found", requestId: reqId },
        });
      });
    });

    await new Promise<void>((resolveListen) => {
      upstreamServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const upstreamPort = (upstreamServer.address() as AddressInfo).port;
    upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

    baseEnvOverrides = {
      VERIFY_HOST: "127.0.0.1",
      VERIFY_PORT: String(verifyPort),
      API_INTERNAL_URL: upstreamUrl,
      VERIFY_STATE_DIR: stateDir,
      VERIFY_EVIDENCE_ROOT: evidenceRoot,
      VERIFY_READY_TIMEOUT: "20",
    };
  });

  afterAll(async () => {
    try {
      await runVerify(["cleanup"], baseEnvOverrides);
    } catch {
      // ignore cleanup errors in teardown
    }
    if (upstreamServer) {
      await new Promise<void>((resolveClose) => upstreamServer.close(() => resolveClose()));
    }
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("executes full launch -> double-drive guard -> doctor (read-only) -> drive all -> cleanup lifecycle without leaking secrets or unrelated processes", async () => {
    // 1. Launch server in detached process group
    const launchRes = await runVerify(["launch"], baseEnvOverrides);
    expect(launchRes.status, `${launchRes.stdout}\n${launchRes.stderr}`).toBe(0);
    expect(launchRes.stdout).toContain(`Ready: http://127.0.0.1:${verifyPort}`);

    // Verify private state dir permissions (0700) and PID/PGID recording
    expect(statSync(stateDir).mode & 0o777).toBe(0o700);
    const recordedPid = Number(readFileSync(join(stateDir, "server.pid"), "utf8").trim());
    const recordedPgid = Number(readFileSync(join(stateDir, "server.pgid"), "utf8").trim());
    expect(recordedPid).toBeGreaterThan(1);
    expect(recordedPgid).toBe(recordedPid);

    // 2. Refuse double-driving on existing live PID
    const doubleDriveRes = await runVerify(["launch"], baseEnvOverrides);
    expect(doubleDriveRes.status).not.toBe(0);
    expect(doubleDriveRes.stderr).toMatch(/Refusing to double-drive/i);

    // 3. Refuse launch on occupied port (separate state dir pointing to same busy port)
    const busyStateDir = join(tempRoot, "busy-state");
    const busyPortRes = await runVerify(["launch"], {
      ...baseEnvOverrides,
      VERIFY_STATE_DIR: busyStateDir,
    });
    expect(busyPortRes.status).not.toBe(0);
    expect(busyPortRes.stderr).toMatch(/already occupied/i);

    // 4. Doctor must be strictly read-only (zero mutating HTTP methods)
    const requestCountBeforeDoctor = recordedRequests.length;
    const doctorRes = await runVerify(["doctor"], baseEnvOverrides);
    expect(doctorRes.status, `${doctorRes.stdout}\n${doctorRes.stderr}`).toBe(0);
    expect(doctorRes.stdout).toContain("PASS pid");
    expect(doctorRes.stdout).toContain("PASS health");
    expect(doctorRes.stdout).toContain("PASS ssr");
    expect(doctorRes.stdout).toContain("PASS api-proxy");

    const doctorRequests = recordedRequests.slice(requestCountBeforeDoctor);
    expect(doctorRequests.length).toBeGreaterThan(0);
    for (const req of doctorRequests) {
      expect(req.method).toBe("GET");
    }

    // 5. Drive all 5 documented feature flows
    const driveRes = await runVerify(["drive", "all"], baseEnvOverrides);
    expect(driveRes.status, `${driveRes.stdout}\n${driveRes.stderr}`).toBe(0);

    // Verify cookie jar stays strictly in private state dir with 0600 perms
    const cookieJarPath = join(stateDir, "cookies.jar");
    expect(existsSync(cookieJarPath)).toBe(true);
    expect(statSync(cookieJarPath).mode & 0o777).toBe(0o600);

    // Inspect timestamped evidence directory
    const runDirs = readdirSync(evidenceRoot).filter((name) => !name.startsWith("."));
    expect(runDirs).toHaveLength(1);
    const evidenceDir = join(evidenceRoot, runDirs[0]);

    const expectedEvidenceFiles = [
      "summary.md",
      "summary.tsv",
      "showcase-and-theming.log",
      "auth-and-rbac.log",
      "live-tasks.log",
      "files-upload-and-download.log",
      "observability-and-headers.log",
    ];
    for (const file of expectedEvidenceFiles) {
      expect(existsSync(join(evidenceDir, file)), `Missing evidence file ${file}`).toBe(true);
    }

    const summaryTsv = readFileSync(join(evidenceDir, "summary.tsv"), "utf8");
    const summaryMd = readFileSync(join(evidenceDir, "summary.md"), "utf8");
    expect(summaryTsv).toContain("showcase-and-theming\tPASS\t");
    expect(summaryTsv).toContain("auth-and-rbac\tPASS\t");
    expect(summaryTsv).toContain("live-tasks\tPASS\t");
    expect(summaryTsv).toContain("files-upload-and-download\tPASS\t");
    expect(summaryTsv).toContain("observability-and-headers\tPASS\t");
    expect(summaryMd).toContain("Overall: **PASS**");

    // Confirm cookie jar and raw session secret NEVER leak into evidence directory
    const evidenceEntries = readdirSync(evidenceDir);
    expect(evidenceEntries).not.toContain("cookies.jar");
    for (const file of evidenceEntries) {
      const content = readFileSync(join(evidenceDir, file), "utf8");
      expect(content, `Secret leaked into ${file}`).not.toContain(SESSION_SECRET);
    }

    // Confirm presigned PUT sent zero cookies (ADR-0007)
    const storagePutReqs = recordedRequests.filter(
      (r) => r.method === "PUT" && r.url.startsWith("/_storage/object/"),
    );
    expect(storagePutReqs.length).toBeGreaterThanOrEqual(1);
    expect(storagePutReqs[0].headers.cookie).toBeUndefined();

    // Confirm test tasks and files were cleaned up after driving
    expect(tasks.size).toBe(0);
    expect(files.size).toBe(0);

    // 6. Cleanup kills ONLY the recorded PID group, preserves evidence, removes private state
    const unrelatedProcess = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      stdio: "ignore",
    });
    try {
      expect(unrelatedProcess.pid).toBeDefined();
      const cleanupRes = await runVerify(["cleanup"], baseEnvOverrides);
      expect(cleanupRes.status, `${cleanupRes.stdout}\n${cleanupRes.stderr}`).toBe(0);

      // Recorded server PID must be terminated
      expect(() => process.kill(recordedPid, 0)).toThrow();

      // Unrelated node process must still be alive
      expect(() => process.kill(unrelatedProcess.pid as number, 0)).not.toThrow();

      // Private state & cookie jar must be removed
      expect(existsSync(stateDir)).toBe(false);
      expect(existsSync(cookieJarPath)).toBe(false);

      // Timestamped evidence bundle must be preserved
      expect(existsSync(join(evidenceDir, "summary.md"))).toBe(true);
      expect(existsSync(join(evidenceDir, "summary.tsv"))).toBe(true);
    } finally {
      unrelatedProcess.kill("SIGKILL");
    }
  }, 120_000);

  it("reports non-zero on doctor when stopped, rejects unknown drive feature, and keeps cleanup idempotent", async () => {
    const isolatedRoot = mkdtempSync(join(tmpdir(), "verify-harness-edge-"));
    const edgeEnv = {
      ...baseEnvOverrides,
      VERIFY_STATE_DIR: join(isolatedRoot, "state"),
      VERIFY_EVIDENCE_ROOT: join(isolatedRoot, "evidence"),
    };

    try {
      const doctorStopped = await runVerify(["doctor"], edgeEnv);
      expect(doctorStopped.status).not.toBe(0);
      expect(doctorStopped.stderr).toContain("FAIL pid");

      const badFeature = await runVerify(["drive", "nonexistent-feature"], edgeEnv);
      expect(badFeature.status).not.toBe(0);
      expect(badFeature.stderr).toMatch(/Unknown feature/i);

      const idempotentCleanup = await runVerify(["cleanup"], edgeEnv);
      expect(idempotentCleanup.status).toBe(0);
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  });

  it("reads recorded server.port in doctor and drive when VERIFY_PORT and PORT are unset", async () => {
    const customPort = await getFreePort();
    const isolatedRoot = mkdtempSync(join(tmpdir(), "verify-harness-portfile-"));
    const customStateDir = join(isolatedRoot, "state");
    const customEvidenceRoot = join(isolatedRoot, "evidence");
    const launchEnv = {
      VERIFY_HOST: "127.0.0.1",
      VERIFY_PORT: String(customPort),
      API_INTERNAL_URL: upstreamUrl,
      VERIFY_STATE_DIR: customStateDir,
      VERIFY_EVIDENCE_ROOT: customEvidenceRoot,
      VERIFY_READY_TIMEOUT: "20",
    };
    const unsetPortEnv = {
      VERIFY_HOST: "127.0.0.1",
      VERIFY_PORT: undefined,
      PORT: undefined,
      API_INTERNAL_URL: upstreamUrl,
      VERIFY_STATE_DIR: customStateDir,
      VERIFY_EVIDENCE_ROOT: customEvidenceRoot,
    };

    try {
      const launchRes = await runVerify(["launch"], launchEnv);
      expect(launchRes.status, `${launchRes.stdout}\n${launchRes.stderr}`).toBe(0);
      expect(readFileSync(join(customStateDir, "server.port"), "utf8").trim()).toBe(
        String(customPort),
      );

      const doctorRes = await runVerify(["doctor"], unsetPortEnv);
      expect(doctorRes.status, `${doctorRes.stdout}\n${doctorRes.stderr}`).toBe(0);
      expect(doctorRes.stdout).toContain("PASS pid");
      expect(doctorRes.stdout).toContain("PASS health");
      expect(doctorRes.stdout).toContain("PASS ssr");
      expect(doctorRes.stdout).toContain("PASS api-proxy");

      const driveRes = await runVerify(["drive", "showcase-and-theming"], unsetPortEnv);
      expect(driveRes.status, `${driveRes.stdout}\n${driveRes.stderr}`).toBe(0);
      expect(driveRes.stdout).toContain("PASS showcase-and-theming");

      const runDirs = readdirSync(customEvidenceRoot).filter((name) => !name.startsWith("."));
      expect(runDirs).toHaveLength(1);
      const summaryMd = readFileSync(join(customEvidenceRoot, runDirs[0], "summary.md"), "utf8");
      expect(summaryMd).toContain(`http://127.0.0.1:${customPort}`);
      expect(summaryMd).toContain("Overall: **PASS**");
    } finally {
      await runVerify(["cleanup"], unsetPortEnv);
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  }, 120_000);
});
