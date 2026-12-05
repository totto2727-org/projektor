import { useState } from 'react'

/**
 * Capture a mounted form's initial values for both editing and reset.
 * TanStack updates its reset defaults when options change, even on a touched form.
 *
 * @param {() => Values} initialize Build the defaults for the mounted form.
 * @returns {Values} The defaults to pass to TanStack throughout this mount.
 */
export const useFormDefaults = function useFormDefaults<Values>(initialize: () => Values): Values {
  // oxlint-disable-next-line react/hook-use-state -- Reset must return to the mounted form's starting values.
  const [defaults] = useState(initialize)
  return defaults
}
