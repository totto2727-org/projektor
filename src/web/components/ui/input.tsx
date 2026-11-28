import type { JSX, InputHTMLAttributes, Ref, TextareaHTMLAttributes } from 'react'

import { Input as PrimitiveInput } from '@/components/generated/input.tsx'
import { Textarea as PrimitiveTextarea } from '@/components/generated/textarea.tsx'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  class?: string
  inputRef?: Ref<HTMLInputElement>
}
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  class?: string
  inputRef?: Ref<HTMLTextAreaElement>
}
export const Input = ({ class: legacyClass, className, inputRef, ...props }: InputProps): JSX.Element => (
  <PrimitiveInput
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward native control attributes before assigning the inputRef and merged classes.
    {...props}
    ref={inputRef}
    // oxlint-disable-next-line react/forbid-component-props -- Merge both class props on the input element that receives the native ref.
    className={[legacyClass, className].filter(Boolean).join(' ')}
  />
)
export const Textarea = ({ class: legacyClass, className, inputRef, ...props }: TextareaProps): JSX.Element => (
  <PrimitiveTextarea
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward native control attributes before assigning the inputRef and merged classes.
    {...props}
    ref={inputRef}
    // oxlint-disable-next-line react/forbid-component-props -- Merge both class props on the textarea element that receives the native ref.
    className={[legacyClass, className].filter(Boolean).join(' ')}
  />
)
