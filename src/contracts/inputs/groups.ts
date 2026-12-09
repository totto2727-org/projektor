import { Predicate, Schema } from 'effect'

import { fieldIssue, structInOrder } from './common.ts'

const MAX_NAME_LENGTH = 100
const MAX_DESCRIPTION_LENGTH = 500

// PROJ-311: grant roles are the per-project subset of workspace roles (no owner).
export const GrantRoleEnum = Schema.Literals(['viewer', 'member', 'admin'])

const GroupName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NAME_LENGTH))
const GroupDescription = Schema.String.check(Schema.isMaxLength(MAX_DESCRIPTION_LENGTH))
const ClearDescriptionTuple = Schema.Tuple([Schema.Literal('description')])

export const CreateGroupSchema = structInOrder([
  ['name', GroupName.annotate({ description: 'Group name, unique per workspace (max 100)' })],
  [
    'description',
    Schema.optionalKey(GroupDescription.annotate({ description: 'Optional description (max 500 characters)' })),
  ],
])

export const UpdateGroupFields = structInOrder([
  ['name', Schema.optionalKey(GroupName.annotate({ description: 'New group name' }))],
  ['description', Schema.optionalKey(GroupDescription.annotate({ description: 'New description' }))],
  [
    'clear',
    Schema.optionalKey(
      ClearDescriptionTuple.annotate({
        description: 'Clear the existing description instead of setting a new one',
      }),
    ),
  ],
])

export const UpdateGroupSchema = UpdateGroupFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter(({ clear, description }) =>
    clear && Predicate.isNotNullish(description)
      ? fieldIssue('clear', 'Description cannot be set and cleared in the same update')
      : undefined,
  ),
)

export const AddGroupMemberSchema = Schema.Struct({
  userId: Schema.String.check(Schema.isNonEmpty({ message: 'userId is required' })).annotate({
    description: 'User ID (must be a workspace member)',
  }),
})

export const SetGroupGrantSchema = Schema.Struct({
  projectId: Schema.String.check(Schema.isNonEmpty({ message: 'projectId is required' })).annotate({
    description: 'Project ID',
  }),
  role: GrantRoleEnum.annotate({ description: 'Role members of this group get inside the project' }),
})
