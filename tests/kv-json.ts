import type { Schema } from 'effect'

// Native KV's JSON mode parses without a reviver, so every successful result is a mutable JSON value.
export const parseStoredJson: (value: string) => Schema.MutableJson = JSON.parse
