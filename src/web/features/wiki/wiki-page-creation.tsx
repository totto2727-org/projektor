'use client'

import { Array, Predicate, String } from 'effect'
import { useCallback, useId, useMemo } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import type { SelectOption } from '@/components/ui/select.tsx'

import { LazyMarkdownEditor as MarkdownEditor } from './lazy-markdown-editor.tsx'
import type { WikiCreateForm } from './wiki-page-creation-state.ts'
import type { TemplateOption } from './wiki-page-model.ts'

const BLANK_TEMPLATE_OPTION: SelectOption = { label: 'No template (blank page)', value: '' }

const renderCreatePageTitleLabel = (id: string): JSX.Element => (
  <label htmlFor={id} className='block font-medium text-sm text-text-base mb-1'>
    Title <span className='text-danger-text'>*</span>
  </label>
)

const renderCreatePageEditor = (formId: string, content: string, onChange: (value: string) => void): JSX.Element => (
  <>
    <div id={`${formId}-content-caption`} className='block font-medium text-sm text-text-base mb-1'>
      Content (Markdown)
    </div>
    <MarkdownEditor
      ariaLabelledBy={`${formId}-content-caption`}
      value={content}
      onChange={onChange}
      minHeight='280px'
    />
  </>
)

export interface WikiPageCreation {
  form: WikiCreateForm
  parentTitle: string | undefined
  templates: TemplateOption[]
  onSubmit: () => void
}

export const CreatePageForm = ({ creation }: { creation: WikiPageCreation }): JSX.Element => {
  const { form, templates, parentTitle, onSubmit } = creation
  const {
    setCreateContent: handleContentChange,
    onCreateTemplateChange: handleTemplateChange,
    cancelCreate: handleCancel,
    onCreateTitleChange,
    onCreateSlugChange,
  } = form
  const onTitleChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      onCreateTitleChange(event.target.value)
    },
    [onCreateTitleChange],
  )
  const onSlugChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      onCreateSlugChange(event.target.value)
    },
    [onCreateSlugChange],
  )
  const formId = useId()
  const templateOptions = useMemo<SelectOption[]>(
    () => [BLANK_TEMPLATE_OPTION, ...templates.map(({ slug: value, title: label }) => ({ label, value }))],
    [templates],
  )
  const selectedTemplate = templates.find((template) => template.slug === form.createTemplateSlug)

  return (
    <div>
      <h2 className='mb-6 text-2xl font-bold text-text-base'>
        {Predicate.isNotNullish(parentTitle) && String.isNonEmpty(parentTitle)
          ? `New child page under "${parentTitle}"`
          : 'New page'}
      </h2>
      {isNonEmptyText(form.createError) && (
        <p role='alert' className='text-danger-text mb-3'>
          {form.createError}
        </p>
      )}
      <div className='mb-4'>
        {renderCreatePageTitleLabel(`${formId}-title`)}
        <input
          id={`${formId}-title`}
          type='text'
          value={form.createTitle}
          onChange={onTitleChange}
          placeholder='Page title'
          className='w-full px-3 py-2 border border-border rounded text-sm bg-bg text-text-base box-border text-base'
        />
      </div>
      <div className='mb-4'>
        <label htmlFor={`${formId}-slug`} className='block font-medium text-sm text-text-base mb-1'>
          Slug
        </label>
        <input
          id={`${formId}-slug`}
          type='text'
          value={form.createSlug}
          onChange={onSlugChange}
          placeholder='auto-derived-from-title'
          className='w-full px-3 py-2 border border-border rounded text-sm bg-bg text-text-base box-border font-mono'
        />
      </div>
      {Array.isArrayNonEmpty(templates) && (
        <div className='mb-4'>
          <p className='m-0 mb-1 font-medium text-sm text-text-base'>Template</p>
          <Select
            value={form.createTemplateSlug}
            options={templateOptions}
            ariaLabel='Seed content from template'
            onChange={handleTemplateChange}
          />
        </div>
      )}
      <div className='mb-5'>
        {selectedTemplate ? (
          <p className='text-sm text-text-muted'>
            Content will be seeded from the &quot;{selectedTemplate.title}&quot; template on create.
          </p>
        ) : (
          renderCreatePageEditor(formId, form.createContent, handleContentChange)
        )}
      </div>
      <div className='flex gap-2'>
        <Button variant='primary' onClick={onSubmit} disabled={form.createSaving}>
          {form.createSaving ? 'Creating…' : 'Create page'}
        </Button>
        <Button variant='outline' onClick={handleCancel} disabled={form.createSaving}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
