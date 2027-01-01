//! Which pixels of the desktop the browser has as video.

/// One bit for each pixel. A tile of 64 pixels is one word in each of its rows.
#[derive(Default, Clone)]
pub struct Mask {
    width: usize,
    height: usize,
    columns: usize,
    bits: Vec<u64>,
    /// Raised with every change, to notice one cheaply.
    pub version: u64,
}

/// Left, top, right, bottom; the last two are outside.
pub type Area = (usize, usize, usize, usize);

const SIDE: usize = 64;

#[derive(PartialEq, Eq, Debug, Clone, Copy)]
pub enum Part {
    None,
    Some,
    All,
}

impl Mask {
    pub fn new(width: usize, height: usize, version: u64) -> Self {
        let columns = width.div_ceil(SIDE);
        Self { width, height, columns, bits: vec![0; columns * height], version }
    }

    pub fn clear(&mut self) {
        self.bits.fill(0);
        self.version += 1;
    }

    pub fn set(&mut self, (left, top, right, bottom): Area, on: bool) {
        let (right, bottom) = (right.min(self.width), bottom.min(self.height));
        if left >= right || top >= bottom {
            return;
        }
        self.version += 1;
        for column in left / SIDE..=(right - 1) / SIDE {
            let bits = span(left.saturating_sub(column * SIDE), (right - column * SIDE).min(SIDE));
            for y in top..bottom {
                let word = &mut self.bits[y * self.columns + column];
                *word = if on { *word | bits } else { *word & !bits };
            }
        }
    }

    /// The words of a tile, its full word, and its first row.
    fn tile(&self, i: usize) -> (impl Iterator<Item = u64> + '_, u64, usize) {
        let (column, top) = (i % self.columns, i / self.columns * SIDE);
        let full = span(0, (self.width - column * SIDE).min(SIDE));
        let rows = top..(top + SIDE).min(self.height);
        (rows.map(move |y| self.bits[y * self.columns + column]), full, top)
    }

    pub fn part(&self, i: usize) -> Part {
        let (words, full, _) = self.tile(i);
        let (mut any, mut all) = (false, true);
        for word in words {
            any |= word != 0;
            all &= word == full;
        }
        match (any, all) {
            (false, _) => Part::None,
            (_, true) => Part::All,
            _ => Part::Some,
        }
    }

    /// Whether any pixel of an area is set.
    pub fn touches(&self, (left, top, right, bottom): Area) -> bool {
        let (right, bottom) = (right.min(self.width), bottom.min(self.height));
        left < right
            && (left / SIDE..=(right - 1) / SIDE).any(|column| {
                let bits = span(left.saturating_sub(column * SIDE), (right - column * SIDE).min(SIDE));
                (top..bottom).any(|y| self.bits[y * self.columns + column] & bits != 0)
            })
    }

    /// The pixels of a tile that are set, or those that are not, as areas.
    pub fn areas(&self, i: usize, on: bool) -> Vec<Area> {
        let (words, full, top) = self.tile(i);
        let x = i % self.columns * SIDE;
        let mut found: Vec<Area> = Vec::new();
        let mut before = 0;
        let mut first = 0; // of the areas that end at the row above
        for (row, word) in words.enumerate() {
            let y = top + row;
            let mut word = if on { word } else { !word & full };
            if row > 0 && word == before {
                found[first..].iter_mut().for_each(|a| a.3 += 1);
                continue;
            }
            before = word;
            first = found.len();
            while word != 0 {
                let from = word.trailing_zeros() as usize;
                let to = from + (!(word >> from)).trailing_zeros() as usize;
                found.push((x + from, y, x + to, y + 1));
                word &= !span(from, to);
            }
        }
        found
    }

    /// Everything that is set. Whole tiles side by side are one area.
    pub fn all(&self) -> Vec<Area> {
        let mut found: Vec<Area> = Vec::new();
        for i in 0..self.columns * self.height.div_ceil(SIDE) {
            for a in self.areas(i, true) {
                match found.last_mut() {
                    Some(b) if b.2 == a.0 && b.1 == a.1 && b.3 == a.3 => b.2 = a.2,
                    _ => found.push(a),
                }
            }
        }
        found
    }
}

/// Bits from `from` up to and without `to`.
fn span(from: usize, to: usize) -> u64 {
    let below = |n: usize| if n >= 64 { u64::MAX } else { (1 << n) - 1 };
    below(to) & !below(from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn areas_are_exactly_what_was_set() {
        let (w, h) = (200, 130);
        let mut mask = Mask::new(w, h, 0);
        let mut plain = vec![false; w * h];
        let steps = [((0, 0, 200, 130), true), ((10, 5, 70, 66), false), ((64, 64, 128, 128), false)];
        let more = [((60, 60, 199, 65), true), ((190, 100, 500, 500), false), ((3, 3, 4, 4), false)];
        for (area, on) in steps.into_iter().chain(more) {
            mask.set(area, on);
            for y in area.1..area.3.min(h) {
                plain[y * w + area.0..y * w + area.2.min(w)].fill(on);
            }
            for on in [true, false] {
                let mut seen = vec![false; w * h];
                let tiles = (0..w.div_ceil(64) * h.div_ceil(64)).flat_map(|i| mask.areas(i, on));
                for (l, t, r, b) in if on { mask.all() } else { tiles.collect() } {
                    for y in t..b {
                        for x in l..r {
                            assert!(!std::mem::replace(&mut seen[y * w + x], true), "twice");
                        }
                    }
                }
                assert!(seen.iter().zip(&plain).all(|(s, p)| *s == (*p == on)));
            }
            for i in 0..w.div_ceil(64) * h.div_ceil(64) {
                let part = match (mask.areas(i, true).is_empty(), mask.areas(i, false).is_empty()) {
                    (true, _) => Part::None,
                    (_, true) => Part::All,
                    _ => Part::Some,
                };
                assert_eq!(mask.part(i), part);
            }
        }
        assert!(mask.touches((0, 0, 1, 1)) && !mask.touches((3, 3, 4, 4)) && !mask.touches((20, 20, 30, 30)));
    }
}
