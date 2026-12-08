import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { IssueBodyText, SprintGoalText, WikiContentText } from '#contracts/free-text.ts'
import { CreateIssueSchema } from '#contracts/inputs/issues.ts'
import { CreateSprintSchema } from '#contracts/inputs/sprints.ts'
import { CreatePageSchema } from '#contracts/inputs/wiki.ts'
import { MAX_ISSUE_BODY_LENGTH } from '#contracts/issue-limits.ts'
import { MAX_SPRINT_GOAL_LENGTH } from '#contracts/sprint-limits.ts'
import { MAX_PAGE_CONTENT_LENGTH } from '#contracts/wiki-limits.ts'

describe('shared free-text boundaries', () => {
  test('counts Unicode code points for the same Issue body in Web and Core', () => {
    const body = '😀'.repeat(MAX_ISSUE_BODY_LENGTH)
    const over = `${body}界`
    const acceptsWeb = Schema.is(IssueBodyText)

    expect([acceptsWeb(body), acceptsWeb(over)]).toStrictEqual([true, false])

    const issue = { projectId: 'project-a', title: 'Boundary', body }

    expect([
      CreateIssueSchema.safeParse(issue).success,
      CreateIssueSchema.safeParse({ ...issue, body: over }).success,
    ]).toStrictEqual([true, false])
  })

  test('keeps full-length Wiki content and rejects the next code point in both contracts', () => {
    const content = '😀'.repeat(MAX_PAGE_CONTENT_LENGTH)
    const over = `${content}界`
    const acceptsWeb = Schema.is(WikiContentText)

    expect([acceptsWeb(content), acceptsWeb(over)]).toStrictEqual([true, false])
    expect([
      CreatePageSchema.safeParse({ title: 'Boundary', content }).success,
      CreatePageSchema.safeParse({ title: 'Boundary', content: over }).success,
    ]).toStrictEqual([true, false])
  })

  test('uses the same Sprint goal boundary in a browser and in Core', () => {
    const goal = '😀'.repeat(MAX_SPRINT_GOAL_LENGTH)
    const over = `${goal}界`
    const sprint = { projectId: '09eff829-9889-46cd-a346-a32da562b12e', name: 'Boundary', goal }
    const acceptsWeb = Schema.is(SprintGoalText)

    expect([acceptsWeb(goal), acceptsWeb(over)]).toStrictEqual([true, false])
    expect([
      CreateSprintSchema.safeParse(sprint).success,
      CreateSprintSchema.safeParse({ ...sprint, goal: over }).success,
    ]).toStrictEqual([true, false])
  })
})
