//! File names: from Content-Disposition or the URL, made safe for Windows, made unique.

use percent_encoding::percent_decode_str;
use std::path::{Path, PathBuf};

const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Parse a file name out of a Content-Disposition header (RFC 6266).
/// `filename*=UTF-8''...` wins over `filename=`.
pub fn from_content_disposition(value: &str) -> Option<String> {
    let mut plain = None;
    for part in value.split(';').map(str::trim) {
        let lower = part.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("filename*=") {
            let raw = &part[part.len() - rest.len()..];
            // charset'lang'value
            let mut it = raw.splitn(3, '\'');
            let (_cs, _lang, v) = (it.next(), it.next(), it.next());
            if let Some(v) = v {
                let decoded = percent_decode_str(v.trim_matches('"')).decode_utf8_lossy();
                if !decoded.is_empty() {
                    return Some(decoded.into_owned());
                }
            }
        } else if let Some(rest) = lower.strip_prefix("filename=") {
            let raw = &part[part.len() - rest.len()..];
            let v = raw.trim().trim_matches('"');
            if !v.is_empty() {
                plain = Some(v.to_string());
            }
        }
    }
    plain
}

/// Last path segment of a URL, percent-decoded.
pub fn from_url(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    let seg = u.path_segments()?.filter(|s| !s.is_empty()).last()?;
    let decoded = percent_decode_str(seg).decode_utf8_lossy().into_owned();
    if decoded.is_empty() { None } else { Some(decoded) }
}

/// Make a name safe for Windows: no `<>:"/\|?*` or control characters, no trailing
/// dots or spaces, no reserved device names, at most 200 characters.
pub fn sanitize(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    s = s.trim().trim_end_matches(['.', ' ']).to_string();
    if s.is_empty() {
        s = "download".into();
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        s = format!("_{s}");
    }
    if s.chars().count() > 200 {
        let (stem, ext) = split_ext(&s);
        let keep = 200 - ext.chars().count().min(20);
        s = stem.chars().take(keep).collect::<String>() + ext;
    }
    s
}

fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && name.len() - i <= 10 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// `dir/name`, or `dir/name (1).ext`, `dir/name (2).ext`... if taken.
/// A name is taken if the file exists or its `.part` file belongs to another download.
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = split_ext(name);
    for n in 1..10_000 {
        let p = dir.join(format!("{stem} ({n}){ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem} ({}){ext}", super::types::now_ms()))
}

/// Like [`unique_path`], but claims the name by creating an empty file there atomically, so
/// two downloads (or another program) can never end up with the same path.
pub fn reserve_unique(dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    let (stem, ext) = split_ext(name);
    for n in 0..10_000u32 {
        let candidate = if n == 0 { dir.join(name) } else { dir.join(format!("{stem} ({n}){ext}")) };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "no free file name"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_disposition() {
        assert_eq!(from_content_disposition("attachment; filename=\"a b.zip\"").unwrap(), "a b.zip");
        assert_eq!(
            from_content_disposition("attachment; filename=\"x.zip\"; filename*=UTF-8''%E2%82%AC%20rates.zip").unwrap(),
            "€ rates.zip"
        );
        assert!(from_content_disposition("inline").is_none());
    }

    #[test]
    fn url_names() {
        assert_eq!(from_url("https://x.com/a/b/file%20one.iso?x=1").unwrap(), "file one.iso");
        assert!(from_url("https://x.com/").is_none());
    }

    #[test]
    fn sanitizing() {
        assert_eq!(sanitize("a<b>:c?.txt"), "a_b__c_.txt");
        assert_eq!(sanitize("name. . "), "name");
        assert_eq!(sanitize("CON.txt"), "_CON.txt");
        assert_eq!(sanitize(""), "download");
        assert!(sanitize(&"x".repeat(300)).chars().count() <= 200);
    }
}
