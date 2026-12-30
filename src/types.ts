export type ProviderId =
  | "agy"
  | "claude"
  | "codex"
  | "opencode"
  | "gemini"
  | "aider"
  | "cursor"
  | "copilot"
  | "kiro";
export type PermissionMode = "ask" | "auto-edit" | "full-auto";
export type EffortLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderCapabilities {
  acp_support: boolean;
  supports_images: boolean;
  supports_effort: boolean;
  live_permissions: boolean;
  model_discovery: boolean;
  quota_tracking: boolean;
  resume_session: boolean;
}

export interface AgentStatus {
  id: ProviderId;
  name: string;
  command: string;
  installed: boolean;
  resolved_path: string | null;
  version: string | null;
  protocol: string;
  supports_images: boolean;
  capabilities?: ProviderCapabilities;
  install_hint: string;
  models: string[];
  model_efforts?: Record<string, string[]>;
}

export interface AccountProfile {
  id: string;
  provider: ProviderId;
  label: string;
  email_or_user: string;
  plan: string;
  config_dir: string;
  active: boolean;
}

export interface AccountAuthStatus {
  logged_in: boolean;
  method: string;
  detail: string;
}

export interface HandoffConfig {
  workspaces: string[];
  accounts: AccountProfile[];
  binary_overrides: Record<string, string>;
  default_provider: string;
  default_permission: string;
  default_effort: string;
}

export interface AcpPermissionOption {
  option_id: string;
  name: string;
  kind: string;
}

export interface ToolCallItem {
  id?: string;
  name: string;
  input: string;
  output?: string;
  status?: "running" | "done" | "error";
  exitCode?: number;
  durationMs?: number;
  diff?: string;
  isSubagent?: boolean;
  subagentRole?: string;
}

export interface AgentStreamEvent {
  session_id: string;
  kind:
    | "text"
    | "thought"
    | "tool"
    | "tool_update"
    | "usage"
    | "error"
    | "auth_error"
    | "quota_error"
    | "cancelled"
    | "meta"
    | "done"
    | "status"
    | "session"
    | "mode";
  content: string;
  tool_name?: string | null;
  tool_id?: string | null;
  tool_status?: string | null;
  exit_code?: number | null;
  diff?: string | null;
  is_subagent?: boolean | null;
  subagent_role?: string | null;
  runtime_mode?: "acp" | "oneshot" | null;
  runtime_note?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cached_tokens?: number | null;
  thinking_tokens?: number | null;
  usage_is_cumulative?: boolean | null;
  duration_ms?: number | null;
  provider_session_id?: string | null;
}

export type MessageBlock =
  | { type: "thought"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; tool: ToolCallItem };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  blocks?: MessageBlock[];
  attachments?: string[];
  contexts?: ContextChip[];
  thoughts?: string[];
  tools?: ToolCallItem[];
  error?: boolean;
  authError?: boolean;
  quotaError?: boolean;
  cancelled?: boolean;
  ts: number;
  model?: string;
  provider?: ProviderId;
  effort?: EffortLevel;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  thinkingTokens?: number;
  durationMs?: number;
  startedAt?: number;
}

export interface McpServerEntry {
  id: string;
  name: string;
  source: string;
  config_path: string;
  transport: "stdio" | "remote";
  target: string;
  args: string[];
  enabled: boolean;
}

export interface SkillEntry {
  name: string;
  description: string;
  source: string;
  path: string;
}

export interface PluginEntry {
  name: string;
  version: string;
  source: string;
  path: string;
}

export interface RuleFileEntry {
  name: string;
  path: string;
  exists: boolean;
  size: number;
}

export interface ExtensionsSnapshot {
  mcp_servers: McpServerEntry[];
  skills: SkillEntry[];
  plugins: PluginEntry[];
  rule_files: RuleFileEntry[];
}

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: string[];
  contexts?: ContextChip[];
}

export interface PromptPreset {
  id: string;
  title: string;
  trigger: string;
  text: string;
  tags: string[];
  pinned: boolean;
  created_at: number;
  last_used_at: number;
}

export interface SavedLink {
  id: string;
  title: string;
  url: string;
  tags: string[];
  cached_md: string;
  cached_at: number;
  pinned: boolean;
  created_at: number;
}

export type ContextChipKind = "diff" | "git" | "folder" | "url" | "session";

export interface ContextChip {
  id: string;
  kind: ContextChipKind;
  label: string;
  content: string;
  source?: string;
  bytes: number;
  estTokens: number;
  truncated?: boolean;
}

export interface WorkspaceFileHit {
  name: string;
  rel_path: string;
  path: string;
  is_dir: boolean;
  size: number;
  est_tokens: number;
}

export interface ContextSnippetResult {
  title: string;
  content: string;
  bytes: number;
  est_tokens: number;
  truncated: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
}

export interface AgentSession {
  id: string;
  title: string;
  titleSource?: "default" | "fallback" | "auto" | "manual";
  provider: ProviderId;
  providerSessionId?: string | null;
  providerSessionIds?: Partial<Record<string, string>>;
  providerLastMsgCount?: Partial<Record<string, number>>;
  runtimeMode?: "acp" | "oneshot";
  runtimeNote?: string;
  archived?: boolean;
  model: string;
  effort: EffortLevel;
  permission: PermissionMode;
  accountId: string | null;
  cwd: string;
  branch?: string;
  status: "idle" | "running" | "error";
  messages: ChatMessage[];
  queue: QueuedPrompt[];
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  thinkingTokens?: number;
  lastDurationMs: number;
  createdAt: number;
  updatedAt?: number;
  pinned?: boolean;
}
