//! When should a scheduled queue start or stop? A pure function of the schedule, the local
//! time and when it last ran, so it's testable without waiting for 2 a.m.
//!
//! - A window opens at the start time on an allowed day and closes at the stop time (next day
//!   if the stop time is earlier, e.g. 23:00 to 07:00). Without a stop time it stays open 12 h.
//! - A queue starts once per window. If the PC was asleep at the start time but wakes inside
//!   the window, it starts then, once.
//! - It stops when its window closes, but only if the schedule started it (a queue you
//!   started by hand isn't stopped under you).
//! - "once" schedules never start again after their first run.

use crate::records::Schedule;
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Due {
    Start,
    Stop,
    Nothing,
}

pub fn parse_hm(s: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M").ok()
}

fn day_ok(s: &Schedule, d: NaiveDate) -> bool {
    if s.mode == "once" {
        if let Some(rd) = s.run_date.as_deref().and_then(|r| NaiveDate::parse_from_str(r, "%Y-%m-%d").ok()) {
            return d == rd;
        }
    }
    s.days_of_week.is_empty() || s.days_of_week.contains(&(d.weekday().number_from_monday() as u8))
}

/// The window containing `now`, as (opens, closes), if any.
pub fn current_window(s: &Schedule, now: NaiveDateTime) -> Option<(NaiveDateTime, NaiveDateTime)> {
    let start = parse_hm(s.start_time.as_deref()?)?;
    let stop = s.stop_time.as_deref().and_then(parse_hm);
    let today = now.date();
    for d in [today, today - Duration::days(1)] {
        if !day_ok(s, d) {
            continue;
        }
        let open = d.and_time(start);
        let close = match stop {
            Some(t) if t > start => d.and_time(t),
            Some(t) => (d + Duration::days(1)).and_time(t),
            None => open + Duration::hours(12),
        };
        if now >= open && now < close {
            return Some((open, close));
        }
    }
    None
}

pub fn decide(s: &Schedule, now: NaiveDateTime, last_run: Option<NaiveDateTime>, started_by_schedule: bool) -> Due {
    match current_window(s, now) {
        Some((open, _)) => {
            let ran_this_window = last_run.is_some_and(|l| l >= open);
            let once_done = s.mode == "once" && last_run.is_some();
            if !ran_this_window && !once_done { Due::Start } else { Due::Nothing }
        }
        None if started_by_schedule && s.stop_time.is_some() => Due::Stop,
        None => Due::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(d: &str, t: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{d} {t}"), "%Y-%m-%d %H:%M").unwrap()
    }
    fn sched(start: &str, stop: Option<&str>, days: Vec<u8>, mode: &str) -> Schedule {
        Schedule { mode: mode.into(), start_time: Some(start.into()), stop_time: stop.map(Into::into), days_of_week: days, ..Default::default() }
    }

    // 2026-11-16 is a Monday.
    #[test]
    fn starts_at_the_time_once_per_window() {
        let s = sched("02:00", Some("07:00"), vec![], "periodic");
        assert_eq!(decide(&s, at("2026-11-16", "01:59"), None, false), Due::Nothing);
        assert_eq!(decide(&s, at("2026-11-16", "02:00"), None, false), Due::Start);
        assert_eq!(decide(&s, at("2026-11-16", "02:30"), Some(at("2026-11-16", "02:00")), true), Due::Nothing);
        // next night again
        assert_eq!(decide(&s, at("2026-11-17", "02:00"), Some(at("2026-11-16", "02:00")), false), Due::Start);
    }

    #[test]
    fn stops_when_the_window_closes_only_if_scheduled() {
        let s = sched("02:00", Some("07:00"), vec![], "periodic");
        assert_eq!(decide(&s, at("2026-11-16", "07:00"), Some(at("2026-11-16", "02:00")), true), Due::Stop);
        assert_eq!(decide(&s, at("2026-11-16", "07:00"), Some(at("2026-11-16", "02:00")), false), Due::Nothing);
    }

    #[test]
    fn overnight_window() {
        let s = sched("23:00", Some("07:00"), vec![1], "periodic"); // Mondays
        assert_eq!(decide(&s, at("2026-11-16", "23:30"), None, false), Due::Start);
        // 03:00 on Tuesday is still Monday's window
        assert_eq!(decide(&s, at("2026-11-17", "03:00"), None, false), Due::Start);
        assert_eq!(decide(&s, at("2026-11-17", "07:00"), Some(at("2026-11-16", "23:00")), true), Due::Stop);
        // Tuesday night isn't allowed
        assert_eq!(decide(&s, at("2026-11-17", "23:30"), None, false), Due::Nothing);
    }

    #[test]
    fn woke_up_late_inside_the_window() {
        let s = sched("02:00", Some("07:00"), vec![], "periodic");
        assert_eq!(decide(&s, at("2026-11-16", "05:12"), Some(at("2026-11-15", "02:00")), false), Due::Start);
        assert_eq!(decide(&s, at("2026-11-16", "08:00"), Some(at("2026-11-15", "02:00")), false), Due::Nothing);
    }

    #[test]
    fn once_runs_once() {
        let mut s = sched("02:00", None, vec![], "once");
        s.run_date = Some("2026-11-18".into());
        assert_eq!(decide(&s, at("2026-11-17", "02:00"), None, false), Due::Nothing);
        assert_eq!(decide(&s, at("2026-11-18", "02:00"), None, false), Due::Start);
        assert_eq!(decide(&s, at("2026-11-18", "03:00"), Some(at("2026-11-18", "02:00")), true), Due::Nothing);
    }

    /// F05-E4: when clocks go back, 01:30 happens twice; the queue must start only once.
    /// When they go forward, 02:30 never happens; the window still opens at the next tick.
    #[test]
    fn daylight_saving() {
        let s = sched("01:30", Some("04:00"), vec![], "periodic");
        let first = at("2026-10-25", "01:30");
        assert_eq!(decide(&s, first, None, false), Due::Start);
        // an hour later the wall clock says 01:30 again
        assert_eq!(decide(&s, at("2026-10-25", "01:30"), Some(first), true), Due::Nothing);
        // spring forward: 02:00 jumps to 03:00, so a 02:30 start is first seen at 03:00
        let s2 = sched("02:30", Some("06:00"), vec![], "periodic");
        assert_eq!(decide(&s2, at("2026-03-29", "03:00"), None, false), Due::Start);
    }

    #[test]
    fn days_of_week() {
        let s = sched("09:00", Some("17:00"), vec![6, 7], "periodic"); // weekends
        assert_eq!(decide(&s, at("2026-11-16", "10:00"), None, false), Due::Nothing); // Monday
        assert_eq!(decide(&s, at("2026-11-21", "10:00"), None, false), Due::Start); // Saturday
    }
}
