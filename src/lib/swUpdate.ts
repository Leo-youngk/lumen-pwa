export interface UpdateState {
  available: boolean
  dismissed: boolean
  checking: boolean
  updating: boolean
  notice: string
}

export interface ServiceWorkerUpdater {
  getState: () => UpdateState
  subscribe: (listener: (state: UpdateState) => void) => () => void
  start: () => void
  checkForUpdate: () => Promise<boolean>
  applyUpdate: () => Promise<void>
  dismissUpdate: () => void
  dispose: () => void
}

export interface VisibilityDocument {
  readonly visibilityState: DocumentVisibilityState | string
  addEventListener: (type: 'visibilitychange', listener: () => void) => void
  removeEventListener: (type: 'visibilitychange', listener: () => void) => void
}

export interface ServiceWorkerUpdaterOptions {
  container: Pick<
    ServiceWorkerContainer,
    'controller' | 'register' | 'getRegistration' | 'addEventListener' | 'removeEventListener'
  >
  doc: VisibilityDocument
  isBusy: () => boolean
  beforeReload: () => Promise<void>
  reload: () => void
  scriptUrl?: string
  pollIntervalMs?: number
  reloadFallbackMs?: number
  installWaitMs?: number
}

const DEFAULT_SCRIPT_URL = '/sw.js'
const DEFAULT_POLL_INTERVAL_MS = 30 * 60_000
const DEFAULT_RELOAD_FALLBACK_MS = 1500
const DEFAULT_INSTALL_WAIT_MS = 6000

export function createServiceWorkerUpdater(options: ServiceWorkerUpdaterOptions): ServiceWorkerUpdater {
  const {
    container,
    doc,
    isBusy,
    beforeReload,
    reload,
    scriptUrl = DEFAULT_SCRIPT_URL,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    reloadFallbackMs = DEFAULT_RELOAD_FALLBACK_MS,
    installWaitMs = DEFAULT_INSTALL_WAIT_MS,
  } = options

  let state: UpdateState = {
    available: false,
    dismissed: false,
    checking: false,
    updating: false,
    notice: '',
  }

  const listeners = new Set<(next: UpdateState) => void>()
  const watchedWorkers = new WeakSet<ServiceWorker>()
  let registration: ServiceWorkerRegistration | undefined
  let observedWaiting: ServiceWorker | null = null
  let hadController = Boolean(container.controller)
  let userRequestedReload = false
  let reloaded = false
  let disposed = false
  let intervalId: ReturnType<typeof setInterval> | undefined
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined

  function setState(patch: Partial<UpdateState>) {
    if (disposed) return
    const next: UpdateState = { ...state, ...patch }
    if (
      next.available === state.available
      && next.dismissed === state.dismissed
      && next.checking === state.checking
      && next.updating === state.updating
      && next.notice === state.notice
    ) {
      return
    }
    state = next
    for (const listener of listeners) listener(state)
  }

  function clearFallbackTimer() {
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer)
      fallbackTimer = undefined
    }
  }

  function triggerReload() {
    clearFallbackTimer()
    if (disposed || reloaded) return
    reloaded = true
    reload()
  }

  function markAvailable(worker: ServiceWorker | null) {
    if (disposed) return
    let resetDismissed = false
    if (worker) {
      if (worker !== observedWaiting) {
        observedWaiting = worker
        resetDismissed = true
      }
    } else {
      resetDismissed = true
    }
    setState({
      available: true,
      ...(resetDismissed ? { dismissed: false } : {}),
      notice: '',
    })
  }

  function watchInstalling(worker: ServiceWorker | null) {
    if (!worker || watchedWorkers.has(worker)) return
    watchedWorkers.add(worker)
    worker.addEventListener('statechange', () => {
      if (disposed) return
      if (worker.state === 'installed' && Boolean(container.controller)) {
        markAvailable(worker)
      }
    })
  }

  const onUpdateFound = () => {
    if (disposed || !registration) return
    watchInstalling(registration.installing)
  }

  function attachRegistration(reg: ServiceWorkerRegistration) {
    if (disposed) return
    registration = reg
    if (reg.waiting) markAvailable(reg.waiting)
    if (reg.installing) watchInstalling(reg.installing)
    reg.addEventListener('updatefound', onUpdateFound)
  }

  function waitForWorkerInstall(worker: ServiceWorker): Promise<void> {
    if (worker.state !== 'installing') return Promise.resolve()
    return new Promise(resolve => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        worker.removeEventListener('statechange', onStateChange)
        resolve()
      }
      const onStateChange = () => {
        if (worker.state === 'installed' || worker.state === 'redundant' || worker.state === 'activated') {
          finish()
        }
      }
      timer = setTimeout(finish, installWaitMs)
      worker.addEventListener('statechange', onStateChange)
      onStateChange()
    })
  }

  const onControllerChange = () => {
    if (disposed) return
    if (userRequestedReload) {
      clearFallbackTimer()
      triggerReload()
    } else if (hadController) {
      markAvailable(null)
    }
    hadController = true
  }

  const pollUpdate = () => {
    if (disposed || doc.visibilityState !== 'visible') return
    void registration?.update().catch(() => {})
  }

  const onVisibilityChange = () => {
    pollUpdate()
  }

  function start() {
    if (disposed) return
    container.addEventListener('controllerchange', onControllerChange)
    doc.addEventListener('visibilitychange', onVisibilityChange)
    intervalId = setInterval(pollUpdate, pollIntervalMs)

    void container.register(scriptUrl, { updateViaCache: 'none' })
      .then(result => {
        if (disposed) return
        attachRegistration(result)
      })
      .catch(() => {
        // Registration failures must leave the current session usable.
      })
  }

  async function checkForUpdate(): Promise<boolean> {
    if (disposed || state.checking) return state.available
    if (!registration) {
      try {
        const existing = await container.getRegistration()
        if (existing) attachRegistration(existing)
      } catch {
        // Handled by the !registration check below.
      }
    }
    if (!registration) {
      setState({ notice: '当前无法检查更新' })
      return false
    }

    setState({ checking: true, notice: '' })
    try {
      await registration.update()
      const installing = registration.installing
      if (installing) {
        watchInstalling(installing)
        if (installing.state === 'installing') {
          await waitForWorkerInstall(installing)
        }
      }
      if (disposed) return state.available
      if (state.available || registration.waiting) {
        if (registration.waiting) {
          markAvailable(registration.waiting)
        } else {
          setState({ available: true, dismissed: false, notice: '' })
        }
        return true
      }
      setState({ notice: '当前已是最新版本' })
      return false
    } catch {
      setState({ notice: '检查更新失败，请稍后重试' })
      return false
    } finally {
      setState({ checking: false })
    }
  }

  async function applyUpdate(): Promise<void> {
    if (disposed || state.updating || isBusy()) return
    setState({ updating: true, notice: '' })
    try {
      await beforeReload()
    } catch {
      setState({ updating: false, notice: '保存对话失败，暂未刷新' })
      return
    }
    if (disposed) return
    const waiting = registration?.waiting ?? null
    if (waiting) {
      userRequestedReload = true
      waiting.postMessage({ type: 'SKIP_WAITING' })
      clearFallbackTimer()
      fallbackTimer = setTimeout(triggerReload, reloadFallbackMs)
    } else {
      triggerReload()
    }
  }

  function dismissUpdate() {
    setState({ dismissed: true })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clearFallbackTimer()
    if (intervalId !== undefined) {
      clearInterval(intervalId)
      intervalId = undefined
    }
    container.removeEventListener('controllerchange', onControllerChange)
    doc.removeEventListener('visibilitychange', onVisibilityChange)
    registration?.removeEventListener('updatefound', onUpdateFound)
    listeners.clear()
  }

  return {
    getState: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start,
    checkForUpdate,
    applyUpdate,
    dismissUpdate,
    dispose,
  }
}
