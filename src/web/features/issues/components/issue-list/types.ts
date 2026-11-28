export interface ProjectMeta {
  workspace_slug: string
  id: string
  key: string
  name: string
  description: string | null
}

type StateSetter<T> = React.Dispatch<React.SetStateAction<T>>
export interface CreateIssueModalState {
  workspaceSlug: string | undefined
  createValid: boolean
  showCreateModal: boolean
  setShowCreateModal: StateSetter<boolean>
  createTitle: string
  setCreateTitle: StateSetter<string>
  createBody: string
  setCreateBody: StateSetter<string>
  createPriority: string
  setCreatePriority: StateSetter<string>
  createStatusId: string
  setCreateStatusId: StateSetter<string>
  createProjectId: string
  setCreateProjectId: StateSetter<string>
  createTypeId: string
  setCreateTypeId: StateSetter<string>
  submittingCreate: boolean
  createError: string | undefined
  openCreateModal: () => void
  submitCreate: (payload: FormData) => void
}
