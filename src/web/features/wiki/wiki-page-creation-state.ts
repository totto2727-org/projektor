'use client'

import { useForm, useSelector } from '@tanstack/react-form'
import { Predicate, Schema, String } from 'effect'
import { useState } from 'react'

import { unwrapResult } from '@/client/functions.ts'

import { createWikiPage } from './actions.ts'
import { CreateFields } from './form-schemas.ts'
import type { WikiSeed } from './wiki-page-model.ts'
import { useWikiSeed } from './wiki-seed-context.ts'

const slugify = function slugify(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
}
export interface WikiCreateForm {
  creating: boolean
  setCreating: React.Dispatch<React.SetStateAction<boolean>>
  createTitle: string
  createSlug: string
  createContent: string
  setCreateContent: (value: string) => void
  createParentId: string | undefined
  createError: string | undefined
  createSaving: boolean
  createTemplateSlug: string
  startCreate: (parentId?: string | null) => void
  cancelCreate: () => void
  onCreateTitleChange: (title: string) => void
  onCreateSlugChange: (slug: string) => void
  onCreateTemplateChange: (templateSlug: string) => void
  submitCreate: () => Promise<string | undefined>
}

interface WikiCreateInput {
  values: typeof CreateFields.Type
  resetInput: (parentId: string | undefined, clearError: () => void) => void
  validate: () => unknown
  isValid: () => boolean
  setContent: (value: string) => void
  onTitleChange: (value: string) => void
  onSlugChange: (value: string) => void
  onTemplateChange: (value: string) => void
}

const useWikiCreateInput = (seed: WikiSeed): WikiCreateInput => {
  const createForm = useForm({
    defaultValues: {
      title: seed.createTitle,
      slug: slugify(seed.createTitle),
      content: '',
      parentId: undefined as string | undefined,
      templateSlug: '',
    },
    validators: { onChange: Schema.toStandardSchemaV1(CreateFields) },
  })
  const values = useSelector(createForm.store, (state) => state.values)
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false)
  const onCreateTitleChange = function onCreateTitleChange(title: string): void {
    createForm.setFieldValue('title', title)
    if (!slugManuallyEdited) {
      createForm.setFieldValue('slug', slugify(title))
    }
  }

  const onCreateSlugChange = function onCreateSlugChange(slug: string): void {
    createForm.setFieldValue('slug', slug)
    setSlugManuallyEdited(true)
  }

  const onCreateTemplateChange = function onCreateTemplateChange(templateSlug: string): void {
    createForm.setFieldValue('templateSlug', templateSlug)
    if (templateSlug) {
      createForm.setFieldValue('content', '')
    }
  }

  const resetInput = (parentId: string | undefined, clearError: () => void): void => {
    createForm.setFieldValue('title', '')
    createForm.setFieldValue('slug', '')
    createForm.setFieldValue('content', '')
    createForm.setFieldValue('parentId', parentId)
    clearError()
    setSlugManuallyEdited(false)
    createForm.setFieldValue('templateSlug', '')
  }
  const validate = (): unknown => createForm.validate('change')
  const isValid = (): boolean => createForm.state.isValid
  return {
    values,
    resetInput,
    validate,
    isValid,
    setContent: (value) => {
      createForm.setFieldValue('content', value)
    },
    onTitleChange: onCreateTitleChange,
    onSlugChange: onCreateSlugChange,
    onTemplateChange: onCreateTemplateChange,
  }
}

export const useCreatePageForm = function useCreatePageForm(
  workspaceSlug: string | undefined,
  projectId: string,
): WikiCreateForm {
  const seed = useWikiSeed()
  const [creating, setCreating] = useState(seed.mode === 'create' || Boolean(seed.createTitle))
  const input = useWikiCreateInput(seed)
  const {
    title: createTitle,
    slug: createSlug,
    content: createContent,
    parentId: createParentId,
    templateSlug: createTemplateSlug,
  } = input.values
  const [createError, setCreateError] = useState<string>()
  const [createSaving, setCreateSaving] = useState(false)

  const startCreate = function startCreate(parentId?: string | null): void {
    setCreating(true)
    input.resetInput(parentId ?? undefined, () => {
      setCreateError(undefined)
    })
  }

  const cancelCreate = function cancelCreate(): void {
    setCreating(false)
    setCreateError(undefined)
  }

  const submitCreate = async function submitCreate(): Promise<string | undefined> {
    await input.validate()
    if (!input.isValid()) {
      setCreateError('Check the title, slug, and content limits.')
      return undefined
    }
    const validatedSlug = (): string | undefined => {
      if (!createTitle.trim()) {
        setCreateError('Title is required.')
        return undefined
      }
      const finalSlug = createSlug.trim() || slugify(createTitle)
      if (!finalSlug) {
        setCreateError('Slug could not be derived from title.')
        return undefined
      }
      return finalSlug
    }
    const finalSlug = validatedSlug()
    if (Predicate.isNullish(finalSlug)) {
      return undefined
    }
    setCreateSaving(true)
    setCreateError(undefined)
    try {
      const created = unwrapResult(
        await createWikiPage({
          workspaceSlug,
          projectId: projectId || undefined,
          title: createTitle.trim(),
          slug: finalSlug,
          ...(createTemplateSlug ? { templateSlug: createTemplateSlug } : { content: createContent }),
          ...(Predicate.isNotNullish(createParentId) && String.isNonEmpty(createParentId)
            ? { parentId: createParentId }
            : {}),
        }),
      )
      setCreating(false)
      setCreateSaving(false)
      return created.slug
    } catch (caughtError) {
      setCreateError(`Create failed: ${globalThis.String(caughtError)}`)
    }
    setCreateSaving(false)
    return undefined
  }

  return {
    creating,
    setCreating,
    createTitle,
    createSlug,
    createContent,
    setCreateContent: input.setContent,
    createParentId,
    createError,
    createSaving,
    createTemplateSlug,
    startCreate,
    cancelCreate,
    onCreateTitleChange: input.onTitleChange,
    onCreateSlugChange: input.onSlugChange,
    onCreateTemplateChange: input.onTemplateChange,
    submitCreate,
  }
}
