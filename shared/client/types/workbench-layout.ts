/**
 * Owner-scoped Bots sidebar layout shared by `icode-api`, the desktop app, and
 * `icodectl layout`. Per-client `folded` state is intentionally absent.
 */
export interface WorkbenchLayoutFolder {
  id: string
  name: string
  icon?: string
  keys: string[]
}

export interface WorkbenchLayoutDocument {
  version: 1
  folders: WorkbenchLayoutFolder[]
  root: string[]
}

export interface WorkbenchLayoutResponse {
  layout: WorkbenchLayoutDocument
  revision: number
}

export type WorkbenchLayoutPlacement =
  | { kind: 'first' }
  | { kind: 'last' }
  | { kind: 'before'; ref: string }
  | { kind: 'after'; ref: string }

export type WorkbenchLayoutTarget =
  | { kind: 'root' }
  | { kind: 'folder'; folderId: string }

export interface WorkbenchLayoutOpBase {
  opId?: string
}

export interface MoveKeyLayoutOp extends WorkbenchLayoutOpBase {
  type: 'move_key'
  key: string
  target: WorkbenchLayoutTarget
  placement: WorkbenchLayoutPlacement
}

export interface MoveFolderLayoutOp extends WorkbenchLayoutOpBase {
  type: 'move_folder'
  folderId: string
  placement: WorkbenchLayoutPlacement
}

export interface CreateFolderLayoutOp extends WorkbenchLayoutOpBase {
  type: 'create_folder'
  name: string
  icon?: string
  keys?: string[]
}

export interface RenameFolderLayoutOp extends WorkbenchLayoutOpBase {
  type: 'rename_folder'
  folderId: string
  name: string
}

export interface SetFolderIconLayoutOp extends WorkbenchLayoutOpBase {
  type: 'set_folder_icon'
  folderId: string
  icon?: string
}

export interface DeleteFolderLayoutOp extends WorkbenchLayoutOpBase {
  type: 'delete_folder'
  folderId: string
}

export interface SetFolderMembersLayoutOp extends WorkbenchLayoutOpBase {
  type: 'set_folder_members'
  folderId: string
  keys: string[]
}

export type WorkbenchLayoutOp =
  | MoveKeyLayoutOp
  | MoveFolderLayoutOp
  | CreateFolderLayoutOp
  | RenameFolderLayoutOp
  | SetFolderIconLayoutOp
  | DeleteFolderLayoutOp
  | SetFolderMembersLayoutOp

export interface WorkbenchLayoutOpsRequest {
  baseRevision: number
  opId?: string
  op?: WorkbenchLayoutOp
  ops?: WorkbenchLayoutOp[]
}
