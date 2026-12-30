use super::{CalendarError::Protocol as BAD, Entry, Occurrence, Participation, Result, Rule};
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime};
use std::collections::HashSet;

impl Rule {
    pub fn validate(&self) -> Result<()> {
        let r = self;
        let kind = self.kind;
        let days = self.days;
        if !matches!(kind, 0 | 1 | 2 | 3 | 5 | 6)
            || r.interval == 0
            || r.week_start > 6
            || matches!(kind, 1 | 3 | 6) && !(1..=127).contains(&days)
            || matches!(kind, 2 | 5) && !(1..=31).contains(&r.day)
            || matches!(kind, 3 | 6) && !(1..=5).contains(&r.week)
            || matches!(kind, 5 | 6) && !(1..=12).contains(&r.month)
            || self.limit == Some(0)
        {
            return Err(BAD);
        }
        Ok(())
    }
    fn matches(&self, first: NaiveDate, d: NaiveDate) -> bool {
        let days = (d - first).num_days() as u32;
        let selected =
            |day: NaiveDate| self.days & (1 << day.weekday().num_days_from_sunday()) != 0;
        match self.kind {
            0 => days % self.interval == 0,
            1 => {
                let offset = (first.weekday().num_days_from_sunday() + 7 - self.week_start) % 7;
                selected(d) && ((days + offset) / 7) % self.interval == 0
            }
            _ => {
                let years = (d.year() - first.year()) as u32;
                if self.kind >= 5 {
                    if years % self.interval != 0 || d.month() != self.month {
                        return false;
                    }
                } else if (years * 12 + d.month() - first.month()) % self.interval != 0 {
                    return false;
                }
                if matches!(self.kind, 2 | 5) {
                    return d.day() == self.day
                        || (self.day > d.day()
                            && d.succ_opt().is_some_and(|next| next.month() != d.month()));
                }
                if !selected(d) {
                    return false;
                }
                let matches = |n| d.with_day(n).is_some_and(selected);
                if self.week == 5 {
                    !(d.day() + 1..=31).any(matches)
                } else {
                    (1..=d.day()).filter(|&n| matches(n)).count() == self.week as usize
                }
            }
        }
    }
}

impl Entry {
    pub fn occurrences(
        &self,
        source: (&str, &str, &str),
        date: NaiveDate,
    ) -> Result<Vec<Occurrence>> {
        self.range(source, date, date)
    }
    pub(super) fn range(
        &self,
        source: (&str, &str, &str),
        date: NaiveDate,
        last: NaiveDate,
    ) -> Result<Vec<Occurrence>> {
        let mut result = Vec::new();
        if self.participation.status.unwrap_or_default() & 4 != 0 {
            return Ok(result);
        }
        let start = self.start;
        let end = self.end;
        if end < start {
            return Err(BAD);
        }
        let mut emit = |original: Option<NaiveDateTime>,
                        from: NaiveDateTime,
                        to: NaiveDateTime,
                        title: &str,
                        details: &Participation|
         -> Result<()> {
            if to < from {
                return Err(BAD);
            }
            let local = |v: NaiveDateTime| v.and_utc().with_timezone(&Local);
            let stop = local(to);
            if local(from).date_naive() > last
                || stop.date_naive() < date
                || (stop.date_naive() == date
                    && stop.time() == chrono::NaiveTime::MIN
                    && from != to)
            {
                return Ok(());
            }
            let base = &self.participation;
            let response = details.response.or(base.response);
            let status = details.status.or(base.status).unwrap_or_default();
            let all_day = details.all_day.or(base.all_day).unwrap_or_default();
            let attendees = details.attendees.or(base.attendees).unwrap_or_default();
            let join_url = if details.clear_join_url {
                None
            } else {
                details.join_url.as_ref().or(base.join_url.as_ref())
            };
            let meeting = status & 1 != 0 || join_url.is_some();
            let confirmed = response == Some(3) || (response == Some(1) && attendees);
            let eligible = meeting && !all_day && to > from && response != Some(4)
                && (confirmed || join_url.is_some());
            let fingerprint = |value: Vec<u8>| blake3::hash(&value).to_hex().to_string();
            let id = fingerprint(serde_json::to_vec(&(source, original)).map_err(|_| BAD)?);
            let version = fingerprint(
                serde_json::to_vec(&(
                    from, to, title, status, all_day, response, attendees, &self.zone, join_url.is_some(),
                ))
                .map_err(|_| BAD)?,
            );
            result.push(Occurrence {
                join_url: join_url.cloned(),
                id,
                version,
                subject: title.to_string(),
                start: from.and_utc().timestamp_millis(),
                end: to.and_utc().timestamp_millis(),
                meeting,
                eligible,
                excluded: false,
                all_day,
                recurring: original.is_some(),
            });
            Ok(())
        };
        let Some(rule) = &self.rule else {
            emit(None, start, end, &self.subject, &self.participation)?;
            return Ok(result);
        };
        rule.validate()?;
        let zone = self.zone.as_ref().ok_or(BAD)?;
        let wall = zone.wall(start)?;
        let duration = zone.wall(end)? - wall;
        if duration < Duration::zero() || duration > Duration::days(366) {
            return Err(BAD);
        }
        let limit = rule.limit.unwrap_or(u32::MAX);
        let until = rule.until;
        let mut replaced = HashSet::new();
        for ex in &self.exceptions {
            if !replaced.insert(ex.original) {
                return Err(BAD);
            }
            if !ex.removed {
                let moved = ex.start.unwrap_or(ex.original);
                emit(
                    Some(ex.original),
                    moved,
                    ex.end.unwrap_or(moved + (end - start)),
                    ex.subject.as_deref().unwrap_or(&self.subject),
                    &ex.participation,
                )?;
            }
        }
        // A series and the viewer can be more than one day apart across the date line.
        let low = date - Duration::days(duration.num_days() + 3);
        let high = last + Duration::days(2);
        let first = wall.date();
        let mut current = if limit == u32::MAX {
            first.max(low)
        } else {
            first
        };
        if (high - current).num_days() > 73050 {
            return Err(BAD);
        }
        let mut count = 0;
        while current <= high && count < limit {
            if rule.matches(first, current) {
                count += 1;
                if current >= low {
                    let local = current.and_time(wall.time());
                    let instant = if current == first {
                        start
                    } else {
                        zone.utc(local)?
                    };
                    if until.is_some_and(|u| instant > u) {
                        break;
                    }
                    if !replaced.contains(&instant) {
                        let finish = if current == first {
                            end
                        } else {
                            zone.utc(local + duration)?
                        };
                        emit(
                            Some(instant),
                            instant,
                            finish,
                            &self.subject,
                            &self.participation,
                        )?;
                    }
                }
            }
            current = current.succ_opt().ok_or(BAD)?;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::pages::calendar::Exception;
    fn utc(day: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, day)
            .unwrap()
            .and_hms_opt(10, 0, 0)
            .unwrap()
    }
    fn local(day: u32) -> NaiveDate {
        utc(day).and_utc().with_timezone(&Local).date_naive()
    }
    #[test]
    fn old_snapshots_preserve_all_day_and_unknown_responses_are_manual() {
        let mut event: Entry = serde_json::from_value(serde_json::json!({
            "start":utc(1), "end":utc(2), "status":1, "all_day":true,
            "subject":"Team", "exceptions":[]
        }))
        .unwrap();
        let source = ("account", "calendar", "one");
        let read = |event: &Entry| event.occurrences(source, local(1)).unwrap().remove(0);
        assert!(read(&event).all_day);
        assert!(!read(&event).eligible);
        event.participation.all_day = Some(false);
        assert!(!read(&event).eligible);
        event.participation.response = Some(1);
        assert!(!read(&event).eligible);
        event.participation.attendees = Some(true);
        assert!(read(&event).eligible);
        event.participation.response = Some(4);
        assert!(!read(&event).eligible);
    }

    #[test]
    fn a_room_is_sufficient_unless_declined_cancelled_or_all_day() {
        let mut event: Entry = serde_json::from_value(serde_json::json!({
            "start":utc(1), "end":utc(1) + Duration::hours(1), "subject":"Team",
            "join_url":"https://corp.ktalk.ru/team", "exceptions":[]
        })).unwrap();
        let read = |event: &Entry| event.occurrences(("a", "c", "one"), local(1)).unwrap();
        assert!(read(&event)[0].eligible);
        event.participation.response = Some(2);
        assert!(read(&event)[0].eligible);
        event.participation.response = Some(4);
        assert!(!read(&event)[0].eligible);
        event.participation.response = None;
        event.participation.all_day = Some(true);
        assert!(!read(&event)[0].eligible);
        event.participation.status = Some(5);
        assert!(read(&event).is_empty());
    }

    #[test]
    fn moved_instance_keeps_identity_and_cancelled_instance_disappears() {
        let mut entry = Entry {
            subject: "Series".into(),
            start: utc(1),
            end: utc(1) + Duration::hours(1),
            participation: Participation {
                status: Some(3),
                response: Some(3),
                ..Default::default()
            },
            zone: Some(Default::default()),
            rule: Some(Rule {
                kind: 1,
                days: 4,
                interval: 1,
                week_start: 1,
                day: 0,
                week: 0,
                month: 0,
                limit: None,
                until: None,
            }),
            exceptions: vec![],
        };
        let source = ("account", "calendar", "series");
        let old = entry.occurrences(source, local(22)).unwrap().remove(0);
        entry.exceptions.push(Exception {
            original: utc(22),
            participation: Participation {
                response: Some(2),
                ..Default::default()
            },
            removed: false,
            start: Some(utc(23)),
            end: None,
            subject: Some("Changed".into()),
        });
        assert!(entry.occurrences(source, local(22)).unwrap().is_empty());
        let moved = entry.occurrences(source, local(23)).unwrap().remove(0);
        assert!(old.eligible);
        assert!(!moved.eligible);
        assert_eq!(old.id, moved.id);
        assert_ne!(old.version, moved.version);
        assert_ne!(old.id, entry.occurrences(source, local(29)).unwrap()[0].id);
        entry.participation.join_url = Some("https://zoom.us/j/123".into());
        let inherited = entry.occurrences(source, local(23)).unwrap().remove(0);
        assert!(inherited.eligible);
        assert_eq!(inherited.join_url, entry.participation.join_url);
        entry.exceptions[0].participation.clear_join_url = true;
        assert!(!entry.occurrences(source, local(23)).unwrap()[0].eligible);
        entry.exceptions[0].removed = true;
        assert!(entry.occurrences(source, local(23)).unwrap().is_empty());
    }
}
