//! Dependency-free browser route dispatch. The caller supplies a normalized
//! pathname only; the existing client owns URL decoding and address validation.

const NOT_FOUND: u32 = 0;
const LANDING: u32 = 1;
const LOGIN: u32 = 2;
const INBOX: u32 = 3;
const COMMUNITIES: u32 = 4;
const CONVERSATION: u32 = 5;

fn classify(path: &[u8]) -> u32 {
    match path {
        b"/" => LANDING,
        b"/login" => LOGIN,
        b"/chat" => INBOX,
        b"/chat/communities" => COMMUNITIES,
        _ => match path.strip_prefix(b"/chat/") {
            Some(segment) if !segment.is_empty() && !segment.contains(&b'/') => CONVERSATION,
            _ => NOT_FOUND,
        },
    }
}

#[cfg(target_arch = "wasm32")]
mod abi {
    use super::classify;
    use std::cell::Cell;

    const CAPACITY: usize = 4096;

    // The instance is private to one synchronous JS caller, with non-shared
    // memory and no imports/callbacks. JS writes only during the gap between
    // route_buffer and route_classify. Cell permits this interior mutability
    // without constructing a Rust reference to externally written bytes.
    thread_local! {
        static INPUT: Cell<[u8; CAPACITY]> = const { Cell::new([0; CAPACITY]) };
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn route_version() -> u32 {
        1
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn route_capacity() -> usize {
        CAPACITY
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn route_buffer() -> usize {
        INPUT.with(|input| input.as_ptr().cast::<u8>() as usize)
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn route_classify(len: usize) -> u32 {
        INPUT.with(|input| {
            let bytes = input.replace([0; CAPACITY]);
            if len > CAPACITY {
                return u32::MAX;
            }
            classify(&bytes[..len])
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_routes_and_candidate_shape() {
        for (path, expected) in [
            ("/", LANDING),
            ("/login", LOGIN),
            ("/chat", INBOX),
            ("/chat/communities", COMMUNITIES),
            ("/chat/group%3Aabc", CONVERSATION),
            ("/chat/04ab", CONVERSATION),
            ("/chat/%", CONVERSATION),
            ("/chat/COMMUNITIES", CONVERSATION),
            ("/chat/\u{1f98b}", CONVERSATION),
            ("", NOT_FOUND),
            ("//", NOT_FOUND),
            ("/chat/", NOT_FOUND),
            ("/chat//a", NOT_FOUND),
            ("/chat/a/b", NOT_FOUND),
            ("/login/extra", NOT_FOUND),
        ] {
            assert_eq!(classify(path.as_bytes()), expected, "{path}");
        }
    }
}
