import { Iterable, Schema } from 'effect'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_COMMENT_LENGTH, MAX_ISSUE_TITLE_LENGTH } from './issue-limits.ts'
import { MAX_SPRINT_GOAL_LENGTH, MAX_SPRINT_NAME_LENGTH } from './sprint-limits.ts'
import { MAX_PAGE_CONTENT_LENGTH, MAX_PAGE_TITLE_LENGTH } from './wiki-limits.ts'

export const freeTextWithin = (maxCodePoints: number): Schema.String =>
  Schema.String.check(
    Schema.makeFilter<string>(
      (value) => value.length <= maxCodePoints || Iterable.isEmpty(Iterable.drop(value, maxCodePoints)),
      { expected: `at most ${maxCodePoints} Unicode code points`, toJsonSchema: () => ({ maxLength: maxCodePoints }) },
    ),
  )

const nonEmptyTextWithin = (maximum: number): Schema.String => freeTextWithin(maximum).check(Schema.isNonEmpty())

export const IssueBodyText = freeTextWithin(MAX_ISSUE_BODY_LENGTH)
export const IssueTitleText = nonEmptyTextWithin(MAX_ISSUE_TITLE_LENGTH)
export const IssueCommentText = nonEmptyTextWithin(MAX_ISSUE_COMMENT_LENGTH)
export const TrimmedIssueTitleText = Schema.Trim.pipe(Schema.decodeTo(IssueTitleText))
export const TrimmedIssueCommentText = Schema.Trim.pipe(Schema.decodeTo(IssueCommentText))
export const SprintNameText = Schema.Trim.pipe(Schema.decodeTo(nonEmptyTextWithin(MAX_SPRINT_NAME_LENGTH)))
export const SprintGoalText = Schema.Trim.pipe(Schema.decodeTo(freeTextWithin(MAX_SPRINT_GOAL_LENGTH)))
export const WikiTitleText = nonEmptyTextWithin(MAX_PAGE_TITLE_LENGTH)
export const WikiContentText = freeTextWithin(MAX_PAGE_CONTENT_LENGTH)
