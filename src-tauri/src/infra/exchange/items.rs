//! Project only calendar fields. Attendees, location and body never reach the store.
use super::{wbxml::Node, Result, BAD};
use crate::domain::pages::calendar::{links, Entry, Exception, Participation, Rule};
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
fn participation(n: &Node, hidden: bool) -> Result<Participation> {
    let optional = |tag| n.get(tag).map(|_| num(n, tag, 0)).transpose();
    // Calendar 14.1 online meeting fields, location, AirSyncBase body and subject.
    // A replacement body can remove a series link. A time-only edit inherits it.
    let body = n.get(0x110a);
    let join_url = if hidden {
        None
    } else {
        [n.get(0x43b), n.get(0x43a)]
            .into_iter()
            .flatten()
            .find_map(|field| links::conference_field(&field.text))
            .or_else(|| {
                [n.get(0x417), body.and_then(|b| b.get(0x110b)), n.get(0x426)]
                    .into_iter()
                    .flatten()
                    .find_map(|field| links::detect(&field.text))
            })
    };
    Ok(Participation {
        uid: n.value(0x428).ok().map(str::to_owned),
        clear_join_url: hidden || (join_url.is_none() && body.is_some()),
        join_url,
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
            let private = hidden || num(ex, 0x425, 0)? != 0;
            let details = participation(ex, private)?;
            exceptions.push(Exception {
                original: time(ex, 0x416)?.ok_or(BAD)?,
                removed: num(ex, 0x415, 0)? == 1 || num(ex, 0x418, 0)? & 4 != 0,
                start: time(ex, 0x427)?,
                end: time(ex, 0x412)?,
                subject: if private {
                    Some(String::new())
                } else {
                    ex.get(0x426)
                        .map(|s| links::title(&s.text, details.join_url.as_deref()))
                },
                participation: details,
            });
        }
    }
    let details = participation(n, hidden)?;
    Ok(Entry {
        start,
        end,
        subject: if hidden {
            String::new()
        } else {
            n.get(0x426)
                .map(|s| links::title(&s.text, details.join_url.as_deref()))
                .unwrap_or_default()
        },
        participation: details,
        // An unsupported zone marks this series incomplete, without dropping other events.
        zone: super::timezone::parse(n.get(0x405).map(|s| s.text.as_str())).ok(),
        rule: n.get(0x41b).map(rule).transpose()?,
        exceptions,
    })
}
