//! Project only calendar fields. Attendees, location and body never reach the store.
use super::{wbxml::Node, Result, BAD};
use crate::domain::pages::calendar::{Entry, Exception, Participation, Rule};
use chrono::NaiveDateTime;

fn time(n: &Node, tag: u16) -> Result<Option<NaiveDateTime>> {
    n.get(tag)
        .map(|child| NaiveDateTime::parse_from_str(&child.text, "%Y%m%dT%H%M%SZ").map_err(|_| BAD))
        .transpose()
}
fn num(n: &Node, tag: u16, default: u32) -> Result<u32> {
    n.get(tag)
        .map_or(Ok(default), |child| child.text.parse().map_err(|_| BAD))
}
fn rule(n: &Node) -> Result<Rule> {
    let days = num(n, 0x420, 0)?;
    let kind = match num(n, 0x41c, 99)? {
        _ if num(n, 0x437, 0)? > 2 || num(n, 0x438, 0)? != 0 => 99, // unsupported calendar: mark the day incomplete
        0 if days != 0 => 1,
        value => value,
    };
    Ok(Rule {
        kind,
        days,
        interval: num(n, 0x41f, 1)?,
        week_start: num(n, 0x439, 0)?,
        day: num(n, 0x421, 0)?,
        week: num(n, 0x422, 0)?,
        month: num(n, 0x423, 0)?,
        until: time(n, 0x41d)?,
        limit: n.get(0x41e).map(|_| num(n, 0x41e, 0)).transpose()?,
    })
}
fn participation(n: &Node) -> Result<Participation> {
    let optional = |tag| n.get(tag).map(|_| num(n, tag, 0)).transpose();
    Ok(Participation {
        status: optional(0x418)?,
        all_day: optional(0x406)?.map(|v| v == 1),
        response: optional(0x436)?,
        attendees: n.get(0x407).map(|list| list.get(0x408).is_some()),
    })
}

pub fn entry(n: &Node) -> Result<Entry> {
    let start = time(n, 0x427)?.ok_or(BAD)?;
    let end = time(n, 0x412)?.ok_or(BAD)?;
    if end < start {
        return Err(BAD);
    }
    // Calendar:Sensitivity. Never persist non-public subjects in the archive.
    let hidden = num(n, 0x425, 0)? != 0;
    let mut exceptions = Vec::new();
    if let Some(list) = n.get(0x414) {
        for ex in list.children.iter().filter(|x| x.tag == 0x413) {
            exceptions.push(Exception {
                participation: participation(ex)?,
                original: time(ex, 0x416)?.ok_or(BAD)?,
                removed: num(ex, 0x415, 0)? == 1 || num(ex, 0x418, 0)? & 4 != 0,
                start: time(ex, 0x427)?,
                end: time(ex, 0x412)?,
                subject: if hidden || num(ex, 0x425, 0)? != 0 {
                    Some(String::new())
                } else {
                    ex.get(0x426).map(|s| s.text.clone())
                },
            });
        }
    }
    Ok(Entry {
        start,
        end,
        subject: if hidden {
            String::new()
        } else {
            n.get(0x426).map(|s| s.text.clone()).unwrap_or_default()
        },
        participation: participation(n)?,
        // An unsupported zone marks this series incomplete, without dropping other events.
        zone: super::timezone::parse(n.get(0x405).map(|s| s.text.as_str())).ok(),
        rule: n.get(0x41b).map(rule).transpose()?,
        exceptions,
    })
}
