import { useCallback, useRef, useState } from 'react'

// Inline editors unmount their trigger. Return focus when it reappears unless the user moved elsewhere.
export interface EditorTrigger {
  opened: () => void
  restore: (button: HTMLButtonElement | null) => void
}

export const useEditorTrigger = (): EditorTrigger => {
  const pending = useRef(false)
  const opened = useCallback((): void => {
    pending.current = true
  }, [])
  const restore = useCallback((button: HTMLButtonElement | null): void => {
    if (button && pending.current) {
      pending.current = false
      if (button.ownerDocument.activeElement === button.ownerDocument.body) {
        button.focus()
      }
    }
  }, [])
  return { opened, restore }
}

export const useInlineEditor = (): [boolean, (open: boolean) => void, EditorTrigger['restore']] => {
  const [open, setOpen] = useState(false)
  const { opened, restore } = useEditorTrigger()
  const changeOpen = useCallback(
    (next: boolean): void => {
      if (next) {
        opened()
      }
      setOpen(next)
    },
    [opened],
  )
  return [open, changeOpen, restore]
}
