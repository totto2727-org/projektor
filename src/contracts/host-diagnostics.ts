// Resolve both the current host console and its method before the caller evaluates diagnostic arguments.
type HostEmitter = (...values: unknown[]) => void

const hostEmitter = function hostEmitter(level: 'error' | 'warn' | 'log'): HostEmitter {
  const receiver = globalThis.console
  const emit = receiver[level]
  return (...values) => {
    Reflect.apply(emit, receiver, values)
  }
}

export const hostDiagnostics = {
  get error(): HostEmitter {
    return hostEmitter('error')
  },
  get warn(): HostEmitter {
    return hostEmitter('warn')
  },
  get log(): HostEmitter {
    return hostEmitter('log')
  },
}
