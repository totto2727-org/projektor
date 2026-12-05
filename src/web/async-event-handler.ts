/**
 * Start an asynchronous action from a synchronous event callback.
 *
 * @param {(...args: Args) => Promise<unknown>} action The action to invoke with the event arguments.
 * @returns {(...args: Args) => void} A handler that starts the action during dispatch.
 */
export const asyncEventHandler =
  <Args extends unknown[]>(action: (...args: Args) => Promise<unknown>) =>
  (...args: Args): void => {
    void action(...args)
  }
