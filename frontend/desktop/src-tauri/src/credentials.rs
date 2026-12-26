//! Secrets the desktop app must keep between launches. Stored in Windows Credential Manager,
//! never in SQLite, files, or WebView storage.
//!
//! Two scopes:
//! - **WebView** names (`WEBVIEW_KEYS`): the account refresh token. The `credential_*` commands
//!   accept only these, so a compromised page cannot read or overwrite other entries.
//! - **Runtime** names (`RUNTIME_KEYS`): the local engine's signing secrets and the user's provider
//!   keys. Only Rust reads them, to pass them to the engine process. The WebView can store or
//!   remove a provider key through `provider_key_*` commands but can never read one back.

use thiserror::Error;

const SERVICE: &str = "com.pexveth.desktop";
const WEBVIEW_KEYS: &[&str] = &["auth.refresh_token"];
const MAX_SECRET_BYTES: usize = 2048;

/// Engine secrets, generated on first launch.
pub const ENGINE_AUTH_SECRET: &str = "engine.auth_token_secret";
pub const ENGINE_API_KEY_PEPPER: &str = "engine.api_key_pepper";

/// Provider settings the user can enter in Settings → Providers, and the engine variable each
/// one becomes. Base URLs and names are not secret but live here so a provider's settings stay together.
pub const PROVIDER_FIELDS: &[(&str, &str)] = &[
    ("groq", "GROQ_API_KEY"),
    ("openrouter", "OPENROUTER_API_KEY"),
    ("nvidia", "NVIDIA_API_KEY"),
    ("cloudflare_account_id", "CLOUDFLARE_ACCOUNT_ID"),
    ("cloudflare_api_token", "CLOUDFLARE_API_TOKEN"),
    ("custom_base_url", "OPENAI_COMPATIBLE_BASE_URL"),
    ("custom_api_key", "OPENAI_COMPATIBLE_API_KEY"),
    ("custom_name", "OPENAI_COMPATIBLE_NAME"),
    ("custom_image_model", "OPENAI_COMPATIBLE_IMAGE_MODEL"),
    ("brave_search", "BRAVE_SEARCH_API_KEY"),
    ("tavily", "TAVILY_API_KEY"),
];

#[derive(Debug, Error)]
pub enum CredentialError {
    #[error("credential name is not allowed")]
    NotAllowed,
    #[error("credential value is too large")]
    TooLarge,
    #[error("credential store unavailable: {0}")]
    Store(String),
}

fn is_runtime_key(key: &str) -> bool {
    key == ENGINE_AUTH_SECRET
        || key == ENGINE_API_KEY_PEPPER
        || key.strip_prefix("provider.").is_some_and(|f| PROVIDER_FIELDS.iter().any(|(name, _)| *name == f))
}

fn raw_entry(key: &str) -> Result<keyring::Entry, CredentialError> {
    keyring::Entry::new(SERVICE, key).map_err(|e| CredentialError::Store(e.to_string()))
}

fn raw_get(key: &str) -> Result<Option<String>, CredentialError> {
    match raw_entry(key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(CredentialError::Store(e.to_string())),
    }
}

fn raw_set(key: &str, value: &str) -> Result<(), CredentialError> {
    if value.len() > MAX_SECRET_BYTES {
        return Err(CredentialError::TooLarge);
    }
    raw_entry(key)?.set_password(value).map_err(|e| CredentialError::Store(e.to_string()))
}

fn raw_delete(key: &str) -> Result<(), CredentialError> {
    match raw_entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(CredentialError::Store(e.to_string())),
    }
}

fn webview_key(key: &str) -> Result<&str, CredentialError> {
    WEBVIEW_KEYS.contains(&key).then_some(key).ok_or(CredentialError::NotAllowed)
}

fn runtime_key(key: &str) -> Result<&str, CredentialError> {
    is_runtime_key(key).then_some(key).ok_or(CredentialError::NotAllowed)
}

// WebView scope.

pub fn get(key: &str) -> Result<Option<String>, CredentialError> {
    raw_get(webview_key(key)?)
}

pub fn set(key: &str, value: &str) -> Result<(), CredentialError> {
    let key = webview_key(key)?;
    raw_set(key, value)
}

pub fn delete(key: &str) -> Result<(), CredentialError> {
    raw_delete(webview_key(key)?)
}

// Runtime scope (Rust only).

pub fn runtime_get(key: &str) -> Result<Option<String>, CredentialError> {
    raw_get(runtime_key(key)?)
}

pub fn runtime_set(key: &str, value: &str) -> Result<(), CredentialError> {
    let key = runtime_key(key)?;
    raw_set(key, value)
}

pub fn runtime_delete(key: &str) -> Result<(), CredentialError> {
    raw_delete(runtime_key(key)?)
}

pub fn provider_key_name(field: &str) -> Result<String, CredentialError> {
    let name = format!("provider.{field}");
    runtime_key(&name)?;
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_names_outside_the_allow_list() {
        assert!(matches!(get("anything.else"), Err(CredentialError::NotAllowed)));
        assert!(matches!(set("../x", "v"), Err(CredentialError::NotAllowed)));
        assert!(matches!(delete(""), Err(CredentialError::NotAllowed)));
    }

    #[test]
    fn webview_scope_cannot_reach_runtime_secrets() {
        assert!(matches!(get(ENGINE_AUTH_SECRET), Err(CredentialError::NotAllowed)));
        assert!(matches!(get("provider.groq"), Err(CredentialError::NotAllowed)));
        assert!(matches!(runtime_get("auth.refresh_token"), Err(CredentialError::NotAllowed)));
    }

    #[test]
    fn provider_fields_are_validated() {
        assert_eq!(provider_key_name("groq").unwrap(), "provider.groq");
        assert!(matches!(provider_key_name("groq/../x"), Err(CredentialError::NotAllowed)));
        assert!(matches!(provider_key_name("aws"), Err(CredentialError::NotAllowed)));
    }

    #[test]
    fn rejects_oversized_values_before_touching_the_store() {
        let big = "x".repeat(MAX_SECRET_BYTES + 1);
        assert!(matches!(set("auth.refresh_token", &big), Err(CredentialError::TooLarge)));
        assert!(matches!(runtime_set("provider.groq", &big), Err(CredentialError::TooLarge)));
    }
}
