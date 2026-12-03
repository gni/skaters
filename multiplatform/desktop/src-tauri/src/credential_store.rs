/// Implementations must use operating-system-backed credential protection.
/// No plaintext file, environment variable or WebView storage fallback.
pub(crate) trait CredentialStore: Send + Sync {
    fn load(&self) -> Result<Option<String>, CredentialStoreError>;
    fn replace(&self, record: &str) -> Result<(), CredentialStoreError>;
    fn clear(&self) -> Result<(), CredentialStoreError>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CredentialStoreError {
    Unavailable,
    AccessDenied,
    InvalidRecord,
    StorageFailed,
}

impl CredentialStoreError {
    pub(crate) fn user_message(self) -> &'static str {
        match self {
            Self::Unavailable => "Secure credential storage is unavailable",
            Self::AccessDenied => "Secure credential storage access was denied",
            Self::InvalidRecord => "Stored session could not be restored",
            Self::StorageFailed => "Secure session storage failed",
        }
    }
}
