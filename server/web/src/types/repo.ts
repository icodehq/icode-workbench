export interface RepoPreparation {
  state: 'preparing' | 'ready' | 'failed'
  phase: string
  detail: string
  error?: string
  attempts: number
}

export interface Repo {
  id: string
  path: string
  name: string
  defaultBranch: string
  available: boolean
  problem?: string
  preparation?: RepoPreparation
  createdAt: string
  updatedAt: string
}
