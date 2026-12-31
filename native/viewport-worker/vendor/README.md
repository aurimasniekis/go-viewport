# openh264-sys2 0.9.11, changed

OpenH264 refuses H.264 above level 5.2, which is 9.4 million pixels. A Mac with a
Retina screen sends more: 4112 × 2658 is 10.9 million. Its frames were dropped, and
the desktop stood still until the server sent it in another way.

What differs from the published crate, in `upstream/codec/decoder/core`:

- `src/au_parser.cpp`: knows levels 6 to 6.2, and takes 6.2 as the highest.
- `inc/dec_golomb.h`: `MAX_MB_SIZE` is that of level 6.2.
- `src/decoder_core.cpp`: `first_mb_in_slice` is checked against it.

`build.rs` builds again when these files change. `Cargo.toml` has no tests, since they are left out. The test
`a_desktop_of_eleven_million_pixels_is_decoded` fails when an update loses this.
Remove the copy once OpenH264 does it by itself.
