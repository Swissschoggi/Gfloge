import { useEffect, useRef, useState } from 'react'

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

type NavigatorWithStandalone = Navigator & { standalone?: boolean }

let deferredPrompt: InstallPromptEvent | null = null
let installed = isStandalone()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const displayMode = window.matchMedia?.('(display-mode: standalone)').matches
  return displayMode || (navigator as NavigatorWithStandalone).standalone === true
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/**
 * Call once before React renders. Captures Chrome's install prompt before any
 * page can miss it, and registers the service worker in production only.
 */
export function initPwa(): void {
  if (typeof window === 'undefined') return

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    deferredPrompt = event as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    installed = true
    emit()
  })

  const media = window.matchMedia?.('(display-mode: standalone)')
  const onDisplayMode = () => {
    installed = isStandalone()
    emit()
  }
  if (media) media.addEventListener('change', onDisplayMode)

  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // A blocked or unavailable service worker must not break the app.
      })
    }
    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
  }
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferredPrompt
  if (!event) return 'unavailable'
  deferredPrompt = null
  emit()
  await event.prompt()
  const choice = await event.userChoice
  if (choice.outcome === 'accepted') {
    installed = true
    emit()
  }
  return choice.outcome
}

export function useInstallPrompt() {
  const [state, setState] = useState({ canInstall: !!deferredPrompt, installed })

  useEffect(() => {
    const update = () => setState({ canInstall: !!deferredPrompt, installed })
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])

  return {
    canInstall: state.canInstall,
    installed: state.installed,
    ios: isIosDevice(),
    install: promptInstall,
  }
}

/** Shows a reload banner when a new service worker is waiting. */
export function useServiceWorkerUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const reloading = useRef(false)

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let stopped = false
    let interval: number | undefined
    let removeVisibleListener: (() => void) | undefined
    let removeUpdateFoundListener: (() => void) | undefined

    const onControllerChange = () => {
      if (reloading.current) window.location.reload()
    }
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

    const track = (worker: ServiceWorker | null) => {
      if (!worker) return
      const check = () => {
        // Ignore the very first install: only offer reloads when this page is
        // already controlled by an older worker.
        if (!stopped && worker.state === 'installed' && navigator.serviceWorker.controller) setWaiting(worker)
      }
      check()
      worker.addEventListener('statechange', check)
    }

    void navigator.serviceWorker.ready.then((registration) => {
      if (stopped) return
      if (registration.waiting && navigator.serviceWorker.controller) track(registration.waiting)
      const onUpdateFound = () => track(registration.installing)
      registration.addEventListener('updatefound', onUpdateFound)
      removeUpdateFoundListener = () => registration.removeEventListener('updatefound', onUpdateFound)
      interval = window.setInterval(() => { void registration.update().catch(() => undefined) }, 60 * 60 * 1000)
      const onVisible = () => {
        if (document.visibilityState === 'visible') void registration.update().catch(() => undefined)
      }
      document.addEventListener('visibilitychange', onVisible)
      removeVisibleListener = () => document.removeEventListener('visibilitychange', onVisible)
    })

    return () => {
      stopped = true
      window.clearInterval(interval)
      removeVisibleListener?.()
      removeUpdateFoundListener?.()
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    }
  }, [])

  return {
    available: waiting !== null,
    apply: () => {
      if (!waiting) return
      reloading.current = true
      waiting.postMessage('SKIP_WAITING')
      setWaiting(null)
    },
  }
}
