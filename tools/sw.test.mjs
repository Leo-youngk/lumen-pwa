import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const compiled = await build({
  entryPoints: ['src/lib/swUpdate.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const { createServiceWorkerUpdater } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'),
)

function createEmitter() {
  const map = new Map()
  return {
    addEventListener(type, fn) {
      let set = map.get(type)
      if (!set) {
        set = new Set()
        map.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn)
    },
    emit(type, event) {
      for (const fn of [...(map.get(type) ?? [])]) fn(event)
    },
    listenerCount(type) {
      return map.get(type)?.size ?? 0
    },
  }
}

function createWorker(initialState = 'installing') {
  const emitter = createEmitter()
  const messages = []
  const worker = {
    state: initialState,
    messages,
    postMessage(msg) {
      messages.push(msg)
    },
    addEventListener: emitter.addEventListener,
    removeEventListener: emitter.removeEventListener,
    setState(next) {
      worker.state = next
      emitter.emit('statechange')
    },
  }
  return worker
}

function createRegistration({ waiting = null, installing = null, onUpdate } = {}) {
  const emitter = createEmitter()
  const reg = {
    waiting,
    installing,
    addEventListener: emitter.addEventListener,
    removeEventListener: emitter.removeEventListener,
    triggerUpdateFound(worker) {
      reg.installing = worker
      emitter.emit('updatefound')
    },
    async update() {
      if (onUpdate) return onUpdate(reg)
    },
  }
  return reg
}

function createHarness({ controller = null, registration, isBusy = () => false, beforeReload = async () => {}, reloadFallbackMs = 50, installWaitMs = 200 } = {}) {
  const containerEmitter = createEmitter()
  const docEmitter = createEmitter()
  let reloads = 0
  const container = {
    controller,
    async register() {
      return registration
    },
    async getRegistration() {
      return registration
    },
    addEventListener: containerEmitter.addEventListener,
    removeEventListener: containerEmitter.removeEventListener,
  }
  const doc = {
    visibilityState: 'visible',
    addEventListener: docEmitter.addEventListener,
    removeEventListener: docEmitter.removeEventListener,
  }
  const updater = createServiceWorkerUpdater({
    container,
    doc,
    isBusy,
    beforeReload,
    reload: () => {
      reloads += 1
    },
    pollIntervalMs: 60_000,
    reloadFallbackMs,
    installWaitMs,
  })
  return {
    updater,
    container,
    doc,
    emitControllerChange() {
      containerEmitter.emit('controllerchange')
    },
    getReloads() {
      return reloads
    },
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('first install without active controller does not mark update available or reload', async t => {
  const reg = createRegistration()
  const h = createHarness({ controller: null, registration: reg })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  const installing = createWorker('installing')
  reg.triggerUpdateFound(installing)
  installing.setState('installed')
  h.emitControllerChange()
  await flush()

  assert.equal(h.updater.getState().available, false)
  assert.equal(h.getReloads(), 0)
})

test('pre-existing waiting worker marks update available on register', async t => {
  const waiting = createWorker('installed')
  const reg = createRegistration({ waiting })
  const h = createHarness({ controller: {}, registration: reg })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  assert.equal(h.updater.getState().available, true)
  assert.equal(h.updater.getState().dismissed, false)
  assert.equal(h.getReloads(), 0)
})

test('updatefound installed marks available, dismiss hides pill, new worker resets dismissed', async t => {
  const reg = createRegistration()
  const h = createHarness({ controller: {}, registration: reg })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  const w1 = createWorker('installing')
  reg.triggerUpdateFound(w1)
  w1.setState('installed')
  assert.equal(h.updater.getState().available, true)
  assert.equal(h.updater.getState().dismissed, false)

  h.updater.dismissUpdate()
  assert.equal(h.updater.getState().available, true)
  assert.equal(h.updater.getState().dismissed, true)

  const w2 = createWorker('installing')
  reg.triggerUpdateFound(w2)
  w2.setState('installed')
  assert.equal(h.updater.getState().available, true)
  assert.equal(h.updater.getState().dismissed, false)
})

test('applyUpdate is a no-op while busy', async t => {
  const waiting = createWorker('installed')
  const reg = createRegistration({ waiting })
  let saved = 0
  const h = createHarness({
    controller: {},
    registration: reg,
    isBusy: () => true,
    beforeReload: async () => { saved += 1 },
  })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  await h.updater.applyUpdate()
  assert.equal(saved, 0)
  assert.equal(waiting.messages.length, 0)
  assert.equal(h.getReloads(), 0)
  assert.equal(h.updater.getState().updating, false)
})

test('applyUpdate aborts safely without SKIP_WAITING or reload when beforeReload rejects', async t => {
  const waiting = createWorker('installed')
  const reg = createRegistration({ waiting })
  const h = createHarness({
    controller: {},
    registration: reg,
    beforeReload: async () => { throw new Error('disk full') },
  })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  await h.updater.applyUpdate()
  assert.equal(waiting.messages.length, 0)
  assert.equal(h.getReloads(), 0)
  assert.equal(h.updater.getState().updating, false)
  assert.equal(h.updater.getState().notice, '保存对话失败，暂未刷新')
})

test('applyUpdate saves, posts SKIP_WAITING, and reloads once on controllerchange', async t => {
  const waiting = createWorker('installed')
  const reg = createRegistration({ waiting })
  const events = []
  const h = createHarness({
    controller: {},
    registration: reg,
    reloadFallbackMs: 200,
    beforeReload: async () => { events.push('save') },
  })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  const applyPromise = h.updater.applyUpdate()
  await applyPromise
  assert.deepEqual(events, ['save'])
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }])
  assert.equal(h.getReloads(), 0)

  h.emitControllerChange()
  h.emitControllerChange()
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(h.getReloads(), 1)
})

test('applyUpdate fallback timer reloads when controllerchange never fires', async t => {
  const waiting = createWorker('installed')
  const reg = createRegistration({ waiting })
  const h = createHarness({
    controller: {},
    registration: reg,
    reloadFallbackMs: 30,
  })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  await h.updater.applyUpdate()
  assert.deepEqual(waiting.messages, [{ type: 'SKIP_WAITING' }])
  assert.equal(h.getReloads(), 0)

  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(h.getReloads(), 1)
})

test('external controllerchange marks available without auto-reload and applyUpdate reloads directly when no waiting worker', async t => {
  const reg = createRegistration({ waiting: null })
  let saved = 0
  const h = createHarness({
    controller: {},
    registration: reg,
    beforeReload: async () => { saved += 1 },
  })
  t.after(() => h.updater.dispose())
  h.updater.start()
  await flush()

  h.emitControllerChange()
  assert.equal(h.updater.getState().available, true)
  assert.equal(h.getReloads(), 0)

  await h.updater.applyUpdate()
  assert.equal(saved, 1)
  assert.equal(h.getReloads(), 1)
})

test('checkForUpdate reports up-to-date when none and waits for installing worker when update exists', async t => {
  const regNoUpdate = createRegistration()
  const h1 = createHarness({ controller: {}, registration: regNoUpdate })
  t.after(() => h1.updater.dispose())
  h1.updater.start()
  await flush()

  const found1 = await h1.updater.checkForUpdate()
  assert.equal(found1, false)
  assert.equal(h1.updater.getState().notice, '当前已是最新版本')

  const regWithUpdate = createRegistration({
    onUpdate(r) {
      const worker = createWorker('installing')
      r.triggerUpdateFound(worker)
      setTimeout(() => {
        r.waiting = worker
        worker.setState('installed')
      }, 20)
    },
  })
  const h2 = createHarness({ controller: {}, registration: regWithUpdate, installWaitMs: 500 })
  t.after(() => h2.updater.dispose())
  h2.updater.start()
  await flush()

  const found2 = await h2.updater.checkForUpdate()
  assert.equal(found2, true)
  assert.equal(h2.updater.getState().available, true)
  assert.equal(h2.updater.getState().checking, false)
})
