use reqwest::Url;

use crate::session_cookies::CookieNames;

pub(crate) struct NativeConfig {
    pub(crate) backend_origin: String,
    pub(crate) cookie_name: String,
}

impl NativeConfig {
    pub(crate) fn load() -> Result<Self, &'static str> {
        let origin = option_env!("SKATERS_NATIVE_BACKEND_ORIGIN")
            .ok_or("Native backend configuration is missing")?;
        let cookie_name = option_env!("SKATERS_NATIVE_COOKIE_NAME")
            .ok_or("Native session cookie configuration is missing")?;
        let url = Url::parse(origin).map_err(|_| "Invalid native backend origin")?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Invalid native backend origin");
        }
        CookieNames::new(cookie_name)?;
        Ok(Self {
            backend_origin: url.origin().ascii_serialization(),
            cookie_name: cookie_name.to_owned(),
        })
    }
}
