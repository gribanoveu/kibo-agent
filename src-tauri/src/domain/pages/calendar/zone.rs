// Bias is the number of minutes added to wall time to obtain UTC.
use super::{CalendarError::Protocol as BAD, Result};
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(crate) struct Transition {
    pub(crate) month: u32,
    pub(crate) week: u32,
    pub(crate) weekday: u32,
    pub(crate) hour: u32,
    pub(crate) minute: u32,
    pub(crate) second: u32,
}

impl Transition {
    fn at(self, year: i32) -> Result<NaiveDateTime> {
        let first = NaiveDate::from_ymd_opt(year, self.month, 1).ok_or(BAD)?;
        let offset = (7 + self.weekday - first.weekday().num_days_from_sunday()) % 7;
        let mut day = 1 + offset + 7 * (self.week - 1);
        if self.week == 5 && first.with_day(day).is_none() {
            day -= 7;
        }
        first
            .with_day(day)
            .and_then(|d| d.and_hms_opt(self.hour, self.minute, self.second))
            .ok_or(BAD)
    }
}

#[derive(Serialize, Deserialize, Default)]
pub struct Zone {
    pub(crate) standard: Duration,
    pub(crate) summer: Duration,
    pub(crate) transitions: Option<(Transition, Transition)>,
}

impl Zone {
    fn bias(&self, instant: NaiveDateTime) -> Result<Duration> {
        let Some((start, end)) = self.transitions else {
            return Ok(self.standard);
        };
        let year = (instant - self.standard).year();
        let start = start.at(year)? + self.standard;
        let end = end.at(year)? + self.summer;
        let summer = if start < end {
            instant >= start && instant < end
        } else {
            instant >= start || instant < end
        };
        Ok(if summer { self.summer } else { self.standard })
    }

    pub fn wall(&self, utc: NaiveDateTime) -> Result<NaiveDateTime> {
        Ok(utc - self.bias(utc)?)
    }

    pub fn utc(&self, wall: NaiveDateTime) -> Result<NaiveDateTime> {
        for bias in [self.standard, self.summer] {
            let candidate = wall + bias;
            if self.wall(candidate)? == wall {
                return Ok(candidate);
            }
        }
        // Time skipped by a spring transition. Do not invent an occurrence.
        Err(BAD)
    }
}
