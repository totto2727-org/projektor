import { describe, expect, test } from '@effect/vitest'
import { Iterable } from 'effect'

import {
  CreateFeedbackSourceSchema,
  SubmitFeedbackSchema,
  UpdateFeedbackSourceSchema,
} from '#contracts/inputs/feedback.ts'

describe('covers SubmitFeedbackSchema', () => {
  test('accepts a body-only submission', () => {
    expect(SubmitFeedbackSchema.safeParse({ body: 'great' }).success).toBe(true)
  })

  test('accepts rating + ratingScale', () => {
    expect(SubmitFeedbackSchema.safeParse({ rating: 5, ratingScale: 'five_star' }).success).toBe(true)
  })

  test('rejects empty submission (neither rating nor body)', () => {
    // oxlint-disable-next-line rules/no-empty-object -- An empty object specifically exercises submission without either rating or body.
    expect(SubmitFeedbackSchema.safeParse({}).success).toBe(false)
  })

  test('rejects rating without ratingScale', () => {
    expect(SubmitFeedbackSchema.safeParse({ rating: 5 }).success).toBe(false)
  })

  test('rejects ratingScale without rating', () => {
    expect(SubmitFeedbackSchema.safeParse({ body: 'x', ratingScale: 'thumbs' }).success).toBe(false)
  })

  test('accepts thumbs rating of -1 or 1', () => {
    expect(SubmitFeedbackSchema.safeParse({ rating: -1, ratingScale: 'thumbs' }).success).toBe(true)
    expect(SubmitFeedbackSchema.safeParse({ rating: 1, ratingScale: 'thumbs' }).success).toBe(true)
  })

  test('rejects an out-of-range thumbs rating', () => {
    expect(SubmitFeedbackSchema.safeParse({ rating: 0, ratingScale: 'thumbs' }).success).toBe(false)
    expect(SubmitFeedbackSchema.safeParse({ rating: 5, ratingScale: 'thumbs' }).success).toBe(false)
  })

  test('accepts five_star ratings 1 through 5', () => {
    expect.hasAssertions()

    Iterable.forEach([1, 2, 3, 4, 5], (rating) => {
      expect(SubmitFeedbackSchema.safeParse({ rating, ratingScale: 'five_star' }).success).toBe(true)
    })
  })

  test('rejects an out-of-range five_star rating', () => {
    expect(SubmitFeedbackSchema.safeParse({ rating: 0, ratingScale: 'five_star' }).success).toBe(false)
    expect(SubmitFeedbackSchema.safeParse({ rating: 6, ratingScale: 'five_star' }).success).toBe(false)
  })
})

describe('covers CreateFeedbackSourceSchema', () => {
  test('requires a name', () => {
    expect(CreateFeedbackSourceSchema.safeParse({ projectId: 'p', name: 'Onboarding' }).success).toBe(true)
    expect(CreateFeedbackSourceSchema.safeParse({ projectId: 'p' }).success).toBe(false)
  })
})

describe('covers UpdateFeedbackSourceSchema', () => {
  test('requires at least one mutable field', () => {
    expect(UpdateFeedbackSourceSchema.safeParse({ sourceId: 's' }).success).toBe(false)
    expect(UpdateFeedbackSourceSchema.safeParse({ sourceId: 's', isActive: false }).success).toBe(true)
  })

  test('accepts an explicit clear but rejects setting and clearing the description together', () => {
    expect(UpdateFeedbackSourceSchema.safeParse({ sourceId: 's', clearDescription: true }).success).toBe(true)
    expect(
      UpdateFeedbackSourceSchema.safeParse({ sourceId: 's', clearDescription: true, description: '' }).success,
    ).toBe(false)
  })
})
