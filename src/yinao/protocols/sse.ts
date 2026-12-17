/**
 * SSE 读取：把 `event:` / `data:` 行还原成事件流。
 *
 * Anthropic 与 Responses 的流式格式不同，但分帧规则一样；先在这里统一，
 * 各协议适配器只关心事件名和 JSON 结构。
 */

export interface SseEvent {
  event?: string;
  data: string;
}

export async function* readSseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const takeEvent = (): SseEvent | undefined => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return undefined;
    }
    const payload: SseEvent = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join("\n"),
    };
    eventName = undefined;
    dataLines = [];
    return payload;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line.length === 0) {
        const payload = takeEvent();
        if (payload) yield payload;
      } else if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
      newline = buffer.indexOf("\n");
    }
  }
  const tail = buffer.replace(/\r$/, "");
  if (tail.startsWith("event:")) eventName = tail.slice("event:".length).trim();
  if (tail.startsWith("data:")) dataLines.push(tail.slice("data:".length).trimStart());
  const last = takeEvent();
  if (last) yield last;
}
