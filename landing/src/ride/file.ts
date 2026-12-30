/** Milliseconds without a single byte after which an answer is given up, so that it can be asked for again. A slow line is another matter: it may take as long as it takes. */
const SILENCE = 10_000;

/** Fetches a file. `stop`: nobody needs it any more. `low`: nobody waits for it, so whatever else is asked for goes first. */
export async function file(url: string, stop?: AbortSignal, low = false): Promise<Blob> {
  const call = new AbortController();
  const end = (): void => call.abort(stop?.reason);
  stop?.addEventListener('abort', end);
  let clock: ReturnType<typeof setTimeout> | undefined;
  const wait = (): void => { clearTimeout(clock); clock = setTimeout(() => call.abort(new Error(`${url}: no answer`)), SILENCE); };
  try {
    wait();
    const reply = await fetch(url, { signal: call.signal, ...(low && { priority: 'low' }) });
    if (!reply.ok) throw new Error(`${url}: ${reply.status}`);
    const parts: Uint8Array<ArrayBuffer>[] = [];
    const reader = reply.body!.getReader();
    for (;;) {
      wait();
      const { done, value } = await reader.read();
      if (done) return new Blob(parts, { type: reply.headers.get('content-type') ?? '' });
      parts.push(value);
    }
  } finally {
    clearTimeout(clock);
    stop?.removeEventListener('abort', end);
  }
}

export const json = async <T>(url: string): Promise<T> => JSON.parse(await (await file(url)).text()) as T;
