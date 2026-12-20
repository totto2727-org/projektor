import { Struct } from 'effect'

import { UploadAttachmentInputSchema } from '@/attachments.ts'

export const ATTACHMENT_UPLOAD_PATH = '/attachments/upload'
export const UploadTargetSchema = UploadAttachmentInputSchema.mapFields(
  Struct.pick(['workspaceSlug', 'entityType', 'entityId']),
)
export type UploadTarget = typeof UploadTargetSchema.Type

const explicitlyAccepts = (accept: string, mediaType: string): boolean =>
  accept.split(',').some((entry) => {
    const [type, ...params] = entry.trim().toLowerCase().split(';')
    return type.trim() === mediaType && !params.some((param) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/u.test(param))
  })

export const wantsHtmlUpload = (accept: string): boolean =>
  explicitlyAccepts(accept, 'text/html') && !explicitlyAccepts(accept, 'application/json')
