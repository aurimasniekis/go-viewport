//! Memory that is free goes back to the system.
//!
//! The allocator of glibc keeps what was freed. After a few new sizes of the
//! desktop that is more than the desktop needs, in every session.

use std::time::{Duration, Instant};

use crate::screen::Counters;

/// How long a desktop stands still before its memory is looked through.
const QUIET: Duration = Duration::from_secs(3);
/// The same for one that never does: a blinking cursor or a clock is enough.
const LONGEST: Duration = Duration::from_secs(30);

/// Runs first, before another thread allocates. Each thread would get a part of
/// the heap of its own, and the free end of such a part cannot be given back.
/// With two parts the threads that decode and encode are as fast as before.
pub fn at_start() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: only sets a number of the allocator.
    unsafe {
        libc::mallopt(libc::M_ARENA_MAX, 2);
    }
}

/// Returns what is free to the system.
fn give_back() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: the allocator does this under its own locks.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Decides when it is worth it: once after a new size or when a browser came or
/// went, once after work, and now and then during it.
#[derive(Default)]
pub struct Keeper {
    desktop: (usize, usize, bool),
    work: (u64, u64),
    /// Since when nothing has changed, until the memory was given back.
    since: Option<Instant>,
    /// The first change since the memory was given back.
    moving: Option<Instant>,
    changed: Option<Instant>,
}

impl Keeper {
    /// Called each second.
    pub fn look(&mut self, counters: &Counters) {
        self.look_at(counters, Instant::now());
    }

    pub fn look_at(&mut self, counters: &Counters, now: Instant) {
        if self.due(counters, now) {
            give_back();
        }
    }

    fn due(&mut self, counters: &Counters, now: Instant) -> bool {
        if counters.desktop != self.desktop {
            self.desktop = counters.desktop;
            self.changed = Some(now);
        }
        // With the window closed nothing is sent, but the machine still paints.
        let work = (counters.frames, counters.painted);
        if work != self.work {
            self.work = work;
            self.since = Some(now);
            self.moving.get_or_insert(now);
        }
        let over = |at: Option<Instant>, time| at.is_some_and(|at| now - at >= time);
        if over(self.changed, QUIET) || over(self.since, QUIET) || over(self.moving, LONGEST) {
            (self.changed, self.since, self.moving) = (None, None, None);
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::{Quality, Screen};

    #[test]
    fn gives_back_once_after_a_new_size_and_once_after_work() {
        let (mut keeper, start) = (Keeper::default(), Instant::now());
        let mut look = |second: u64, width, frames| {
            let counters = Counters { desktop: (width, 100, width > 0), frames, ..Counters::default() };
            keeper.due(&counters, start + Duration::from_secs(second))
        };
        assert!(!look(0, 800, 1));
        assert!(!look(1, 800, 2));
        assert!(!look(2, 800, 3));
        assert!(look(3, 800, 4), "the size is new, although the desktop moves");
        assert!(!look(4, 800, 5));
        assert!((5..20).all(|s| !look(s, 800, s)), "not again while it only moves");
        assert!(!look(21, 800, 19));
        assert!(look(24, 800, 19), "it stands still");
        assert!((25..40).all(|s| !look(s, 800, 19)), "and not again");
        assert!(!look(40, 0, 19));
        assert!(look(43, 0, 19), "nobody looks any more");
        let times = (50..170).filter(|s| look(*s, 0, *s)).count();
        assert_eq!(times, 3, "a cursor blinks all the time");
    }

    #[test]
    fn goes_on_with_the_window_closed_while_the_machine_paints() {
        let (mut keeper, start) = (Keeper::default(), Instant::now());
        let screen = Screen::new(Quality::default());
        screen.pipeline(Some((128, 128)));
        screen.set_visible(false);
        let mut look = |second| keeper.due(&screen.counters(), start + Duration::from_secs(second));
        let paint = || screen.paint((0, 0, 1, 1), 4, &[0; 4], false);
        let times = (0..100).filter(|s| {
            paint();
            look(*s)
        });
        // Once for the new size, then now and then.
        assert_eq!(times.count(), 4);
        assert!(!look(100) && !look(101));
        assert!(look(102), "it stands still");
        assert!((103..200).all(|s| !look(s)), "and stays quiet");
    }

    #[test]
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn what_is_freed_between_used_blocks_goes_back() {
        // It reads the memory of the whole process, so it runs in one of its own:
        // other tests allocate and free beside it.
        if std::env::var_os("VIEWPORT_ALONE").is_none() {
            let name = "memory::tests::what_is_freed_between_used_blocks_goes_back";
            let mut alone = std::process::Command::new(std::env::current_exe().unwrap());
            let out = alone.args(["--exact", name]).env("VIEWPORT_ALONE", "1").output().unwrap();
            let said = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success() && said.contains("1 passed"), "{said}");
            return;
        }
        fn resident() -> usize {
            let pages = std::fs::read_to_string("/proc/self/statm").unwrap();
            pages.split(' ').nth(1).unwrap().parse::<usize>().unwrap() * 4096
        }
        // As the tiles of an old desktop, with something in use between them.
        let mut blocks: Vec<Vec<u8>> = (0..4000).map(|i| vec![1; if i % 2 == 0 { 40_000 } else { 400 }]).collect();
        let full = resident();
        blocks.retain(|b| b.len() == 400);
        give_back();
        let after = resident();
        assert!(after + (50 << 20) < full, "{full} before, {after} after, {} in use", blocks.len());
    }
}
