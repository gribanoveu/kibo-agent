// MS-ASWBXML uses UTF-8, no string table and a persistent code page across siblings.
use super::{Result, BAD};

pub const HEADER: [u8; 4] = [3, 1, 106, 0];

#[derive(Default)]
pub struct Node {
    pub tag: u16,
    pub text: String,
    pub opaque: bool,
    pub children: Vec<Node>,
}

impl Node {
    pub fn get(&self, tag: u16) -> Option<&Node> {
        self.children.iter().find(|node| node.tag == tag)
    }
    pub fn require(&self, tag: u16) -> Result<&Node> {
        self.get(tag).ok_or(BAD)
    }
    pub fn value(&self, tag: u16) -> Result<&str> {
        let s = &self.require(tag)?.text;
        if s.is_empty() || s.contains('\0') {
            return Err(BAD);
        }
        Ok(s)
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    page: u16,
    remaining: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (part, rest) = self.bytes.split_at_checked(n).ok_or(BAD)?;
        self.bytes = rest;
        Ok(part)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn opaque(&mut self) -> Result<&'a [u8]> {
        let mut size = 0usize;
        for _ in 0..5 {
            let b = self.byte()?;
            size = size
                .checked_mul(128)
                .and_then(|v| v.checked_add((b & 127) as usize))
                .ok_or(BAD)?;
            if b < 128 {
                return self.take(size);
            }
        }
        Err(BAD)
    }
    fn content(&mut self, parent: &mut Node, depth: u8) -> Result<()> {
        if depth > 32 {
            return Err(BAD);
        }
        while !self.bytes.is_empty() {
            match self.byte()? {
                0 => self.page = u16::from(self.byte()?) << 8,
                1 if depth > 0 => return Ok(()),
                3 if depth > 0 => {
                    let len = self.bytes.iter().position(|v| *v == 0).ok_or(BAD)?;
                    let s = self.take(len)?;
                    parent
                        .text
                        .push_str(std::str::from_utf8(s).map_err(|_| BAD)?);
                    self.byte()?;
                }
                0xc3 if depth > 0 => {
                    // Email2 conversation identifiers and paths are binary even when valid UTF-8.
                    parent.opaque = true;
                    let data = self.opaque()?;
                    if parent.tag == 0x1609 {
                        use base64::Engine;
                        if data.len() == 16 {
                            parent.text = base64::engine::general_purpose::STANDARD.encode(data);
                        }
                    } else if parent.tag == 0x160a {
                        // MS-ASCON 2.2.2.4: five header bytes, then five per reply.
                        // Hex keeps parent prefixes intact. Ignore malformed or excessive depth.
                        if (5..=1280).contains(&data.len()) && data.len() % 5 == 0 {
                            use std::fmt::Write;
                            for byte in data {
                                write!(parent.text, "{byte:02x}").map_err(|_| BAD)?;
                            }
                        }
                    } else if let Ok(s) = std::str::from_utf8(data) {
                        parent.text.push_str(s);
                    }
                }
                token if token < 128 && token & 63 >= 5 => {
                    self.remaining = self.remaining.checked_sub(1).ok_or(BAD)?;
                    let mut node = Node {
                        tag: self.page | u16::from(token & 63),
                        ..Node::default()
                    };
                    if token & 64 != 0 {
                        self.content(&mut node, depth + 1)?;
                    }
                    parent.children.push(node);
                }
                _ => return Err(BAD),
            }
        }
        if depth == 0 {
            Ok(())
        } else {
            Err(BAD)
        }
    }
}

pub fn decode(bytes: &[u8]) -> Result<Node> {
    let mut reader = Reader {
        bytes: bytes.strip_prefix(&HEADER).ok_or(BAD)?,
        page: 0,
        remaining: 50_000,
    };
    let mut root = Node::default();
    reader.content(&mut root, 0)?;
    if root.children.len() != 1 {
        return Err(BAD);
    }
    root.children.pop().ok_or(BAD)
}

pub fn field(bytes: &mut Vec<u8>, token: u8, text: &str) {
    bytes.extend([token | 64, 3]);
    bytes.extend(text.as_bytes());
    bytes.extend([0, 1]);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_truncated_or_deep_responses() {
        for data in [
            vec![0x45, 3, 65],
            vec![0x45, 0xc3, 9, 1],
            vec![0x45; 40],
            vec![0x45, 5],
            vec![5, 5],
        ] {
            assert!(decode(&[HEADER.as_slice(), &data].concat()).is_err());
        }
    }
}
