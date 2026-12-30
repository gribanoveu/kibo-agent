//! MS-ASPROV. Only the unrestricted profile can be honored without device management.
use super::{
    wbxml::{decode, field, Node, HEADER},
    CalendarError, Result, BAD,
};
const TYPE: &str = "MS-EAS-Provisioning-WBXML";
pub(super) fn initial_request() -> Vec<u8> {
    let mut b = HEADER.to_vec();
    b.extend([0, 14, 0x45, 0, 18, 0x56, 0x48]); // Provision / settings:DeviceInformation / Set
    field(&mut b, 0x17, std::env::consts::ARCH);
    field(&mut b, 0x1a, std::env::consts::OS);
    field(&mut b, 0x20, "Kibo/0.1");
    b.extend([1, 1, 0, 14, 0x46, 0x47]); // Policies / Policy
    field(&mut b, 8, TYPE);
    b.extend([1, 1, 1]);
    b
}

// MS-ASWBXML page 14. Empty values are distinct from numeric zero.
// Explicitly require every field, including the empty application lists.
const UNRESTRICTED: &[(u16, &str)] = &[
    // Password, storage encryption, recovery, attachments and lock limits
    (0xe0e, "0"),
    (0xe0f, "0"),
    (0xe10, "0"),
    (0xe11, "0"),
    (0xe13, "1"),
    (0xe14, ""),
    (0xe15, ""),
    (0xe16, ""),
    (0xe17, ""),
    (0xe18, "1"),
    (0xe19, ""),
    (0xe1a, "0"),
    // Storage, camera, encryption, applications and complexity (password disabled)
    (0xe1b, "1"),
    (0xe1c, "1"),
    (0xe1d, "0"),
    (0xe1e, "1"),
    (0xe1f, "1"),
    (0xe20, "1"),
    // Connectivity, roaming, desktop sync and unlimited calendar history
    (0xe21, "1"),
    (0xe22, "1"),
    (0xe23, "1"),
    (0xe24, "2"),
    (0xe25, "1"),
    (0xe26, "0"),
    (0xe27, "1"),
    (0xe28, "0"),
    // Mail and S/MIME (no mail operations)
    (0xe29, "1"),
    (0xe2a, "0"),
    (0xe2b, "-1"),
    (0xe2c, "-1"),
    (0xe2d, "0"),
    (0xe2e, "0"),
    (0xe2f, "0"),
    (0xe30, "0"),
    (0xe31, "2"),
    (0xe32, "1"),
    // Browser, personal mail, remote desktop, sharing and application lists
    (0xe33, "1"),
    (0xe34, "1"),
    (0xe35, "1"),
    (0xe36, "1"),
    (0xe37, ""),
    (0xe39, ""),
];

fn leaf(node: &Node, value: &str) -> bool {
    node.children.is_empty() && !node.opaque && node.text == value
}

fn shape(node: &Node, tags: &[u16]) -> bool {
    !node.opaque
        && node.text.is_empty()
        && node.children.len() == tags.len()
        && tags.iter().all(|&tag| node.get(tag).is_some())
}

pub(super) fn checked_key(root: &Node, initial: bool) -> Result<&str> {
    if root.get(0xe0c).is_some() || root.get(0xe3b).is_some() || root.value(0xe0b) == Ok("140") {
        return Err(CalendarError::Wipe);
    }
    let failure = CalendarError::Policy;
    if root.tag != 0xe05 || !leaf(root.require(0xe0b)?, "1") {
        return Err(failure);
    }
    if let Some(device) = root.get(0x1216) {
        if !shape(root, &[0xe0b, 0xe06, 0x1216])
            || !shape(device, &[0x1206])
            || !leaf(device.require(0x1206)?, "1")
        {
            return Err(failure);
        }
    } else if !shape(root, &[0xe0b, 0xe06]) {
        return Err(failure);
    }
    let policies = root.require(0xe06)?;
    if !shape(policies, &[0xe07]) {
        return Err(failure);
    }
    let policy = policies.require(0xe07)?;
    if !leaf(policy.require(0xe08)?, TYPE) || !leaf(policy.require(0xe0b)?, "1") {
        return Err(failure);
    }
    if initial {
        if !shape(policy, &[0xe08, 0xe09, 0xe0a, 0xe0b]) {
            return Err(CalendarError::Policy);
        }
        let data = policy.require(0xe0a)?;
        if !shape(data, &[0xe0d]) {
            return Err(CalendarError::Policy);
        }
        let doc = data.require(0xe0d)?;
        if doc.opaque
            || !doc.text.is_empty()
            || doc.children.len() != UNRESTRICTED.len()
            || !UNRESTRICTED
                .iter()
                .all(|&(tag, value)| doc.get(tag).is_some_and(|field| leaf(field, value)))
        {
            return Err(CalendarError::Policy);
        }
    } else if !shape(policy, &[0xe08, 0xe09, 0xe0b]) {
        return Err(BAD);
    }
    let key = policy.require(0xe09)?;
    if !leaf(key, &key.text)
        || !key.text.bytes().all(|c| c.is_ascii_digit())
        || !matches!(key.text.parse::<u32>(), Ok(1..))
    {
        return Err(BAD);
    }
    Ok(&key.text)
}

pub fn negotiate(mut post: impl FnMut(&str, &[u8], &str) -> Result<Vec<u8>>) -> Result<String> {
    let first = decode(&post("Provision", &initial_request(), "0")?)?;
    let temporary = checked_key(&first, true)?;
    let mut ack = zeroize::Zeroizing::new(HEADER.to_vec());
    ack.extend([0, 14, 0x45, 0x46, 0x47]);
    field(&mut ack, 8, TYPE);
    field(&mut ack, 9, temporary);
    field(&mut ack, 11, "1");
    ack.extend([1, 1, 1]);
    let response = decode(&post("Provision", &ack, temporary)?)?;
    Ok(checked_key(&response, false)?.to_owned())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn reply(key: &str, profile: Option<&[(u16, &str)]>) -> Vec<u8> {
        let mut b = vec![3, 1, 106, 0, 0, 14, 0x45];
        field(&mut b, 11, "1");
        if profile.is_some() {
            b.extend([0, 18, 0x56]);
            field(&mut b, 6, "1");
            b.extend([1, 0, 14]);
        }
        b.extend([0x46, 0x47]);
        field(&mut b, 8, TYPE);
        field(&mut b, 9, key);
        field(&mut b, 11, "1");
        if let Some(fields) = profile {
            b.extend([0x4a, 0x4d]);
            for &(tag, v) in fields {
                if v.is_empty() {
                    b.push(tag as u8);
                } else {
                    field(&mut b, tag as u8, v);
                }
            }
            b.extend([1, 1]);
        }
        b.extend([1, 1, 1]);
        b
    }

    #[test]
    fn only_a_supported_policy_can_be_confirmed() {
        for index in 0..UNRESTRICTED.len() {
            let mut profile = UNRESTRICTED.to_vec();
            profile[index].1 = if profile[index].1 == "0" { "1" } else { "0" };
            let mut calls = 0;
            let result = negotiate(|_, _, _| {
                calls += 1;
                Ok(reply("100", Some(&profile)))
            });
            assert_eq!(calls, 1);
            assert_eq!(result, Err(CalendarError::Policy));
        }
    }
    #[test]
    fn refuses_wipe_and_uses_only_the_final_key() {
        assert_eq!(
            negotiate(|_, _, _| Ok(vec![3, 1, 106, 0, 0, 14, 0x45, 12, 1])),
            Err(CalendarError::Wipe)
        );
        let mut steps = [
            ("0", reply("111", Some(UNRESTRICTED))),
            ("111", reply("222", None)),
        ]
        .into_iter();
        let key = negotiate(|cmd, body, header| {
            assert_eq!(cmd, "Provision");
            let (expected, bytes) = steps.next().unwrap();
            assert_eq!(header, expected);
            if header != "0" {
                let root = decode(body)?;
                let policy = root.require(0xe06)?.require(0xe07)?;
                assert_eq!(policy.value(0xe09)?, expected);
                assert_eq!(
                    policy.children.iter().map(|n| n.tag).collect::<Vec<_>>(),
                    [0xe08, 0xe09, 0xe0b]
                );
            }
            Ok(bytes)
        })
        .unwrap();
        assert_eq!(key, "222");
    }
}
