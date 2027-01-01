//! Shared request policy for the installed renderer and native host tests.
//! The adapter must authenticate its IPC caller BEFORE invoking this module.
//! This validates decoded bytes, not the base64/JSON decoder or network I/O.
#![forbid(unsafe_code)]

pub const MAX_REQUEST_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16_384;
const HEADERS: [&str; 4] = [
    "accept",
    "content-type",
    "x-serotine-events",
    "x-serotine-file-request",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rejection {
    Endpoint,
    Headers,
    BodyTooLarge,
    GetBody,
}

/// A validated request has no caller-controlled host, URL, or Origin header.
/// The adapter must still use the packaged HTTPS origin, disallow redirects,
/// cap the encoded IPC input before allocating, and preserve signed bytes.
/// No network, logging, keys, filesystem or account operations occur here.
pub struct ApprovedRequest<'a> {
    path: &'static str,
    method: &'static str,
    headers: Vec<(&'static str, &'a str)>,
    body: Option<&'a [u8]>,
}

// Deliberately omit header values and payload from diagnostic output.
impl std::fmt::Debug for ApprovedRequest<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ApprovedRequest")
            .field("path", &self.path)
            .field("method", &self.method)
            .finish_non_exhaustive()
    }
}

impl<'a> ApprovedRequest<'a> {
    pub fn path(&self) -> &'static str {
        self.path
    }

    pub fn method(&self) -> &'static str {
        self.method
    }

    pub fn headers(&self) -> &[(&'static str, &'a str)] {
        &self.headers
    }

    pub fn body(&self) -> Option<&'a [u8]> {
        self.body
    }
}

/// Only the current installed-client route/method pairs are admitted.
/// Header names are canonicalized; values and body bytes are not altered.
pub fn approve_request<'a>(
    path: &str,
    method: &str,
    headers: &[(&str, &'a str)],
    body: Option<&'a [u8]>,
) -> Result<ApprovedRequest<'a>, Rejection> {
    let (path, method) = match (path, method) {
        ("/api/relay", "POST") => ("/api/relay", "POST"),
        ("/api/direct", "POST") => ("/api/direct", "POST"),
        ("/api/groups", "POST") => ("/api/groups", "POST"),
        ("/api/calls", "POST") => ("/api/calls", "POST"),
        ("/api/retention", "POST") => ("/api/retention", "POST"),
        ("/api/plugins/summary", "POST") => ("/api/plugins/summary", "POST"),
        ("/api/giphy/config", "GET") => ("/api/giphy/config", "GET"),
        ("/api/files", "GET") => ("/api/files", "GET"),
        ("/api/files", "POST") => ("/api/files", "POST"),
        ("/api/files", "PUT") => ("/api/files", "PUT"),
        _ => return Err(Rejection::Endpoint),
    };
    if method == "GET" && body.is_some() {
        return Err(Rejection::GetBody);
    }
    if body.is_some_and(|bytes| bytes.len() > MAX_REQUEST_BYTES) {
        return Err(Rejection::BodyTooLarge);
    }
    if headers.len() > HEADERS.len() {
        return Err(Rejection::Headers);
    }
    let mut seen = [false; HEADERS.len()];
    let mut canonical = Vec::with_capacity(headers.len());
    for &(name, value) in headers {
        let index = HEADERS
            .iter()
            .position(|allowed| allowed.eq_ignore_ascii_case(name))
            .ok_or(Rejection::Headers)?;
        if seen[index]
            || value.len() > MAX_HEADER_BYTES
            || !value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
        {
            return Err(Rejection::Headers);
        }
        seen[index] = true;
        canonical.push((HEADERS[index], value));
    }
    Ok(ApprovedRequest {
        path,
        method,
        headers: canonical,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_legacy_route_method_matrix() {
        let routes: [(&str, &[&str]); 8] = [
            ("/api/relay", &["POST"]),
            ("/api/direct", &["POST"]),
            ("/api/groups", &["POST"]),
            ("/api/calls", &["POST"]),
            ("/api/retention", &["POST"]),
            ("/api/plugins/summary", &["POST"]),
            ("/api/giphy/config", &["GET"]),
            ("/api/files", &["GET", "POST", "PUT"]),
        ];
        for (path, allowed) in routes {
            for method in ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "post"] {
                let result = approve_request(path, method, &[], None);
                assert_eq!(result.is_ok(), allowed.contains(&method));
                if let Ok(request) = result {
                    assert_eq!(request.path(), path);
                    assert_eq!(request.method(), method);
                }
            }
        }
    }

    #[test]
    fn no_proxy_or_url_normalization() {
        for path in [
            "//evil.invalid/api/relay",
            "https://evil.invalid/api/relay",
            "/api/relay?x=1",
            "/api/relay#x",
            "/api/relay/",
            "/api/%72elay",
            "/api/files/../relay",
            "/api/\\relay",
            "/api/unknown",
        ] {
            assert_eq!(
                approve_request(path, "POST", &[], None).unwrap_err(),
                Rejection::Endpoint
            );
        }
    }

    #[test]
    fn canonical_header_names_and_unchanged_signed_body() {
        let body = b"{\"proof\":\"synthetic-signature\"}";
        let headers = [
            ("Content-Type", "application/json"),
            ("X-Serotine-Events", "synthetic"),
            ("Accept", "application/json"),
            ("X-Serotine-File-Request", "synthetic"),
        ];
        let request = approve_request("/api/relay", "POST", &headers, Some(body)).unwrap();
        assert_eq!(
            request.headers(),
            &[
                ("content-type", "application/json"),
                ("x-serotine-events", "synthetic"),
                ("accept", "application/json"),
                ("x-serotine-file-request", "synthetic"),
            ]
        );
        assert_eq!(request.body(), Some(body.as_slice()));
        let diagnostic = format!("{request:?}");
        assert!(!diagnostic.contains("synthetic"));
        assert!(!diagnostic.contains("application/json"));
    }

    #[test]
    fn reject_privileged_headers_and_duplicate_names() {
        for name in [
            "Origin",
            "Host",
            "Cookie",
            "Authorization",
            "Referer",
            "Content-Length",
        ] {
            assert_eq!(
                approve_request("/api/relay", "POST", &[(name, "x")], None).unwrap_err(),
                Rejection::Headers
            );
        }
        assert_eq!(
            approve_request(
                "/api/relay",
                "POST",
                &[("Accept", "a"), ("accept", "b")],
                None,
            )
            .unwrap_err(),
            Rejection::Headers
        );
    }

    #[test]
    fn reject_control_non_ascii_and_oversized_headers() {
        let oversized = "x".repeat(MAX_HEADER_BYTES + 1);
        for value in ["a\r\nb", "a\0b", "\t", "\u{7f}", "é", oversized.as_str()] {
            assert_eq!(
                approve_request("/api/relay", "POST", &[("accept", value)], None).unwrap_err(),
                Rejection::Headers
            );
        }
        let at_limit = "x".repeat(MAX_HEADER_BYTES);
        assert!(approve_request("/api/relay", "POST", &[("accept", &at_limit)], None).is_ok());
    }

    #[test]
    fn get_rejects_even_an_explicit_empty_body() {
        assert!(approve_request("/api/files", "GET", &[], None).is_ok());
        assert_eq!(
            approve_request("/api/files", "GET", &[], Some(&[])).unwrap_err(),
            Rejection::GetBody
        );
    }

    #[test]
    fn decoded_body_limit_is_inclusive() {
        let bytes = vec![0; MAX_REQUEST_BYTES + 1];
        assert!(
            approve_request("/api/files", "PUT", &[], Some(&bytes[..MAX_REQUEST_BYTES])).is_ok()
        );
        assert_eq!(
            approve_request("/api/files", "PUT", &[], Some(&bytes)).unwrap_err(),
            Rejection::BodyTooLarge
        );
    }
}
