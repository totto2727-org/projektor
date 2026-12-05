import { flattenError } from 'zod'
import type { z } from 'zod'

import { ValidationError } from '#contracts/errors.ts'
import { SetAttachmentReviewStatusSchema } from '#contracts/inputs/files.ts'

import { jsonBody } from './body.ts'

const ReviewStatusBodySchema = SetAttachmentReviewStatusSchema.omit({ attachmentId: true })

export const readAttachmentReview = async function readAttachmentReview(
  request: Request,
): Promise<z.infer<typeof ReviewStatusBodySchema>> {
  const parsed = ReviewStatusBodySchema.safeParse(await jsonBody(request))
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  return parsed.data
}
