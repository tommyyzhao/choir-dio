# How Choirdio should behave

For singers in a church choir who mostly know their voice and want to **learn their line and hold it against the others**. Many learn by ear, some read music, most use a phone.

## Principles

1. **Open the link and sing.** This Sunday's songs come first. No account, ever.
2. **Your voice and what you hear are separate.** Muting your voice never hides its notes.
3. **A calm rehearsal room, not an arcade.** Plain words, gentle colours, nothing that moves without a reason.
4. **The microphone is an extra.** Everything else works without it, and nothing asks for it before Play.
5. **Music is kept in beats, not seconds.** Tempo, pickups, count-ins and loops stay exact.

Not planned: a mixing desk, waiting for the right note, uploads or editing by singers, leaderboards. Scanned pages are never put online.

## Home

This Sunday's songs in the order of the service, then the whole library with a search over titles, tunes, composers and services. On Sundays from 6 pm the next service shows. A line tells how often each voice was practised this week, never by whom. Personal bests stay in the singer's browser.

## A song

Made for a phone held upright; wider screens show more music ahead. The sheet is on top, the pitch view under it, and one row of controls below.

- **One click, also while playing:** your voice, who you hear (Only me, Mostly me, Everyone, Others) and the view (Both, Sheet, Pitch). These never move behind a menu.
- **Settings:** tempo, verse, section, instrument, count-in, repeat, all voices, microphone.
- **Notes no voice sings** are played with Mostly me, Everyone and Others, never with Only me.
- **Pitch view:** higher notes are higher, time runs right to left, and "now" is at 28% of the width, so that what comes next has the most room. Your notes are as tall as the range that counts as in tune. The other voices are faint.
- **Colours:** green within 40 cents of the note, amber to 75, red beyond. Breaths, consonants and doubtful readings leave a gap, never a miss. The right note in another octave counts, with an icon that says so.
- **Sheet:** a phone shows the verse being sung, the full view all of them. A click on a word goes to that word of that verse.
- **Verses** can have words, notes and an instrument part of their own.
- **Drag** the pitch view to move through the song. **Loop** repeats the phrase, pickup included. **Space** plays and pauses.

After a run with the microphone: how much was in tune, against the best before, each phrase, and one button to practise the weakest.

## Sound

- The browser's audio clock is the only clock; notes, drawing and grading all follow it.
- Both instruments are real recordings, tuned to A440: a Yamaha C5 grand (two hammer strengths every three semitones) and the organ of Bureå Church (five ranks, every semitone, with the church's own echo). A song downloads the notes it uses once, about 2.5 MB for the piano and 0.9 MB for the organ. They are held in memory at an eighth of their size.
- The mixer plays everything on an audio thread. The page sends notes about 0.2 s ahead.
- **Playback must never get quieter while someone sings.** So the browser's echo cancellation, noise suppression and gain control are all off, and the detector removes what the speakers play by itself (`rust/yin/echo.rs`). When the speakers still win, a reading is doubtful, and one hint suggests headphones.
- The detector (YIN) looks at 2048 samples. The first 100 ms of a note are not graded, and vibrato is judged by its centre.

## Speed

- After the first visit the page opens from the device without waiting for the network, and shows the answers it kept while it asks for new ones.
- A song's address holds its version, so it is downloaded once and is never out of date.
- The build packs every file as small as it can, and stops if the first download grows past its limits (`scripts/build.ts`).
- The score and what was sung are drawn once and moved by the graphics chip.

## Server

`GET /api/home`, `GET /api/songs`, `GET /api/songs/<slug>?v=<version>`, `POST /api/runs`, `POST /api/admin/publish` (needs the publish token) and `GET /api/health`. Everything else is a static file. Tables are in `migrations`.
