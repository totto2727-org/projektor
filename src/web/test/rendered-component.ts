import { isValidElement } from 'react'
import type { ComponentType, ReactElement } from 'react'
import { assert } from 'vite-plus/test'

export const renderedComponent = function renderedComponent<Props>(
  element: unknown,
  component: ComponentType<Props>,
): ReactElement<Props> {
  assert(
    isValidElement<Props>(element) && element.type === component,
    'Expected the server to render the requested component',
  )
  return element
}
