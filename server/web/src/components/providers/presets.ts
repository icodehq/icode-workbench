export interface ProviderHarnessInfo {
  id: string
  label: string
  protocol: string
}

/** Harnesses with a Go provider recipe, in catalog order. */
export const PROVIDER_HARNESSES: ProviderHarnessInfo[] = [
  { id: 'claude', label: 'Claude Code', protocol: 'Anthropic Messages API' },
  { id: 'codex', label: 'Codex', protocol: 'OpenAI Responses API' },
  { id: 'opencode', label: 'OpenCode', protocol: 'OpenAI Chat Completions API' },
  { id: 'pi', label: 'Pi', protocol: 'OpenAI Chat Completions API' },
]

export interface ProviderPreset {
  id: string
  harness: string
  name: string
  baseUrl: string
  model: string
  authStyle?: string
}

/**
 * Starting points for the provider form. Model IDs drift; every field stays
 * editable, and these are public endpoint facts rather than a catalog.
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'claude-anthropic',
    harness: 'claude',
    name: 'Anthropic API',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-opus-5',
    authStyle: 'api_key',
  },
  {
    id: 'claude-deepseek',
    harness: 'claude',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash[1M]',
    authStyle: 'auth_token',
  },
  {
    id: 'claude-kimi-coding',
    harness: 'claude',
    name: 'Kimi For Coding',
    baseUrl: 'https://api.kimi.com/coding/',
    model: 'kimi-for-coding',
    authStyle: 'auth_token',
  },
  {
    id: 'claude-zai',
    harness: 'claude',
    name: 'Z.ai GLM',
    baseUrl: 'https://api.z.ai/api/anthropic',
    model: 'glm-5.3[1M]',
    authStyle: 'auth_token',
  },
  {
    id: 'codex-openai',
    harness: 'codex',
    name: 'OpenAI API',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.1-codex',
  },
  {
    id: 'codex-kimi',
    harness: 'codex',
    name: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3',
  },
  {
    id: 'opencode-openai',
    harness: 'opencode',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.1',
  },
  {
    id: 'opencode-deepseek',
    harness: 'opencode',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'opencode-kimi',
    harness: 'opencode',
    name: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3',
  },
  {
    id: 'pi-openai',
    harness: 'pi',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.1',
  },
]

export function presetsFor(harness: string): ProviderPreset[] {
  return PROVIDER_PRESETS.filter((preset) => preset.harness === harness)
}
