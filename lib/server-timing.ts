/**
 * [2608-DEV-763] Named server-side segments for the `Server-Timing` header,
 * so one request in the browser's network panel shows where its time went.
 *
 * Durations only, never values: the header is visible to the caller.
 *
 *   const t = new ServerTiming()
 *   const { userId } = await t.time('auth', () => auth())
 *   return t.apply(Response.json(body))
 */
export class ServerTiming {
  private readonly started = performance.now()
  private readonly segments: { name: string; ms: number }[] = []

  async time<T>(name: string, fn: () => PromiseLike<T> | T): Promise<T> {
    const start = performance.now()
    try {
      return await fn()
    } finally {
      this.segments.push({ name, ms: performance.now() - start })
    }
  }

  header(): string {
    const total = { name: 'total', ms: performance.now() - this.started }
    return [...this.segments, total].map((s) => `${s.name};dur=${s.ms.toFixed(1)}`).join(', ')
  }

  /** Sets the header on `res` and returns it. */
  apply(res: Response): Response {
    res.headers.set('Server-Timing', this.header())
    return res
  }
}
