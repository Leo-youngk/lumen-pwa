import { useCallback, useEffect, useRef, useState } from 'react'
import { createServiceWorkerUpdater, type ServiceWorkerUpdater, type UpdateState } from './swUpdate'

export interface ServiceWorkerUpdate extends UpdateState {
  supported: boolean
  checkForUpdate: () => Promise<boolean>
  applyUpdate: () => Promise<void>
  dismissUpdate: () => void
}

const INITIAL_STATE: UpdateState = {
  available: false,
  dismissed: false,
  checking: false,
  updating: false,
  notice: '',
}

/**
 * Register the service worker in production builds only. In development a
 * cached shell hides HMR updates, so registration is skipped there.
 */
export function useServiceWorker(busy: boolean, beforeReload: () => Promise<void>): ServiceWorkerUpdate {
  const supported = import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator
  const busyRef = useRef(busy)
  busyRef.current = busy
  const beforeReloadRef = useRef(beforeReload)
  beforeReloadRef.current = beforeReload
  const updaterRef = useRef<ServiceWorkerUpdater | null>(null)
  const [state, setState] = useState<UpdateState>(INITIAL_STATE)

  useEffect(() => {
    if (!supported) return
    const updater = createServiceWorkerUpdater({
      container: navigator.serviceWorker,
      doc: document,
      isBusy: () => busyRef.current,
      beforeReload: () => beforeReloadRef.current(),
      reload: () => window.location.reload(),
    })
    updaterRef.current = updater
    const unsubscribe = updater.subscribe(setState)
    updater.start()
    return () => {
      unsubscribe()
      updater.dispose()
      updaterRef.current = null
    }
  }, [supported])

  const checkForUpdate = useCallback(() => updaterRef.current?.checkForUpdate() ?? Promise.resolve(false), [])
  const applyUpdate = useCallback(() => updaterRef.current?.applyUpdate() ?? Promise.resolve(), [])
  const dismissUpdate = useCallback(() => {
    updaterRef.current?.dismissUpdate()
  }, [])

  return {
    ...state,
    supported,
    checkForUpdate,
    applyUpdate,
    dismissUpdate,
  }
}
