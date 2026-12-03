use rustls::crypto::aws_lc_rs::{
    cipher_suite::{TLS13_AES_256_GCM_SHA384, TLS13_CHACHA20_POLY1305_SHA256},
    default_provider,
    kx_group::X25519MLKEM768,
};

pub(crate) fn install() -> Result<(), &'static str> {
    let mut provider = default_provider();
    provider.kx_groups = vec![X25519MLKEM768];
    provider.cipher_suites = vec![TLS13_AES_256_GCM_SHA384, TLS13_CHACHA20_POLY1305_SHA256];
    provider.install_default().map_err(|_| "Unable to install hybrid TLS cryptographic provider")
}
