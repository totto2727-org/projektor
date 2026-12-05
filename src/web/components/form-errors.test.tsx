// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { FormErrors } from './form-errors.tsx'

const DUPLICATE_VALIDATION_ERRORS = {
  errors: [{ message: 'Name is required' }, { message: 'Name is required' }],
  errorMap: { onSubmit: [{ message: 'Key is already used' }] },
}

describe('covers FormErrors', () => {
  test('renders deduplicated Standard Schema and TanStack error messages accessibly', () => {
    render(<FormErrors id='project-errors' errors={DUPLICATE_VALIDATION_ERRORS} />)
    const alert = screen.getByRole('alert', { name: 'Validation errors' })
    expect(alert.getAttribute('id')).toBe('project-errors')
    expect(alert.textContent).toContain('Name is required')
    expect(alert.textContent).toContain('Key is already used')
  })
})
