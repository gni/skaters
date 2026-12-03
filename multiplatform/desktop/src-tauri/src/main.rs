#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

mod api_command;
mod credential_store;
mod os_credential_store;
mod http_client;
mod request_policy;
mod session_cookies;
mod session_coordinator;
mod session_state;
mod location_socket;
mod location_socket_command;
mod native_config;
mod map_client;
mod map_commands;
mod map_tile_format;
mod offline_catalog;
mod offline_map_reader;
mod offline_map_download;
mod offline_map_storage;
mod offline_map_manager;
mod offline_map_command;
mod startup;
mod startup_command;
mod external_links;
mod tls_policy;

fn allow_application_navigation(url: &reqwest::Url) -> bool {
    let local_origin = if cfg!(target_os = "windows") {
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost")
    } else {
        url.scheme() == "tauri" && url.host_str() == Some("localhost")
    };
    local_origin && url.port().is_none()
        && url.username().is_empty() && url.password().is_none()
        && matches!(url.path(), "" | "/" | "/index.html")
        && url.query().is_none() && url.fragment().is_none()
}

fn main() {
    tls_policy::install().expect("Failed to initialize hybrid TLS policy");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let config = native_config::NativeConfig::load().map_err(std::io::Error::other)?;
            let maps = map_client::NativeMapClient::new(&config.backend_origin)
                .map_err(std::io::Error::other)?;
            let session = tauri::async_runtime::block_on(startup::initialize_session_service(&config))
                .map_err(std::io::Error::other)?;
            app.manage(session);
            app.manage(maps);
            if offline_map_command::enabled() {
                let offline_maps = offline_map_manager::OfflineMapManager::new(
                    app.path().app_local_data_dir()?, &config.backend_origin,
                ).map_err(std::io::Error::other)?;
                app.manage(std::sync::Arc::new(offline_maps));
            }

            let window_config = app.config().app.windows.iter()
                .find(|window| window.label == "main")
                .ok_or_else(|| std::io::Error::other("Missing main window configuration"))?;
            tauri::WebviewWindowBuilder::from_config(app, window_config)?
                .on_navigation(allow_application_navigation)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_download(|_, _| false)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api_command::skaters_api_request,
            map_commands::skaters_map_tile,
            map_commands::skaters_map_geocode,
            offline_map_command::skaters_offline_map_request,
            location_socket_command::skaters_location_socket_request,
            startup_command::skaters_native_ready,
            external_links::skaters_open_external,
        ])
        .run(tauri::generate_context!())
        .expect("Failed to initialize the Skaters desktop application");
}
