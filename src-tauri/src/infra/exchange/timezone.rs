//! MS-ASDTYPE TimeZone is a 172-byte Windows structure on the wire.
use super::{Result, BAD};
use crate::domain::pages::calendar::zone::{Transition, Zone};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Duration;
fn transition(bytes: &[u8]) -> Result<Option<Transition>> {
    let word = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]) as u32;
    if word(2) == 0 {
        return Ok(None);
    }
    if word(0) != 0 || word(2) > 12 || word(4) > 6 || !(1..=5).contains(&word(6)) {
        return Err(BAD);
    }
    Ok(Some(Transition {
        month: word(2),
        weekday: word(4),
        week: word(6),
        hour: word(8),
        minute: word(10),
        second: word(12),
    }))
}
pub(super) fn parse(value: Option<&str>) -> Result<Zone> {
    let Some(value) = value.filter(|s| !s.is_empty()) else {
        return Ok(Zone {
            standard: Duration::zero(),
            summer: Duration::zero(),
            transitions: None,
        });
    };
    let bytes = STANDARD.decode(value).map_err(|_| BAD)?;
    if bytes.len() != 172 {
        return Err(BAD);
    }
    let minutes = |i: usize| -> Result<i64> {
        Ok(i32::from_le_bytes(bytes[i..i + 4].try_into().map_err(|_| BAD)?) as i64)
    };
    let bias = minutes(0)?;
    let offset = |i| {
        let v = bias + minutes(i)?;
        if v.abs() > 14 * 60 {
            return Err(BAD);
        }
        Ok(Duration::minutes(v))
    };
    let transitions = match (transition(&bytes[152..168])?, transition(&bytes[68..84])?) {
        (None, None) => None,
        (Some(start), Some(end)) => Some((start, end)),
        _ => return Err(BAD),
    };
    Ok(Zone {
        standard: offset(84)?,
        summer: offset(168)?,
        transitions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    #[test]
    fn eastern_wall_time_tracks_daylight_saving() {
        let mut bytes = [0u8; 172];
        bytes[..4].copy_from_slice(&300i32.to_le_bytes());
        bytes[168..].copy_from_slice(&(-60i32).to_le_bytes());
        for (i, m, w) in [(68, 11, 1), (152, 3, 2)] {
            bytes[i + 2] = m;
            bytes[i + 6] = w;
            bytes[i + 8] = 2;
        }
        let zone = parse(Some(&STANDARD.encode(bytes))).unwrap();
        for (month, hour) in [(1, 15), (7, 14)] {
            let day = NaiveDate::from_ymd_opt(2026, month, 12).unwrap();
            let wall = day.and_hms_opt(10, 0, 0).unwrap();
            let utc = zone.utc(wall).unwrap();
            assert_eq!(utc, day.and_hms_opt(hour, 0, 0).unwrap());
            assert_eq!(zone.wall(utc).unwrap(), wall);
        }
    }
}
