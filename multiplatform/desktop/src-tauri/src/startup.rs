use std::sync::Arc;

use crate::credential_store::CredentialStore;
use crate::http_client::NativeHttpClient;
use crate::native_config::NativeConfig;
use crate::os_credential_store::OsCredentialStore;
use crate::session_coordinator::SessionCoordinator;

/// Initialize only after acquiring exclusive application-instance ownership.
pub(crate) async fn initialize_session_service(config: &NativeConfig) -> Result<SessionCoordinator, &'static str> {
    let client = NativeHttpClient::new(&config.backend_origin)?;
    let store: Arc<dyn CredentialStore> = Arc::new(
        OsCredentialStore::new(&config.backend_origin, &config.cookie_name)
            .map_err(|error| error.user_message())?
    );
    SessionCoordinator::start(client, &config.cookie_name, store).await
}
