/**
 * A minimal host stand-in for plugin-level tests: the same members the runtime
 * calls, with a manual event bus so tests can drive waterfalls and lifecycle
 * events deterministically.
 */

/** Build a fake plugin context plus helpers to drive it. */
export function createFakeHost({ services = {} } = {}) {
  const listeners = new Map()
  const tools = []
  const logs = []
  const effects = []

  const ctx = {
    logger: {
      debug: message => logs.push(['debug', message]),
      info: message => logs.push(['info', message]),
      warn: message => logs.push(['warn', message]),
      error: message => logs.push(['error', message]),
    },
    tools: {
      register(definition) {
        if (tools.some(tool => tool.name === definition.name)) {
          throw new Error(`tool "${definition.name}" is already registered`)
        }
        tools.push(definition)
        return () => {}
      },
    },
    get: name => services[name],
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const at = list.indexOf(listener)
        if (at >= 0) list.splice(at, 1)
      }
    },
    effect(callback) {
      effects.push(callback)
    },
  }

  return {
    ctx,
    tools,
    logs,
    listeners,
    effects,
    tool(name) {
      const found = tools.find(tool => tool.name === name)
      if (found === undefined) throw new Error(`tool ${name} is not registered`)
      return found
    },
    emit(event, ...args) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
    },
    async emitAsync(event, ...args) {
      const results = []
      for (const listener of [...(listeners.get(event) ?? [])]) results.push(await listener(...args))
      return results
    },
    /** Run one waterfall, with `base` as the innermost decision. */
    async waterfall(event, payload, base) {
      const list = [...(listeners.get(event) ?? [])]
      let index = 0
      const next = async () => (index < list.length ? list[index++](payload, next) : base())
      return next()
    },
    /** Run every registered effect disposer. */
    async dispose() {
      for (const callback of effects.splice(0)) {
        const disposer = callback()
        if (typeof disposer === 'function') await disposer()
      }
    },
  }
}

/** One agent with a live session and an inbox sink. */
export function makeAgent({ sessionId = 'session-a', cwd = 'E:\\Codex\\DSHMem' } = {}) {
  const injected = []
  return {
    injected,
    agent: {
      session: { id: sessionId, header: { cwd }, seq: 0 },
      inject(message) {
        injected.push(message)
      },
    },
  }
}

/** One plain user message. */
export function userMessage(text, id) {
  return { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** One tool execution context. */
export function toolExec(agent, overrides = {}) {
  return {
    callId: 'call-1',
    name: 'test',
    arguments: {},
    agent,
    signal: new AbortController().signal,
    ...overrides,
  }
}
