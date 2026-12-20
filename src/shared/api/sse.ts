export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
  readonly retry?: number;
}

export interface ConsumeSseStreamOptions {
  /**
   * Invoked for each parsed SSE event block.
   * Return `true` to mark the event as terminal so EOF does not trigger `onUnexpectedEof`.
   */
  readonly onEvent: (
    event: SseEvent,
  ) => boolean | undefined | Promise<boolean | undefined> | void | Promise<void>;
  /**
   * Predicate identifying terminal SSE events.
   * Defaults to `event.event === "done" || event.event === "error"`.
   */
  readonly isTerminalEvent?: (event: SseEvent) => boolean;
  /**
   * Invoked when the stream reaches EOF without a terminal event and without `signal?.aborted`.
   */
  readonly onUnexpectedEof?: () => void | Promise<void>;
  /**
   * Optional AbortSignal used to stop consuming and suppress `onUnexpectedEof`.
   */
  readonly signal?: AbortSignal;
}

function defaultIsTerminalEvent(event: SseEvent): boolean {
  return event.event === "done" || event.event === "error";
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

/**
 * Parses a single Server-Sent Events block according to the WHATWG EventSource spec.
 * Returns `null` when the block contains no `data:` fields (e.g. comment-only heartbeats).
 */
export function parseSseBlock(block: string): SseEvent | null {
  const normalized = block.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  let eventName = "message";
  const dataLines: string[] = [];
  let id: string | undefined;
  let retry: number | undefined;

  for (const line of lines) {
    if (line.length === 0 || line.startsWith(":")) {
      continue;
    }

    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    switch (field) {
      case "event":
        eventName = value.length > 0 ? value : "message";
        break;
      case "data":
        dataLines.push(value);
        break;
      case "id":
        if (!value.includes("\0")) {
          id = value;
        }
        break;
      case "retry":
        if (/^\d+$/.test(value)) {
          retry = Number(value);
        }
        break;
      default:
        break;
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  return {
    event: eventName,
    data: dataLines.join("\n"),
    ...(id !== undefined ? { id } : {}),
    ...(retry !== undefined ? { retry } : {}),
  };
}

/**
 * Consumes a streaming SSE `Response` or `ReadableStream<Uint8Array>`,
 * normalizing CRLF sequences across chunk boundaries before splitting event blocks,
 * flushing any trailing buffered block on EOF, and invoking `onUnexpectedEof` if
 * the stream closes before a terminal event without being aborted.
 */
export async function consumeSseStream(
  source: Response | ReadableStream<Uint8Array>,
  options: ConsumeSseStreamOptions,
): Promise<void> {
  const { onEvent, isTerminalEvent = defaultIsTerminalEvent, onUnexpectedEof, signal } = options;

  if (signal?.aborted) {
    return;
  }

  const stream = source instanceof ReadableStream ? source : source.body;
  if (!stream) {
    if (!signal?.aborted) {
      await onUnexpectedEof?.();
    }
    return;
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");

  let buffer = "";
  let pendingCarriageReturn = false;
  let sawTerminal = false;

  const appendNormalized = (chunkText: string) => {
    let text = chunkText;
    if (text.length === 0) return;

    if (pendingCarriageReturn) {
      pendingCarriageReturn = false;
      if (text.startsWith("\n")) {
        text = text.slice(1);
      }
    }

    if (text.length === 0) return;

    if (text.endsWith("\r")) {
      pendingCarriageReturn = true;
    }

    buffer += text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  };

  const dispatchBlock = async (rawBlock: string) => {
    const parsed = parseSseBlock(rawBlock);
    if (!parsed) return;
    const returnedTerminal = await onEvent(parsed);
    if (returnedTerminal === true || isTerminalEvent(parsed)) {
      sawTerminal = true;
    }
  };

  const drainCompleteBlocks = async () => {
    while (!signal?.aborted) {
      const separatorIndex = buffer.indexOf("\n\n");
      if (separatorIndex === -1) {
        break;
      }
      const rawBlock = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      await dispatchBlock(rawBlock);
    }
  };

  const handleAbort = () => {
    void reader.cancel().catch(() => {});
  };

  signal?.addEventListener("abort", handleAbort, { once: true });

  try {
    while (!signal?.aborted) {
      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await reader.read();
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          return;
        }
        throw error;
      }

      if (readResult.done) {
        break;
      }

      if (readResult.value) {
        appendNormalized(decoder.decode(readResult.value, { stream: true }));
        await drainCompleteBlocks();
      }
    }

    if (signal?.aborted) {
      return;
    }

    appendNormalized(decoder.decode());
    await drainCompleteBlocks();

    if (!signal?.aborted && buffer.trim().length > 0) {
      const trailingBlock = buffer;
      buffer = "";
      await dispatchBlock(trailingBlock);
    }

    if (!sawTerminal && !signal?.aborted) {
      await onUnexpectedEof?.();
    }
  } finally {
    signal?.removeEventListener("abort", handleAbort);
    reader.releaseLock();
  }
}
