export interface Repo {
  id: string
  path: string
  name: string
  defaultBranch: string
  available: boolean
  problem?: string
  createdAt: string
  updatedAt: string
}
