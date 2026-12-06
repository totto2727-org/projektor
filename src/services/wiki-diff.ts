import { Array, Iterable, Number, Option, Predicate } from 'effect'

// Bounded LCS preserves the existing wiki conflict/revision diff contract.
const MAX_DIFF_CELLS = 1_000_000
const EMPTY_LCS_LENGTH = 0
const FIRST_LINE_INDEX = 0
const FIRST_LINE_NUMBER = 1
const DIFF_CONTEXT_EDGES = 2
interface DiffOp {
  type: 'equal' | 'add' | 'remove'
  line: string
}
interface DiffHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: string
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
  return globalThis.Array.from(
    Iterable.unfold<[oldIndex: number, newIndex: number], DiffOp>(
      [FIRST_LINE_INDEX, FIRST_LINE_INDEX],
      ([oldIndex, newIndex]) => {
        const hasOld = oldIndex < oldLines.length
        const hasNew = newIndex < newLines.length
        if (!hasOld && !hasNew) {
          return Option.none()
        }
        const oldLine = oldLines[oldIndex]
        const newLine = newLines[newIndex]
        const nextOld = Number.increment(oldIndex)
        const nextNew = Number.increment(newIndex)
        if (hasOld && hasNew && oldLine === newLine) {
          return Option.some([{ type: 'equal', line: oldLine }, [nextOld, nextNew]])
        }
        if (hasNew && (!hasOld || dp[nextOld][newIndex] < dp[oldIndex][nextNew])) {
          return Option.some([{ type: 'add', line: newLine }, [oldIndex, nextNew]])
        }
        return Option.some([{ type: 'remove', line: oldLine }, [nextOld, newIndex]])
      },
    ),
  )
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
  const hunks: DiffHunk[] = []
  Iterable.forEach(groups, ([gStart, gEnd], index) => {
    const sliceStart = Math.max(FIRST_LINE_INDEX, gStart - CONTEXT)
    const sliceEnd = Math.min(ops.length, Number.increment(gEnd + CONTEXT))
    const slice = ops.slice(sliceStart, sliceEnd)
    const previous = Option.getOrUndefined(Array.last(hunks))
    // Between disjoint hunks every line is unchanged, so both line numbers advance by the same gap.
    const previousEnd = Predicate.isNotNullish(previous)
      ? Number.increment(groups[Number.decrement(index)][1] + CONTEXT)
      : FIRST_LINE_INDEX
    const gap = sliceStart - previousEnd
    hunks.push({
      oldStart: (Predicate.isNotNullish(previous) ? previous.oldStart + previous.oldCount : FIRST_LINE_NUMBER) + gap,
      oldCount: slice.filter((op) => op.type !== 'add').length,
      newStart: (Predicate.isNotNullish(previous) ? previous.newStart + previous.newCount : FIRST_LINE_NUMBER) + gap,
      newCount: slice.filter((op) => op.type !== 'remove').length,
      lines: slice.map((op) => `${diffPrefix(op)}${op.line}`).join('\n'),
    })
  })
  const formatted = hunks.map(
    ({ oldStart, oldCount, newStart, newCount, lines }) =>
      `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${lines}`,
  )
  return `--- base\n+++ current\n${formatted.join('\n')}`
}
