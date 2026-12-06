import { Result, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { SourceFields } from '#contracts/web-schemas/feedback.ts'
import {
  ArchiveProjectInputSchema,
  CreateProjectInputSchema,
  UpdateDescriptionInputSchema,
} from '#contracts/web-schemas/projects.ts'
import { UploadAttachmentInputSchema } from '@/attachments.ts'
import { BatchConvertForm, BatchReviewForm, FeedbackForm } from '@/effect-ui/feedback/contract.ts'
import { CommentDraft, CommentTarget } from '@/effect-ui/issues/comments-contract.ts'
import {
  AddCommentForm,
  CreateIssueForm,
  CreateUrlAttachmentForm,
  EditIssueForm,
  RemoveAttachmentForm,
  UpdateAssigneeForm,
  UpdatePriorityForm,
  UpdateStatusForm,
} from '@/effect-ui/issues/contract.ts'
import { RelationDraft, RemoveRelationForm } from '@/effect-ui/issues/relations-contract.ts'
import { ReviewStatusForm } from '@/effect-ui/issues/review-contract.ts'
import {
  CreateEpic,
  CreateSprint,
  DeleteSprint,
  EditSprint,
  MoveSprint,
  SetSprintStatus,
} from '@/effect-ui/planning/contract.ts'
import { DisconnectConnectorForm, RevokeTokenForm } from '@/effect-ui/settings/contract.ts'
import { DeleteGroupForm } from '@/effect-ui/settings/groups-contract.ts'
import {
  CreateGroupInputSchema,
  CreateTokenInputSchema,
  GroupDescriptionInputSchema,
  GroupGrantInputSchema,
  GroupMemberInputSchema,
  GroupProjectIdentitySchema,
  RenameGroupInputSchema,
} from '@/features/settings/input-schemas.ts'

const decoders: Record<string, (input: unknown) => Result.Result<unknown, unknown>> = {
  AddCommentForm: Schema.decodeUnknownResult(AddCommentForm),
  ArchiveProjectInputSchema: Schema.decodeUnknownResult(ArchiveProjectInputSchema),
  BatchConvertForm: Schema.decodeUnknownResult(BatchConvertForm),
  BatchReviewForm: Schema.decodeUnknownResult(BatchReviewForm),
  CommentDraft: Schema.decodeUnknownResult(CommentDraft),
  CommentTarget: Schema.decodeUnknownResult(CommentTarget),
  CreateEpic: Schema.decodeUnknownResult(CreateEpic),
  CreateGroupInputSchema: Schema.decodeUnknownResult(CreateGroupInputSchema),
  CreateIssueForm: Schema.decodeUnknownResult(CreateIssueForm),
  CreateProjectInputSchema: Schema.decodeUnknownResult(CreateProjectInputSchema),
  CreateSprint: Schema.decodeUnknownResult(CreateSprint),
  CreateTokenInputSchema: Schema.decodeUnknownResult(CreateTokenInputSchema),
  CreateUrlAttachmentForm: Schema.decodeUnknownResult(CreateUrlAttachmentForm),
  DeleteGroupForm: Schema.decodeUnknownResult(DeleteGroupForm),
  DeleteSprint: Schema.decodeUnknownResult(DeleteSprint),
  DisconnectConnectorForm: Schema.decodeUnknownResult(DisconnectConnectorForm),
  EditIssueForm: Schema.decodeUnknownResult(EditIssueForm),
  EditSprint: Schema.decodeUnknownResult(EditSprint),
  FeedbackForm: Schema.decodeUnknownResult(FeedbackForm),
  GroupDescriptionInputSchema: Schema.decodeUnknownResult(GroupDescriptionInputSchema),
  GroupGrantInputSchema: Schema.decodeUnknownResult(GroupGrantInputSchema),
  GroupMemberInputSchema: Schema.decodeUnknownResult(GroupMemberInputSchema),
  GroupProjectIdentitySchema: Schema.decodeUnknownResult(GroupProjectIdentitySchema),
  MoveSprint: Schema.decodeUnknownResult(MoveSprint),
  RelationDraft: Schema.decodeUnknownResult(RelationDraft),
  RemoveAttachmentForm: Schema.decodeUnknownResult(RemoveAttachmentForm),
  RemoveRelationForm: Schema.decodeUnknownResult(RemoveRelationForm),
  RenameGroupInputSchema: Schema.decodeUnknownResult(RenameGroupInputSchema),
  ReviewStatusForm: Schema.decodeUnknownResult(ReviewStatusForm),
  RevokeTokenForm: Schema.decodeUnknownResult(RevokeTokenForm),
  SetSprintStatus: Schema.decodeUnknownResult(SetSprintStatus),
  SourceFields: Schema.decodeUnknownResult(SourceFields),
  UpdateAssigneeForm: Schema.decodeUnknownResult(UpdateAssigneeForm),
  UpdateDescriptionInputSchema: Schema.decodeUnknownResult(UpdateDescriptionInputSchema),
  UpdatePriorityForm: Schema.decodeUnknownResult(UpdatePriorityForm),
  UpdateStatusForm: Schema.decodeUnknownResult(UpdateStatusForm),
  UploadAttachmentInputSchema: Schema.decodeUnknownResult(UploadAttachmentInputSchema),
}
const raw = import.meta.glob<string>('./forms-input.tmp.ndjson', { eager: true, query: '?raw', import: 'default' })
const isFileSize = Schema.is(Schema.Struct({ fileBytes: Schema.Number }))
const isVector = Schema.is(
  Schema.Struct({
    route: Schema.String,
    codec: Schema.String,
    case: Schema.String,
    fields: Schema.Record(Schema.String, Schema.Unknown),
    accept: Schema.Boolean,
  }),
)
const prepared = (value: unknown): unknown =>
  isFileSize(value) ? new File([new Uint8Array(value.fileBytes)], 'fixture.txt') : value

describe('browser input grammar', () => {
  test('matches independent field cases at the actual registered schema boundary', () => {
    expect.hasAssertions()
    raw['./forms-input.tmp.ndjson']
      .trim()
      .split('\n')
      .forEach((line) => {
        const input: unknown = JSON.parse(line)
        assert(isVector(input))
        const fields = Object.fromEntries(Object.entries(input.fields).map(([key, value]) => [key, prepared(value)]))
        const outcome = decoders[input.codec](fields)
        expect(Result.isSuccess(outcome), `${input.route} ${input.case}`).toBe(input.accept)
      })
  })
})
