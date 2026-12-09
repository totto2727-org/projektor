const attempt = Promise.try.bind(Promise)

export const promiseOperation = <Args extends unknown[], Value>(
  operation: (...args: Args) => Value,
): ((...args: Args) => Promise<Awaited<Value>>) => (attempt<Value, Args>).bind(undefined, operation)
