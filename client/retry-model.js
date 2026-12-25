const transientCodes = new Set([
  // Only rejection before a turn is admitted is safe to repeat. A dropped
  // stream / timeout may already have consumed a turn without visible text.
  'rate_limit',
])

function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function retryModel(task, signal, { canRetry, onRetry } = {}) {
  let attempts = 0
  for (;;) {
    signal.throwIfAborted()
    try {
      return await task()
    } catch (error) {
      signal.throwIfAborted()
      const code = error?.code
      const retryLimit = code === 'rate_limit' || code === 'upstream_unavailable' ? 2 : 1
      if (attempts >= retryLimit || !transientCodes.has(code) || canRetry?.(error) === false) throw error
      const baseDelay = code === 'rate_limit' ? 2000 : 650
      const delay = Math.max(baseDelay * (2 ** attempts), error.retryAfterMs ?? 0)
      if (delay > 10_000) throw error
      attempts += 1
      onRetry?.()
      await waitForRetry(delay, signal)
    }
  }
}
