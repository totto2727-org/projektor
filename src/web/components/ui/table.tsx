import type { JSX, HTMLAttributes, ReactNode } from 'react'

import {
  Table as PrimitiveTable,
  TableHeader as PrimitiveTableHeader,
  TableBody as PrimitiveTableBody,
  TableRow as PrimitiveTableRow,
  TableHead as PrimitiveTableHead,
  TableCell as PrimitiveTableCell,
} from '@/components/generated/table.tsx'

export interface TableProps {
  class?: string
  className?: string
  children: ReactNode
}
export const Table = ({ class: legacyClass, className, children }: TableProps): JSX.Element => (
  <PrimitiveTable
    // oxlint-disable-next-line react/forbid-component-props -- Apply merged caller classes to the native table inside the generated scroll container.
    className={[legacyClass, className].filter(Boolean).join(' ')}
  >
    {children}
  </PrimitiveTable>
)
export const TableHead = ({ children }: { children: ReactNode }): JSX.Element => (
  <PrimitiveTableHeader>{children}</PrimitiveTableHeader>
)
export const TableBody = ({ children }: { children: ReactNode }): JSX.Element => (
  <PrimitiveTableBody>{children}</PrimitiveTableBody>
)
export const TableRow = ({
  class: legacyClass,
  className,
  ...props
}: HTMLAttributes<HTMLTableRowElement> & { class?: string; children: ReactNode }): JSX.Element => (
  <PrimitiveTableRow
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward table content, accessibility attributes and handlers before applying the merged classes.
    {...props}
    // oxlint-disable-next-line react/forbid-component-props -- Apply the theme divider and caller row classes to the generated tr.
    className={['border-border', legacyClass, className].filter(Boolean).join(' ')}
  />
)
export const TableHeaderCell = ({
  class: legacyClass,
  className,
  ...props
}: HTMLAttributes<HTMLTableCellElement> & { class?: string; children?: ReactNode }): JSX.Element => (
  <PrimitiveTableHead
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward table content, accessibility attributes and handlers before applying the merged classes.
    {...props}
    // oxlint-disable-next-line react/forbid-component-props -- Apply header alignment and width classes to the generated th.
    className={[legacyClass, className].filter(Boolean).join(' ')}
  />
)
export const TableCell = ({
  class: legacyClass,
  className,
  muted = false,
  ...props
}: HTMLAttributes<HTMLTableCellElement> & {
  class?: string
  muted?: boolean
  children: ReactNode
}): JSX.Element => (
  <PrimitiveTableCell
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward table content, accessibility attributes and handlers before applying the merged classes.
    {...props}
    // oxlint-disable-next-line react/forbid-component-props -- Muted cells need monospace text and caller overrides on the same td.
    className={[muted && 'font-mono text-xs text-muted-foreground', legacyClass, className].filter(Boolean).join(' ')}
  />
)
