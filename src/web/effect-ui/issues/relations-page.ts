import { Array, Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes native HTML views and document head helpers here.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Use Kit's native button for no-JavaScript form submission.
import { Button } from 'effect/ui/kit'

import { LinksSchema } from '#contracts/web-schemas/issues.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { issueHref } from './data.ts'
import {
  CREATE_RELATION_PATH,
  issueRelationsAnchor,
  MAX_REFERENCE_LENGTH,
  RelationDraft,
  relationLabel,
  RelationTarget,
  RelationType,
  REMOVE_RELATION_PATH,
} from './relations-contract.ts'
import { issueControl, issueSubmit } from './styles.ts'

const IssueRelationForm = Html.component({
  name: 'ProjektorIssueRelationForm',
  props: RelationDraft,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issueId, target, type } = html.props
    const identity = Object.entries({ workspaceSlug, projectId, issueId }).map(([name, value]) =>
      html.input.key(name).attrs({ type: 'hidden', name, value }),
    )
    const typeInput = html.select
      .class(issueControl)
      .attr('name', 'type')
      .children(
        RelationType.literals.map((item) =>
          html.option
            .key(item)
            .attrs({ value: item, selected: item === type ? '' : undefined })
            .children(relationLabel[item]),
        ),
      )
    const targetInput = html.input.class(issueControl).attrs({
      name: 'target',
      value: target,
      required: '',
      maxlength: `${MAX_REFERENCE_LENGTH}`,
      placeholder: 'PROJ-123',
      autocomplete: 'off',
    })
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Add relation')
    return html.form
      .class('flex flex-wrap items-end gap-3')
      .attrs({ action: CREATE_RELATION_PATH, method: 'post', 'aria-label': 'Add issue relation' })
      .children(
        identity,
        html.label.class('grid gap-1').children('Relation type', typeInput),
        html.label.class('grid gap-1').children('Target issue reference', targetInput),
        submit,
      )
  },
})

export const IssueRelations = Html.component({
  name: 'ProjektorIssueRelations',
  props: Schema.Struct({ ...RelationTarget.fields, links: LinksSchema, canEdit: Schema.Boolean }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issueId, links, canEdit } = html.props
    const heading = html.h2.class('text-lg font-semibold').children('Relations')
    const identity = Object.entries({ workspaceSlug, projectId, issueId }).map(([name, value]) =>
      html.input.key(name).attrs({ type: 'hidden', name, value }),
    )
    const entries = links.map((link) => {
      const reference = formatIssueRef(link.linkedIssueProjectKey, link.linkedIssueNumber)
      const href = issueHref({
        id: link.linkedIssueId,
        number: link.linkedIssueNumber,
        project_key: link.linkedIssueProjectKey,
        title: link.linkedIssueTitle,
        workspaceSlug,
      })
      const related = html.a
        .class('underline break-words')
        .attr('href', href)
        .children(`${reference}: ${link.linkedIssueTitle}`)
      const button = Button(html, { props: { type: 'submit' } })
        .class(issueSubmit)
        .attr('aria-label', `Remove relation to ${reference}`)
        .children('Remove relation')
      const remove = canEdit
        ? html.form
            .attrs({ method: 'post', action: REMOVE_RELATION_PATH })
            .children(identity, html.input.attrs({ type: 'hidden', name: 'linkId', value: link.id }), button)
        : undefined
      return html.li
        .key(link.id)
        .class('flex flex-wrap items-center gap-x-2 gap-y-1')
        .children(html.span.children(relationLabel[link.type]), related, remove)
    })
    const list = Array.isReadonlyArrayNonEmpty(entries)
      ? html.ul.class('grid gap-2').children(entries)
      : html.p.children('No related issues.')
    const create = canEdit
      ? IssueRelationForm(html, { props: { workspaceSlug, projectId, issueId, target: '', type: 'relates_to' } })
      : undefined
    return html.section
      .class('space-y-3')
      .attrs({ id: issueRelationsAnchor, 'aria-label': 'Issue relations' })
      .children(heading, list, create)
  },
})

export const IssueRelationFailurePage = Html.component({
  name: 'ProjektorIssueRelationFailurePage',
  props: Schema.Struct({ message: Schema.String, back: Schema.String, draft: Schema.optional(RelationDraft) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Issue relation not changed · Projektor'), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class('page-container space-y-4')
      .children(
        html.h1.class('text-2xl font-bold').children('Issue relation not changed'),
        html.p.attr('role', 'alert').children(html.props.message),
        html.props.draft ? IssueRelationForm(html, { props: html.props.draft }) : undefined,
        html.a.class('underline').attr('href', html.props.back).children('Return to issue relations'),
      ),
})
