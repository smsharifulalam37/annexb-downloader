//! Ask the server about a file before downloading it: size, name, and whether it
//! can be resumed (and so split across connections).

use crate::error::{Error, Result};
use crate::names;
use crate::types::RequestHeaders;
use reqwest::header::{self, HeaderMap, HeaderValue};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub final_url: String,
    pub file_name: String,
    pub size: Option<u64>,
    pub resumable: bool,
    pub mime: Option<String>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
}

pub fn apply_headers(mut rb: RequestBuilder, h: &RequestHeaders) -> RequestBuilder {
    if let Some(r) = &h.referrer {
        rb = rb.header(header::REFERER, r);
    }
    if let Some(ua) = &h.user_agent {
        rb = rb.header(header::USER_AGENT, ua);
    }
    if let Some(c) = &h.cookies {
        rb = rb.header(header::COOKIE, c);
    }
    if let Some((u, p)) = &h.auth {
        rb = rb.basic_auth(u, Some(p));
    }
    rb
}

fn hval(h: &HeaderMap, name: header::HeaderName) -> Option<String> {
    h.get(name).and_then(|v: &HeaderValue| v.to_str().ok()).map(str::to_string)
}

/// "bytes 0-0/1234" -> Some(1234); "bytes 0-0/*" -> None
pub fn total_from_content_range(v: &str) -> Option<u64> {
    v.rsplit_once('/').and_then(|(_, t)| t.trim().parse().ok())
}

/// GET with `Range: bytes=0-0`. A 206 means ranges work; a 200 means they don't.
pub async fn probe(client: &Client, url: &str, h: &RequestHeaders) -> Result<ProbeResult> {
    let rb = apply_headers(client.get(url).header(header::RANGE, "bytes=0-0"), h);
    let resp = rb.send().await?;
    let status = resp.status();
    if !(status.is_success()) {
        return Err(Error::Status(status.as_u16()));
    }
    let hs = resp.headers().clone();
    let final_url = resp.url().to_string();
    let (size, resumable) = if status == StatusCode::PARTIAL_CONTENT {
        let total = hval(&hs, header::CONTENT_RANGE).and_then(|v| total_from_content_range(&v));
        (total, total.is_some())
    } else {
        (resp.content_length(), false)
    };
    drop(resp); // don't read the body; the connection is closed

    let file_name = hval(&hs, header::CONTENT_DISPOSITION)
        .and_then(|v| names::from_content_disposition(&v))
        .or_else(|| names::from_url(&final_url))
        .or_else(|| names::from_url(url))
        .unwrap_or_else(|| "download".into());

    let mime = hval(&hs, header::CONTENT_TYPE);
    Ok(ProbeResult {
        final_url,
        file_name: names::sanitize(&names::with_mime_ext(&file_name, mime.as_deref())),
        size,
        resumable,
        mime,
        etag: hval(&hs, header::ETAG),
        last_modified: hval(&hs, header::LAST_MODIFIED),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn content_range() {
        assert_eq!(super::total_from_content_range("bytes 0-0/1234"), Some(1234));
        assert_eq!(super::total_from_content_range("bytes 0-0/*"), None);
    }
}
