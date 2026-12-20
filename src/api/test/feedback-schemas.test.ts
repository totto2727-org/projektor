import { describe, expect, test } from '@effect/vitest'
import { Iterable, Schema } from 'effect'

import {
  CreateFeedbackSourceSchema,
  SubmitFeedbackSchema,
  UpdateFeedbackSourceSchema,
} from '#contracts/inputs/feedback.ts'

const isValidSubmit = Schema.is(SubmitFeedbackSchema)
const isValidCreateSource = Schema.is(CreateFeedbackSourceSchema)
const isValidUpdateSource = Schema.is(UpdateFeedbackSourceSchema)

describe('covers SubmitFeedbackSchema', () => {
  test('accepts a body-only submission', () => {
    expect(isValidSubmit({ body: 'great' })).toBe(true)
  })

  test('accepts rating + ratingScale', () => {
    expect(isValidSubmit({ rating: 5, ratingScale: 'five_star' })).toBe(true)
  })

  test('rejects empty submission (neither rating nor body)', () => {
    // oxlint-disable-next-line rules/no-empty-object -- An empty object specifically exercises submission without either rating or body.
    expect(isValidSubmit({})).toBe(false)
  })

  test('rejects rating without ratingScale', () => {
    expect(isValidSubmit({ rating: 5 })).toBe(false)
  })

  test('rejects ratingScale without rating', () => {
    expect(isValidSubmit({ body: 'x', ratingScale: 'thumbs' })).toBe(false)
  })

  test('accepts thumbs rating of -1 or 1', () => {
    expect(isValidSubmit({ rating: -1, ratingScale: 'thumbs' })).toBe(true)
    expect(isValidSubmit({ rating: 1, ratingScale: 'thumbs' })).toBe(true)
  })

  test('rejects an out-of-range thumbs rating', () => {
    expect(isValidSubmit({ rating: 0, ratingScale: 'thumbs' })).toBe(false)
    expect(isValidSubmit({ rating: 5, ratingScale: 'thumbs' })).toBe(false)
  })

  test('accepts five_star ratings 1 through 5', () => {
    expect.hasAssertions()

    Iterable.forEach([1, 2, 3, 4, 5], (rating) => {
      expect(isValidSubmit({ rating, ratingScale: 'five_star' })).toBe(true)
    })
  })

  test('rejects an out-of-range five_star rating', () => {
    expect(isValidSubmit({ rating: 0, ratingScale: 'five_star' })).toBe(false)
    expect(isValidSubmit({ rating: 6, ratingScale: 'five_star' })).toBe(false)
  })
})

describe('covers CreateFeedbackSourceSchema', () => {
  test('requires a name', () => {
    expect(isValidCreateSource({ projectId: 'p', name: 'Onboarding' })).toBe(true)
    expect(isValidCreateSource({ projectId: 'p' })).toBe(false)
  })
})

describe('covers UpdateFeedbackSourceSchema', () => {
  test('requires at least one mutable field', () => {
    expect(isValidUpdateSource({ sourceId: 's' })).toBe(false)
    expect(isValidUpdateSource({ sourceId: 's', isActive: false })).toBe(true)
  })

  test('accepts an explicit clear but rejects setting and clearing the description together', () => {
    expect(isValidUpdateSource({ sourceId: 's', clearDescription: true })).toBe(true)
    expect(isValidUpdateSource({ sourceId: 's', clearDescription: true, description: '' })).toBe(false)
  })
})
