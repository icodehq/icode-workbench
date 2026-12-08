import { request } from './client'
import type {
  SSHGenerateResult,
  SSHStatus,
  SSHTestResult,
  SSHTrustResult,
} from '../types/onboarding'

export interface SSHScope {
  repoId?: string
  attemptId?: string
}

export function sshStatus(hostId: string, scope: SSHScope): Promise<SSHStatus> {
  return request<SSHStatus>(`/v1/hosts/${encodeURIComponent(hostId)}/ssh/status`, {
    method: 'POST',
    body: scope,
  })
}

export function sshGenerate(
  hostId: string,
  scope: SSHScope,
  consent: boolean,
): Promise<SSHGenerateResult> {
  return request<SSHGenerateResult>(`/v1/hosts/${encodeURIComponent(hostId)}/ssh/generate`, {
    method: 'POST',
    body: { ...scope, consent },
  })
}

export function sshTest(
  hostId: string,
  scope: SSHScope,
  url: string,
): Promise<SSHTestResult> {
  return request<SSHTestResult>(`/v1/hosts/${encodeURIComponent(hostId)}/ssh/test`, {
    method: 'POST',
    body: { ...scope, url },
  })
}

export function sshTrust(
  hostId: string,
  scope: SSHScope,
  input: { host: string; port: number; fingerprints: string[] },
): Promise<SSHTrustResult> {
  return request<SSHTrustResult>(`/v1/hosts/${encodeURIComponent(hostId)}/ssh/trust`, {
    method: 'POST',
    body: { ...scope, ...input },
  })
}
