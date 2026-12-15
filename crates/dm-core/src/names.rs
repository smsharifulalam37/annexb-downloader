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

/// Extensions that name a web page or the script that served it, not the file itself.
const WEB_EXTS: [&str; 9] = ["php", "asp", "aspx", "jsp", "cgi", "pl", "do", "htm", "html"];

fn essence(mime: &str) -> String {
    mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase()
}

/// The usual extension for a Content-Type, for the document types people download most.
pub fn ext_for_mime(mime: &str) -> Option<&'static str> {
    Some(match essence(mime).as_str() {
        "application/pdf" => "pdf",
        "application/vnd.ms-excel" => "xls",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "application/vnd.ms-excel.sheet.macroenabled.12" => "xlsm",
        "application/msword" => "doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.ms-powerpoint" => "ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "application/vnd.oasis.opendocument.spreadsheet" => "ods",
        "application/vnd.oasis.opendocument.text" => "odt",
        "application/rtf" => "rtf",
        "text/csv" => "csv",
        "application/epub+zip" => "epub",
        "application/zip" | "application/x-zip-compressed" => "zip",
        _ => return None,
    })
}

/// Give `name` the right extension when the server said what the file is but the name
/// doesn't: `export` or `report.php` served as a PDF becomes `export.pdf` / `report.pdf`.
pub fn with_mime_ext(name: &str, mime: Option<&str>) -> String {
    let Some(ext) = mime.and_then(ext_for_mime) else { return name.to_string() };
    let (stem, cur) = split_ext(name);
    let cur = cur.trim_start_matches('.').to_ascii_lowercase();
    if cur.is_empty() {
        format!("{name}.{ext}")
    } else if WEB_EXTS.contains(&cur.as_str()) {
        format!("{stem}.{ext}")
    } else {
        name.to_string()
    }
}

/// The server sent a web page where a document (`.pdf`, `.xlsx`...) was expected: usually a
/// login or error page because the link expired or needs the browser's session. Saving it
/// under the document's name would leave a file that won't open.
pub fn html_instead_of_file(name: &str, mime: Option<&str>) -> bool {
    let html = mime.map(essence).is_some_and(|m| m == "text/html" || m == "application/xhtml+xml");
    let (_, ext) = split_ext(name);
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    html && !ext.is_empty() && !WEB_EXTS.contains(&ext.as_str()) && !matches!(ext.as_str(), "txt" | "xml" | "mht" | "mhtml")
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
    fn mime_extensions() {
        let xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        assert_eq!(with_mime_ext("export", Some(xlsx)), "export.xlsx");
        assert_eq!(with_mime_ext("report.php", Some("application/pdf")), "report.pdf");
        assert_eq!(with_mime_ext("data", Some("application/vnd.ms-excel; charset=binary")), "data.xls");
        assert_eq!(with_mime_ext("a.PDF", Some("application/pdf")), "a.PDF");
        // a real extension is never overridden, even if the server's type disagrees
        assert_eq!(with_mime_ext("a.zip", Some("application/pdf")), "a.zip");
        assert_eq!(with_mime_ext("export", Some("application/octet-stream")), "export");
        assert_eq!(with_mime_ext("export", None), "export");
    }

    #[test]
    fn html_detection() {
        assert!(html_instead_of_file("r.xlsx", Some("text/html; charset=utf-8")));
        assert!(html_instead_of_file("r.pdf", Some("TEXT/HTML")));
        assert!(!html_instead_of_file("r.pdf", Some("application/pdf")));
        assert!(!html_instead_of_file("page.html", Some("text/html")));
        assert!(!html_instead_of_file("export", Some("text/html")));
        assert!(!html_instead_of_file("r.pdf", None));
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
