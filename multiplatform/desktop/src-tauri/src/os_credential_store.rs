use crate::credential_store::{CredentialStore, CredentialStoreError};

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
compile_error!("No supported desktop credential store for this platform");

const SERVICE_NAME: &str = "Skaters Native Session v1";
const MAX_RECORD_BYTES: usize = 512;

pub(crate) struct OsCredentialStore {
    scope: String,
}

impl OsCredentialStore {
    /// Both arguments must originate from validated native configuration.
    pub(crate) fn new(origin: &str, cookie_name: &str) -> Result<Self, CredentialStoreError> {
        let scope = format!("{origin}|{cookie_name}");
        if !origin.starts_with("https://")
            || !cookie_name.starts_with("__Host-")
            || scope.len() > 512
            || scope.bytes().any(|byte| !(0x21..=0x7e).contains(&byte))
        {
            return Err(CredentialStoreError::InvalidRecord);
        }
        Ok(Self { scope })
    }

    fn entry(&self) -> Result<keyring::Entry, CredentialStoreError> {
        keyring::Entry::new(SERVICE_NAME, &self.scope)
            .map_err(|_| CredentialStoreError::Unavailable)
    }
}

fn valid_record(record: &str) -> bool {
    !record.is_empty() && record.len() <= MAX_RECORD_BYTES && record.is_ascii()
}

impl CredentialStore for OsCredentialStore {
    fn load(&self) -> Result<Option<String>, CredentialStoreError> {
        match self.entry()?.get_password() {
            Ok(record) if valid_record(&record) => Ok(Some(record)),
            Ok(_) => Err(CredentialStoreError::InvalidRecord),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(keyring::Error::NoStorageAccess(_)) => Err(CredentialStoreError::AccessDenied),
            Err(_) => Err(CredentialStoreError::StorageFailed),
        }
    }

    fn replace(&self, record: &str) -> Result<(), CredentialStoreError> {
        if !valid_record(record) {
            return Err(CredentialStoreError::InvalidRecord);
        }
        self.entry()?.set_password(record).map_err(|error| match error {
            keyring::Error::NoStorageAccess(_) => CredentialStoreError::AccessDenied,
            _ => CredentialStoreError::StorageFailed,
        })
    }

    fn clear(&self) -> Result<(), CredentialStoreError> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(keyring::Error::NoStorageAccess(_)) => Err(CredentialStoreError::AccessDenied),
            Err(_) => Err(CredentialStoreError::StorageFailed),
        }
    }
}
