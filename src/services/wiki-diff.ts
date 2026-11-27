import { Array, Iterable, Number, Option, Predicate } from 'effect'

// Bounded LCS preserves the existing wiki conflict/revision diff contract.
const MAX_DIFF_CELLS = 1_000_000
const EMPTY_LCS_LENGTH = 0
const FIRST_LINE_INDEX = 0
const DIFF_CONTEXT_EDGES = 2
interface DiffOp {
  type: 'equal' | 'add' | 'remove'
  line: string
}
interface DiffTraceState {
  oldLines: Readonly<string[]>
  newLines: Readonly<string[]>
  ops: DiffOp[]
  cursor: {
    oldIndex: number
    newIndex: number
  }
}

const appendRemainingDiffOps = function appendRemainingDiffOps(state: DiffTraceState): void {
  while (state.cursor.oldIndex < state.oldLines.length) {
    state.ops.push({ type: 'remove', line: state.oldLines[state.cursor.oldIndex] })
    state.cursor.oldIndex = Number.increment(state.cursor.oldIndex)
  }
  while (state.cursor.newIndex < state.newLines.length) {
    state.ops.push({ type: 'add', line: state.newLines[state.cursor.newIndex] })
    state.cursor.newIndex = Number.increment(state.cursor.newIndex)
  }
}

const diffPrefix = (op: DiffOp): string => {
  if (op.type === 'add') {
    return '+'
  }
  return op.type === 'remove' ? '-' : ' '
}
const buildLcsTable = function buildLcsTable(oldLines: Readonly<string[]>, newLines: Readonly<string[]>): number[][] {
  const oldCount = oldLines.length
  const newCount = newLines.length
  const dp: number[][] = globalThis.Array.from({ length: Number.increment(oldCount) }, () =>
    globalThis.Array.from({ length: Number.increment(newCount) }, () => EMPTY_LCS_LENGTH),
  )
  Array.reduceRight(oldLines, dp[oldCount], (below, oldLine, index) => {
    const row = dp[index]
    Array.reduceRight(newLines, EMPTY_LCS_LENGTH, (right, newLine, newIndex) => {
      const length =
        oldLine === newLine ? Number.increment(below[Number.increment(newIndex)]) : Math.max(below[newIndex], right)
      row[newIndex] = length
      return length
    })
    return row
  })
  return dp
}

const traceLcsDiffOps = function traceLcsDiffOps(
  oldLines: Readonly<string[]>,
  newLines: Readonly<string[]>,
  dp: Readonly<number[][]>,
): DiffOp[] {
  const oldCount = oldLines.length
  const newCount = newLines.length
  const ops: DiffOp[] = []
  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < oldCount && newIndex < newCount) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      ops.push({ type: 'equal', line: oldLines[oldIndex] })
      oldIndex = Number.increment(oldIndex)
      newIndex = Number.increment(newIndex)
    } else if (dp[Number.increment(oldIndex)][newIndex] >= dp[oldIndex][Number.increment(newIndex)]) {
      ops.push({ type: 'remove', line: oldLines[oldIndex] })
      oldIndex = Number.increment(oldIndex)
    } else {
      ops.push({ type: 'add', line: newLines[newIndex] })
      newIndex = Number.increment(newIndex)
    }
  }
  appendRemainingDiffOps({ oldLines, newLines, ops, cursor: { oldIndex, newIndex } })
  return ops
}

const computeLineDiff = function computeLineDiff(oldLines: Readonly<string[]>, newLines: Readonly<string[]>): DiffOp[] {
  if (oldLines.length * newLines.length > MAX_DIFF_CELLS) {
    return [
      ...oldLines.map((line): DiffOp => ({ type: 'remove', line })),
      ...newLines.map((line): DiffOp => ({ type: 'add', line })),
    ]
  }
  return traceLcsDiffOps(oldLines, newLines, buildLcsTable(oldLines, newLines))
}

export const buildUnifiedDiff = function buildUnifiedDiff(baseContent: string, currentContent: string): string {
  if (baseContent === currentContent) {
    return ''
  }
  const ops = computeLineDiff(baseContent.split('\n'), currentContent.split('\n'))
  const CONTEXT = 3
  const groups: [number, number][] = []
  Iterable.forEach(ops, (op, index) => {
    if (op.type === 'equal') {
      return
    }
    const previous = Option.getOrUndefined(Array.last(groups))
    if (Predicate.isNotNullish(previous) && index - previous[1] <= CONTEXT * DIFF_CONTEXT_EDGES) {
      previous[1] = index
    } else {
      groups.push([index, index])
    }
  })
  if (Array.isArrayEmpty(groups)) {
    return ''
  }
  const hunks: string[] = []
  let previousStart = FIRST_LINE_INDEX
  let oldStart = 1
  let newStart = 1
  Iterable.forEach(groups, ([gStart, gEnd]) => {
    const sliceStart = Math.max(FIRST_LINE_INDEX, gStart - CONTEXT)
    const sliceEnd = Math.min(Number.decrement(ops.length), gEnd + CONTEXT)
    const slice = ops.slice(sliceStart, Number.increment(sliceEnd))
    Iterable.forEach(ops.slice(previousStart, sliceStart), (op) => {
      if (op.type !== 'add') {
        oldStart = Number.increment(oldStart)
      }
      if (op.type !== 'remove') {
        newStart = Number.increment(newStart)
      }
    })
    previousStart = sliceStart
    const oldCount = slice.filter((op) => op.type !== 'add').length
    const newCount = slice.filter((op) => op.type !== 'remove').length
    const lines = slice.map((op) => `${diffPrefix(op)}${op.line}`)
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${lines.join('\n')}`)
  })
  return `--- base\n+++ current\n${hunks.join('\n')}`
}
