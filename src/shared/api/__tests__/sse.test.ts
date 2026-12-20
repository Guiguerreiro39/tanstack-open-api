import { describe, expect, it, vi } from "vitest";
import { consumeSseStream, parseSseBlock, type SseEvent } from "../sse";

function streamFromChunks(chunks: ReadonlyArray<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

describe("SSE Stream Utilities (src/shared/api/sse.ts)", () => {
  describe("parseSseBlock", () => {
    it("parses event, multi-line data, id, and retry fields while stripping at most one leading space", () => {
      const parsed = parseSseBlock(
        [
          ": comment line should be ignored",
          "event: delta",
          "id: evt-42",
          "retry: 2500",
          "data: first line",
          "data:  indented second line",
          "data:",
        ].join("\n"),
      );

      expect(parsed).toEqual({
        event: "delta",
        id: "evt-42",
        retry: 2500,
        data: "first line\n indented second line\n",
      });
    });

    it("defaults event type to 'message' when omitted and returns null for comment-only or empty blocks", () => {
      expect(parseSseBlock("data: hello world")).toEqual({
        event: "message",
        data: "hello world",
      });
      expect(parseSseBlock(": heartbeat")).toBeNull();
      expect(parseSseBlock("   \n\n  ")).toBeNull();
    });

    it("normalizes CRLF and standalone CR within a single block", () => {
      expect(parseSseBlock("event: update\r\ndata: line1\r\ndata: line2\r\n")).toEqual({
        event: "update",
        data: "line1\nline2",
      });
      expect(parseSseBlock("event: update\rdata: line1\rdata: line2")).toEqual({
        event: "update",
        data: "line1\nline2",
      });
    });
  });

  describe("consumeSseStream", () => {
    it("handles CRLF sequences split across chunk boundaries without spuriously splitting events", async () => {
      const events: SseEvent[] = [];
      const onUnexpectedEof = vi.fn();

      const stream = streamFromChunks([
        "event: delta\r",
        "\ndata: first\r",
        "\n\r",
        "\nevent: done\r\ndata: complete\r\n\r\n",
      ]);

      await consumeSseStream(stream, {
        onEvent: (event) => {
          events.push(event);
        },
        onUnexpectedEof,
      });

      expect(events).toEqual([
        { event: "delta", data: "first" },
        { event: "done", data: "complete" },
      ]);
      expect(onUnexpectedEof).not.toHaveBeenCalled();
    });

    it("decodes multi-byte UTF-8 characters split across chunks and flushes trailing buffered blocks on EOF", async () => {
      const events: SseEvent[] = [];
      const onUnexpectedEof = vi.fn();

      const rocketBytes = new TextEncoder().encode("event: done\ndata: launch 🚀");
      // Split right inside the 4-byte emoji
      const part1 = rocketBytes.slice(0, rocketBytes.length - 2);
      const part2 = rocketBytes.slice(rocketBytes.length - 2);

      await consumeSseStream(new Response(streamFromChunks([part1, part2])), {
        onEvent: (event) => {
          events.push(event);
        },
        onUnexpectedEof,
      });

      expect(events).toEqual([{ event: "done", data: "launch 🚀" }]);
      expect(onUnexpectedEof).not.toHaveBeenCalled();
    });

    it("invokes onUnexpectedEof when EOF arrives without a terminal event", async () => {
      const events: SseEvent[] = [];
      const onUnexpectedEof = vi.fn();

      const stream = streamFromChunks(["event: delta\ndata: partial\n\n"]);

      await consumeSseStream(stream, {
        onEvent: (event) => {
          events.push(event);
        },
        onUnexpectedEof,
      });

      expect(events).toEqual([{ event: "delta", data: "partial" }]);
      expect(onUnexpectedEof).toHaveBeenCalledTimes(1);
    });

    it("supports custom terminal detection via isTerminalEvent or onEvent returning true", async () => {
      const onUnexpectedEof = vi.fn();
      const events: SseEvent[] = [];

      await consumeSseStream(streamFromChunks(["event: complete\ndata: ok\n\n"]), {
        onEvent: (event) => {
          events.push(event);
          return event.event === "complete";
        },
        isTerminalEvent: () => false,
        onUnexpectedEof,
      });

      expect(events).toEqual([{ event: "complete", data: "ok" }]);
      expect(onUnexpectedEof).not.toHaveBeenCalled();
    });

    it("suppresses onUnexpectedEof and stops consuming cleanly when AbortSignal aborts", async () => {
      const controller = new AbortController();
      const events: SseEvent[] = [];
      const onUnexpectedEof = vi.fn();
      const encoder = new TextEncoder();

      let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          streamController = ctrl;
          ctrl.enqueue(encoder.encode("event: delta\ndata: one\n\n"));
        },
      });

      const consumePromise = consumeSseStream(stream, {
        signal: controller.signal,
        onEvent: (event) => {
          events.push(event);
          controller.abort();
        },
        onUnexpectedEof,
      });

      await consumePromise;
      expect(events).toEqual([{ event: "delta", data: "one" }]);
      expect(onUnexpectedEof).not.toHaveBeenCalled();
      expect(streamController).not.toBeNull();
    });

    it("invokes onUnexpectedEof when a Response has a null body and is not aborted", async () => {
      const onUnexpectedEof = vi.fn();
      await consumeSseStream(new Response(null), {
        onEvent: vi.fn(),
        onUnexpectedEof,
      });
      expect(onUnexpectedEof).toHaveBeenCalledTimes(1);
    });

    it("returns immediately without callbacks when signal is already aborted and cancels pending reads on abort", async () => {
      const preAborted = new AbortController();
      preAborted.abort();
      const onEvent = vi.fn();
      const onUnexpectedEof = vi.fn();

      await consumeSseStream(streamFromChunks(["event: delta\ndata: skipped\n\n"]), {
        signal: preAborted.signal,
        onEvent,
        onUnexpectedEof,
      });

      expect(onEvent).not.toHaveBeenCalled();
      expect(onUnexpectedEof).not.toHaveBeenCalled();

      // Abort while waiting on a stalled stream
      const pendingController = new AbortController();
      const stalledStream = new ReadableStream<Uint8Array>({
        start() {
          // Intentionally never enqueue or close
        },
      });

      const pendingConsume = consumeSseStream(stalledStream, {
        signal: pendingController.signal,
        onEvent,
        onUnexpectedEof,
      });

      pendingController.abort();
      await pendingConsume;
      expect(onUnexpectedEof).not.toHaveBeenCalled();
    });

    it("propagates non-abort stream errors instead of swallowing them", async () => {
      const streamError = new Error("upstream reset");
      const failingStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(streamError);
        },
      });

      await expect(
        consumeSseStream(failingStream, {
          onEvent: vi.fn(),
        }),
      ).rejects.toThrow("upstream reset");
    });
  });
});
