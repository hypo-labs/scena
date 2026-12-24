//! Springs kept by name and stepped once a frame. Changing a target mid-flight keeps the
//! velocity, so every movement can be interrupted. With "Reduce motion" they jump.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use gpui::{SpringConfig, SpringState, Window};

/// Critically damped, a response of about 0.36 s. What a key or a button moves arrives without
/// passing where it goes.
const LAYOUT: SpringConfig = SpringConfig::new(300., 34.6, 1.);
/// What the hand let go of carries on a little, and comes back: a damping of 0.74.
const THROWN: SpringConfig = SpringConfig::new(420., 30.3, 1.);
const EPSILON: f32 = 0.001;
/// A frame after a pause advances by one frame, not by the pause.
const LONGEST_STEP: f32 = 1. / 30.;
/// How far something gives when it is pulled beyond where it may rest.
const GIVE: f32 = 84.;

/// How long something takes to arrive, and how much later each one after the first begins.
pub const ARRIVE: Duration = Duration::from_millis(260);
pub const STAGGER: Duration = Duration::from_millis(45);
/// How long what takes the place of something else takes to show, where it is.
pub const APPEAR: Duration = Duration::from_millis(200);
/// How long a row takes to light up when it is chosen: brief, as it happens often.
pub const CHOSEN: Duration = Duration::from_millis(160);

/// "Reduce motion" is on: what would move is simply there.
static STILL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Tells what is drawn without the app at hand whether it may move.
pub fn keep_still(still: bool) {
    STILL.store(still, std::sync::atomic::Ordering::Relaxed);
}

pub fn still() -> bool {
    STILL.load(std::sync::atomic::Ordering::Relaxed)
}

/// How far something follows a pull of `past` beyond its limit: less the further it is pulled,
/// and never more than [`GIVE`]. This is the resistance of an edge that is at its end.
pub fn resist(past: f32) -> f32 {
    let past = past.max(0.);
    GIVE * (1. - 1. / (past * 0.55 / GIVE + 1.))
}

/// How wide a panel shows when the hand asks for `wanted`: as asked between its limits, and
/// with resistance beyond them.
pub fn held(wanted: f32, least: f32, most: f32) -> f32 {
    if wanted < least {
        least - resist(least - wanted)
    } else if wanted > most {
        most + resist(wanted - most)
    } else {
        wanted
    }
}

/// Fast at first and gentle at the end, for what arrives.
pub fn ease_out(at: f32) -> f32 {
    1. - (1. - at.clamp(0., 1.)).powi(3)
}

/// Where the `turn`th of several is, when the first is `at` of the way through `whole`: each
/// begins [`STAGGER`] after the one before.
pub fn staggered(at: f32, turn: usize, whole: Duration) -> f32 {
    let (whole, wait) = (whole.as_secs_f32(), STAGGER.as_secs_f32() * turn as f32);
    ease_out((at * whole - wait) / ARRIVE.as_secs_f32())
}

struct Spring {
    state: SpringState,
    target: f32,
    /// Let go by the hand: it may pass its target once, until it rests.
    thrown: bool,
}

impl Spring {
    fn at(value: f32) -> Self {
        Self {
            state: SpringState {
                position: value,
                velocity: 0.,
            },
            target: value,
            thrown: false,
        }
    }
}

#[derive(Default)]
pub struct Motion {
    springs: HashMap<&'static str, Spring>,
    last: Option<Instant>,
    pub reduce: bool,
}

impl Motion {
    /// Call once at the start of a render. Asks for another frame while something moves.
    pub fn tick(&mut self, window: &Window) {
        let now = Instant::now();
        let step = self
            .last
            .map_or(0., |last| (now - last).as_secs_f32().min(LONGEST_STEP));
        self.last = self.advance(step).then_some(now);
        if self.last.is_some() {
            window.request_animation_frame();
        }
    }

    /// Whether anything still moves.
    fn advance(&mut self, step: f32) -> bool {
        let mut moving = false;
        for spring in self.springs.values_mut() {
            let config = if spring.thrown { THROWN } else { LAYOUT };
            if self.reduce || config.is_settled(spring.state, spring.target, EPSILON) {
                *spring = Spring::at(spring.target);
            } else {
                spring.state = config.step(spring.state, spring.target, step);
                moving = true;
            }
        }
        moving
    }

    /// Where `name` is on its way to `target`. It starts there.
    pub fn at(&mut self, name: &'static str, target: f32, window: &Window) -> f32 {
        let spring = self.springs.entry(name).or_insert(Spring::at(target));
        if spring.target != target {
            spring.target = target;
            if self.reduce {
                *spring = Spring::at(target);
            }
            self.last.get_or_insert_with(Instant::now);
            window.request_animation_frame();
        }
        spring.state.position
    }

    /// Puts `name` at `value` at once.
    pub fn jump(&mut self, name: &'static str, value: f32) {
        self.springs.insert(name, Spring::at(value));
    }

    /// Lets go of `name` at `value`, which the hand held: it goes on to its target with a
    /// little life.
    pub fn throw(&mut self, name: &'static str, value: f32) {
        let mut spring = Spring::at(value);
        spring.thrown = true;
        self.springs.insert(name, spring);
    }

    #[cfg(test)]
    fn aim(&mut self, name: &'static str, target: f32) {
        self.springs
            .entry(name)
            .or_insert(Spring::at(target))
            .target = target;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_spring_arrives_and_rests() {
        let mut motion = Motion::default();
        motion.aim("x", 0.);
        motion.aim("x", 1.);
        assert!(motion.advance(1. / 120.));
        for _ in 0..600 {
            motion.advance(1. / 120.);
        }
        assert!(!motion.advance(1. / 120.));
        assert_eq!(motion.springs["x"].state.position, 1.);
    }

    #[test]
    fn reduced_motion_jumps() {
        let mut motion = Motion {
            reduce: true,
            ..Default::default()
        };
        motion.aim("x", 0.);
        motion.aim("x", 1.);
        assert!(!motion.advance(1. / 120.));
        assert_eq!(motion.springs["x"].state.position, 1.);
    }

    #[test]
    fn what_is_thrown_passes_its_target_and_rests_there() {
        let mut motion = Motion::default();
        motion.throw("x", 0.);
        motion.aim("x", 1.);
        let mut furthest = 0f32;
        for _ in 0..600 {
            motion.advance(1. / 120.);
            furthest = furthest.max(motion.springs["x"].state.position);
        }
        assert!(furthest > 1.005 && furthest < 1.1, "{furthest}");
        assert_eq!(motion.springs["x"].state.position, 1.);
        assert!(!motion.springs["x"].thrown);
    }

    #[test]
    fn an_edge_resists_more_the_further_it_is_pulled() {
        assert_eq!(resist(0.), 0.);
        assert_eq!(resist(-10.), 0.);
        let (near, far, very_far) = (resist(40.), resist(200.), resist(4000.));
        assert!(near > 0. && near < 40.);
        assert!(far > near && far - near < 160.);
        assert!(very_far > far && very_far < GIVE);
    }

    #[test]
    fn a_panel_follows_the_hand_between_its_limits_only() {
        assert_eq!(held(250., 200., 400.), 250.);
        let (under, over) = (held(100., 200., 400.), held(700., 200., 400.));
        assert!(under > 100. && under < 200., "{under}");
        assert!(over > 400. && over < 700., "{over}");
    }

    #[test]
    fn each_of_several_arrives_after_the_one_before() {
        let whole = ARRIVE + STAGGER * 2;
        assert_eq!(staggered(0., 0, whole), 0.);
        assert!(staggered(0.3, 0, whole) > staggered(0.3, 1, whole));
        assert_eq!(staggered(0.1, 2, whole), 0.);
        assert_eq!(staggered(1., 2, whole), 1.);
    }
}
