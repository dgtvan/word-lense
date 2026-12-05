export type ProviderErrorCode =
  | 'quota' // rate or daily limit reached; the profile rests for a while
  | 'auth' // bad or missing API key
  | 'config' // e.g. unknown model
  | 'unsupported' // the profile can't do this step (e.g. built-in AI without image input)
  | 'not-in-browser' // the browser doesn't have the feature at all (e.g. no Prompt API in Edge)
  | 'unavailable' // service or model not ready
  | 'timeout'
  | 'network'
  | 'blocked' // safety filter refused
  | 'bad-response' // answer couldn't be parsed
  | 'no-text'; // nothing readable in the selection

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return new ProviderError('timeout', 'Took too long to answer.');
  }
  if (err instanceof TypeError && /fetch|network/i.test(err.message)) {
    return new ProviderError('network', 'Could not reach the service (network error).');
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ProviderError('unavailable', message || 'Unknown error.');
}

/** Runs fn with an AbortSignal that fires after ms; rejects with a timeout ProviderError. */
export async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderError('timeout', `No answer within ${Math.round(ms / 1000)} seconds.`));
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
