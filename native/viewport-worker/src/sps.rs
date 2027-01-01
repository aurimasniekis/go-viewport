//! Says in an H.264 stream what RDP says beside it.
//!
//! RDP defines the colours of H.264 and shows each picture at once. A browser
//! sees only the stream, which often says nothing about it or something else:
//! then it shows other colours, or keeps pictures back to sort them. So the
//! optional end of the sequence parameter set, the VUI, is written anew.

/// Changes the sequence parameter sets at the start of an Annex B picture.
pub fn tell_browsers(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 32);
    let mut at = 0;
    while let Some(begin) = start_code(data, at) {
        let kind = data.get(begin).map_or(0, |b| b & 31);
        if (1..=5).contains(&kind) {
            break;
        }
        let mut end = start_code(data, begin).map_or(data.len(), |next| next - 3);
        while end > begin && data[end - 1] == 0 {
            end -= 1; // a unit never ends with a zero, it belongs to the gap
        }
        out.extend_from_slice(&data[at..begin]);
        match (kind == 7).then(|| rewrite(&data[begin..end])).flatten() {
            Some(unit) => out.extend(unit),
            None => out.extend_from_slice(&data[begin..end]),
        }
        at = end;
    }
    out.extend_from_slice(&data[at..]);
    out
}

/// Where the unit behind the next start code begins.
fn start_code(data: &[u8], from: usize) -> Option<usize> {
    data.get(from..)?.windows(3).position(|w| w == [0, 0, 1]).map(|i| from + i + 3)
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.at / 8)?;
        let bit = byte >> (7 - self.at % 8) & 1;
        self.at += 1;
        Some(bit.into())
    }

    fn skip(&mut self, n: usize) {
        self.at += n;
    }

    /// An Exp-Golomb number without a sign.
    fn number(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        (0..zeros).try_fold(1u32, |v, _| Some(v << 1 | self.bit()?)).map(|v| v - 1)
    }

    fn signed(&mut self) -> Option<i32> {
        let v = self.number()?;
        Some(if v % 2 == 1 { v.div_ceil(2) as i32 } else { -((v / 2) as i32) })
    }

    fn scaling_list(&mut self, size: usize) -> Option<()> {
        let (mut last, mut next) = (8i32, 8i32);
        for _ in 0..size {
            if next != 0 {
                next = (last + self.signed()?).rem_euclid(256);
            }
            last = if next == 0 { last } else { next };
        }
        Some(())
    }
}

#[derive(Default)]
struct Written {
    data: Vec<u8>,
    used: usize,
}

impl Written {
    fn bits(&mut self, value: u32, n: usize) {
        for i in (0..n).rev() {
            if self.used.is_multiple_of(8) {
                self.data.push(0);
            }
            let last = self.data.len() - 1;
            self.data[last] |= ((value >> i & 1) as u8) << (7 - self.used % 8);
            self.used += 1;
        }
    }

    fn number(&mut self, value: u32) {
        let n = (value + 1).ilog2() as usize;
        self.bits(0, n);
        self.bits(value + 1, n + 1);
    }
}

fn rewrite(unit: &[u8]) -> Option<Vec<u8>> {
    // Without the bytes that keep start codes out of the data.
    let (mut plain, mut zeros) = (Vec::with_capacity(unit.len()), 0);
    for &b in unit {
        if b == 3 && zeros == 2 {
            zeros = 0;
            continue;
        }
        zeros = if b == 0 { (zeros + 1).min(2) } else { 0 };
        plain.push(b);
    }

    let mut r = Bits { data: &plain, at: 0 };
    let profile = *plain.get(1)?;
    r.skip(32); // the header, profile, constraints and level
    r.number()?;
    if [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].contains(&profile) {
        let chroma = r.number()?;
        if chroma == 3 {
            r.skip(1);
        }
        r.number()?; // the depth of both kinds of samples
        r.number()?;
        r.skip(1);
        if r.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.bit()? == 1 {
                    r.scaling_list(if i < 6 { 16 } else { 64 })?;
                }
            }
        }
    }
    r.number()?;
    match r.number()? {
        0 => _ = r.number()?,
        1 => {
            r.skip(1);
            r.signed()?;
            r.signed()?;
            for _ in 0..r.number()? {
                r.signed()?;
            }
        }
        _ => {}
    }
    let references = r.number()?;
    r.skip(1);
    r.number()?; // width and height
    r.number()?;
    if r.bit()? == 0 {
        r.skip(1);
    }
    r.skip(1);
    if r.bit()? == 1 {
        for _ in 0..4 {
            r.number()?;
        }
    }
    r.bit()?; // whether a VUI follows
    let same = r.at - 1;

    let mut w = Written::default();
    let mut from = Bits { data: &plain, at: 0 };
    for _ in 0..same {
        w.bits(from.bit()?, 1);
    }
    w.bits(1, 1); // a VUI follows
    w.bits(0, 2); // no shape of pixels, no overscan
    w.bits(1, 1); // about colours:
    w.bits(5, 3); // no format of old television
    w.bits(1, 1); // the full range
    w.bits(1, 1);
    w.bits(1, 8); // primaries of BT.709
    w.bits(13, 8); // sRGB
    w.bits(1, 8); // the matrix of BT.709
    w.bits(0, 5); // no place of chroma, no timing, no buffer model, no fields
    w.bits(1, 1); // about the order:
    w.bits(1, 1);
    w.number(0);
    w.number(0);
    w.number(15);
    w.number(15);
    w.number(0); // no picture is shown later than one behind it
    w.number(references);
    w.bits(1, 1); // the end

    let (mut out, mut zeros) = (Vec::with_capacity(w.data.len() + 8), 0);
    for b in w.data {
        if zeros == 2 && b <= 3 {
            out.push(3);
            zeros = 0;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use ironrdp_egfx::annex_b::SequenceParameterSet;

    use super::*;

    #[test]
    fn only_the_end_of_the_parameters_changes() {
        // From encoders of Apple and x264, with and without a VUI of their own.
        let sets: [&[u8]; 4] = [
            &[0x27, 0x42, 0x00, 0x1f, 0xab, 0x40, 0x20, 0x03, 0x0d, 0x37, 0x01, 0x01, 0x01, 0x02],
            &[0x27, 0x42, 0x00, 0x32, 0xab, 0x40, 0x28, 0x80, 0x8c, 0xf2, 0x4a, 0x80],
            &[0x27, 0x64, 0x00, 0x34, 0xac, 0x56, 0x80, 0x10, 0x00, 0x12, 0x19],
            include_bytes!("../tests/data/x264.sps"),
        ];
        for set in sets {
            let picture =
                [&[0, 0, 0, 1], set, &[0, 0, 0, 1, 0x28, 0xce, 0x3c, 0x80, 0, 0, 1, 0x65, 9, 9, 0, 0, 1, 7]].concat();
            let out = tell_browsers(&picture);
            let end = out.len() - 18;
            assert_eq!(out[end..], picture[picture.len() - 18..], "the rest stays");
            let (before, after) =
                (SequenceParameterSet::parse(set).unwrap(), SequenceParameterSet::parse(&out[4..end]).unwrap());
            assert_eq!((before.width, before.height, before.level_idc), (after.width, after.height, after.level_idc));
            assert_eq!(after.full_range, Some(true));
            assert_eq!(tell_browsers(&out), out, "a second time changes nothing");
        }
    }

    #[test]
    fn what_cannot_be_read_stays() {
        for data in [&[][..], &[0, 0, 1], &[0, 0, 1, 0x67], &[0, 0, 1, 0x67, 66, 0, 30, 0, 0, 0, 0, 0], &[1, 2, 3]] {
            assert_eq!(tell_browsers(data), data);
        }
    }

    /// Writes what the browser would get, to try it in one.
    #[test]
    #[ignore = "VIEWPORT_H264 names an Annex B file; the result is written beside it"]
    fn rewrite_h264() {
        let name = std::env::var("VIEWPORT_H264").unwrap();
        std::fs::write(format!("{name}.new"), tell_browsers(&std::fs::read(&name).unwrap())).unwrap();
    }
}
