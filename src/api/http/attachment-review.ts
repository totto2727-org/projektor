import type { Context } from 'hono'
import { flattenError } from 'zod'
import type { z } from 'zod'

import { ValidationError } from '#contracts/errors.ts'
import { SetAttachmentReviewStatusSchema } from '#contracts/inputs/files.ts'
import type { HonoEnv } from '#types'

import { jsonBody } from './body.ts'

const ReviewStatusBodySchema = SetAttachmentReviewStatusSchema.omit({ attachmentId: true })

export const readAttachmentReview = async function readAttachmentReview(
  httpContext: Context<HonoEnv>,
): Promise<z.infer<typeof ReviewStatusBodySchema>> {
  const parsed = ReviewStatusBodySchema.safeParse(await jsonBody(httpContext))
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  return parsed.data
}
