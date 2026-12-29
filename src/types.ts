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
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentStatus {
  id: ProviderId;
  name: string;
  command: string;
  installed: boolean;
  resolved_path: string | null;
  version: string | null;
  protocol: string;
  supports_images: boolean;
  install_hint: string;
  models: string[];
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

export interface AgentStreamEvent {
  session_id: string;
  kind:
    | "text"
    | "thought"
    | "tool"
    | "usage"
    | "error"
    | "auth_error"
    | "done"
    | "status"
    | "session";
  content: string;
  tool_name?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cached_tokens?: number | null;
  thinking_tokens?: number | null;
  usage_is_cumulative?: boolean | null;
  duration_ms?: number | null;
  provider_session_id?: string | null;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  attachments?: string[];
  thoughts?: string[];
  tools?: { name: string; input: string }[];
  error?: boolean;
  authError?: boolean;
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

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: string[];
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
  provider: ProviderId;
  providerSessionId?: string | null;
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
