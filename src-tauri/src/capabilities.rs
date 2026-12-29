//! Single source of truth for per-provider runtime capabilities.
//! Exposed to the frontend via `AgentStatus.capabilities` so the UI hides or adapts
//! unsupported controls per provider instead of failing at runtime.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProviderCapabilities {
    pub acp_support: bool,
    pub supports_images: bool,
    pub supports_effort: bool,
    pub live_permissions: bool,
    pub model_discovery: bool,
    pub quota_tracking: bool,
    pub resume_session: bool,
}

pub fn capabilities_for(provider: &str) -> ProviderCapabilities {
    match provider {
        "agy" => ProviderCapabilities {
            acp_support: true,
            supports_images: true,
            supports_effort: true,
            live_permissions: true,
            model_discovery: true,
            quota_tracking: true,
            resume_session: true,
        },
        "opencode" => ProviderCapabilities {
            acp_support: true,
            supports_images: true,
            supports_effort: false,
            live_permissions: true,
            model_discovery: true,
            quota_tracking: false,
            resume_session: true,
        },
        "claude" => ProviderCapabilities {
            acp_support: false,
            supports_images: true,
            supports_effort: true,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: true,
        },
        "codex" => ProviderCapabilities {
            acp_support: false,
            supports_images: true,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: true,
        },
        "gemini" => ProviderCapabilities {
            acp_support: false,
            supports_images: true,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: true,
        },
        "kiro" => ProviderCapabilities {
            acp_support: true,
            supports_images: false,
            supports_effort: false,
            live_permissions: true,
            model_discovery: false,
            quota_tracking: false,
            resume_session: false,
        },
        "cursor" => ProviderCapabilities {
            acp_support: false,
            supports_images: true,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: false,
        },
        "aider" => ProviderCapabilities {
            acp_support: false,
            supports_images: true,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: false,
        },
        "copilot" => ProviderCapabilities {
            acp_support: false,
            supports_images: false,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: false,
        },
        _ => ProviderCapabilities {
            acp_support: false,
            supports_images: false,
            supports_effort: false,
            live_permissions: false,
            model_discovery: false,
            quota_tracking: false,
            resume_session: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_matrix_matches_verified_providers() {
        let agy = capabilities_for("agy");
        assert!(agy.acp_support && agy.quota_tracking && agy.supports_effort);

        let oc = capabilities_for("opencode");
        assert!(oc.acp_support && oc.model_discovery && !oc.quota_tracking);

        let cl = capabilities_for("claude");
        assert!(!cl.acp_support && cl.supports_effort && cl.resume_session);

        let cx = capabilities_for("codex");
        assert!(!cx.acp_support && cx.supports_images && cx.resume_session);
    }
}
