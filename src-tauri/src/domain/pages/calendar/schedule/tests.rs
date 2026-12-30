use super::*;

fn event(id: &str, start: i64, end: i64) -> Occurrence {
    Occurrence {
        join_url: None,
        id: id.into(),
        version: "v1".into(),
        start: start * MINUTE,
        end: end * MINUTE,
        subject: String::new(),
        meeting: true,
        eligible: true,
        excluded: false,
        all_day: false,
        recurring: false,
    }
}

fn tick(s: &mut Schedule, minute: i64, events: &[Occurrence]) -> Action {
    let now = minute * MINUTE;
    let n = s.runs.len();
    let action = s.advance(
        now,
        Window {
            events,
            updated: now,
            complete: true,
            revoked: false,
        },
        false,
        || format!("r{n}"),
    );
    match &action {
        Action::Start(r) => s.started(&r.recording, now),
        Action::Stop(r) => s.finish(&r.recording, now, true),
        _ => (),
    }
    action
}

fn enabled() -> Schedule {
    Schedule {
        enabled_at: Some(0),
        ..Default::default()
    }
}

#[test]
fn delay_is_fixed_at_start_and_end_is_announced_once_per_revision() {
    let mut s = enabled();
    let mut events = [event("a", 0, 60)];
    assert!(matches!(tick(&mut s, 0, &events), Action::Start(_)));
    s.set_delay(0).unwrap();
    assert!(matches!(tick(&mut s, 63, &events), Action::CalendarEnd(_)));
    assert_eq!(tick(&mut s, 63, &events), Action::Wait(Some(75 * MINUTE)));
    events[0].end = 80 * MINUTE;
    assert_eq!(tick(&mut s, 64, &events), Action::Wait(Some(80 * MINUTE)));
    assert_eq!(s.active().unwrap().phase, Phase::Recording);
    assert!(matches!(tick(&mut s, 80, &events), Action::CalendarEnd(_)));
    assert!(matches!(tick(&mut s, 95, &events), Action::Stop(_)));
    assert_eq!(tick(&mut s, 95, &events), Action::Wait(None));
    let more = [event("b", 100, 110)];
    tick(&mut s, 100, &more);
    assert!(matches!(tick(&mut s, 110, &more), Action::Stop(_)));
}

#[test]
fn earlier_end_then_stable_key_and_no_overtime_at_handoff() {
    let mut s = enabled();
    let events = [
        event("c", 0, 60),
        event("b", 0, 30),
        event("a", 0, 30),
        event("d", 10, 20),
    ];
    tick(&mut s, 0, &events);
    assert_eq!(s.active().unwrap().occurrence, "a");
    assert!(s.active().unwrap().conflict);
    tick(&mut s, 30, &events);
    assert_eq!(s.runs[0].phase, Phase::Saved(Reason::NextMeeting));
    assert_eq!(s.skipped["d"].reason, SkipReason::Conflict);
    tick(&mut s, 30, &events);
    assert_eq!(s.active().unwrap().occurrence, "c");
    assert!(s.active().unwrap().late);
}

#[test]
fn restart_manual_stop_and_moved_instance() {
    let mut s = enabled();
    tick(&mut s, 0, &[event("a", 0, 30)]);
    let events = [event("a", 20, 50)];
    tick(&mut s, 10, &events);
    assert_eq!(s.runs[0].phase, Phase::Saved(Reason::Moved));
    tick(&mut s, 20, &events);
    assert!(s.stop("r0", Reason::Manual).is_none());
    s.stop("r1", Reason::Manual).unwrap();
    s.finish("r1", 21 * MINUTE, true);
    let mut restored: Schedule = serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
    assert_eq!(tick(&mut restored, 25, &events), Action::Wait(None));
    assert_eq!(restored.runs.len(), 2);
}

#[test]
fn sleep_never_starts_in_overtime_or_before_enablement() {
    let mut s = enabled();
    s.enabled_at = Some(1);
    let events = [
        event("early", 0, 60),
        event("past", 1, 15),
        event("late", 10, 30),
    ];
    tick(&mut s, 20, &events);
    assert_eq!(s.active().unwrap().occurrence, "late");
    assert_eq!(s.skipped["past"].reason, SkipReason::Missed);
    s.recover(true);
    tick(&mut s, 21, &events);
    assert_eq!(s.runs[0].phase, Phase::Interrupted);
    assert_eq!(s.active().unwrap().recording, "r1");
    assert_eq!(s.active().unwrap().deadline(), 45 * MINUTE);
}

#[test]
fn stale_and_incomplete_windows_cannot_start_cancel_or_extend() {
    let events = [event("a", 0, 30)];
    let mut s = enabled();
    for (updated, complete) in [(-FRESH_MS - 1, true), (0, false), (1, true)] {
        assert_eq!(
            s.advance(
                0,
                Window {
                    events: &events,
                    updated,
                    complete,
                    revoked: false
                },
                false,
                || panic!()
            ),
            Action::Wait(None)
        );
    }
    tick(&mut s, 0, &events);
    let stale = || Window {
        events: &[],
        updated: 0,
        complete: true,
        revoked: false,
    };
    assert_eq!(
        s.advance(25 * MINUTE, stale(), true, || panic!()),
        Action::Wait(Some(30 * MINUTE))
    );
    assert!(matches!(
        s.advance(45 * MINUTE, stale(), true, || panic!()),
        Action::Stop(_)
    ));
}

#[test]
fn access_loss_cancellation_and_disable_stop_immediately() {
    for reason in [Reason::AccessLost, Reason::Cancelled, Reason::Disabled] {
        let mut s = enabled();
        tick(&mut s, 0, &[event("a", 0, 30)]);
        if reason == Reason::Disabled {
            s.enabled_at = None;
        }
        let action = s.advance(
            1,
            Window {
                events: &[],
                updated: 1,
                complete: true,
                revoked: reason == Reason::AccessLost,
            },
            true,
            || panic!(),
        );
        assert!(matches!(action,Action::Stop(run) if run.phase==Phase::Saving(reason)));
    }
}

#[test]
fn skipped_invitation_preserves_overtime_until_an_eligible_start() {
    let mut events = [event("a", 0, 60), event("b", 60, 80), event("c", 65, 75)];
    events[1].excluded = true;
    let mut s = enabled();
    tick(&mut s, 0, &events);
    assert!(matches!(tick(&mut s, 60, &events), Action::CalendarEnd(_)));
    assert_eq!(tick(&mut s, 60, &events), Action::Wait(Some(65 * MINUTE)));
    assert!(matches!(tick(&mut s, 65, &events), Action::Stop(_)));
    assert!(matches!(tick(&mut s,65,&events),Action::Start(run) if run.occurrence=="c"));
}

#[test]
fn an_hour_across_midnight_uses_one_file_and_one_notice_for_each_boundary() {
    let mut s = enabled();
    let events = [event("call", 1410, 1470)];
    let mut notices = Vec::new();
    for minute in 1409..=1486 {
        for _ in 0..3 {
            let action = tick(&mut s, minute, &events);
            match action {
                Action::Start(r) => notices.push((minute, "start", r.recording)),
                Action::CalendarEnd(r) => notices.push((minute, "end", r.recording)),
                Action::Stop(r) => notices.push((minute, "saved", r.recording)),
                Action::Wait(_) => {}
            }
        }
    }
    assert_eq!(
        notices,
        [
            (1410, "start", "r0".into()),
            (1470, "end", "r0".into()),
            (1485, "saved", "r0".into())
        ]
    );
    assert_eq!(s.runs.len(), 1);
}
