<p align="center"><img src="public/icons/icon-192.png" width="96" alt="Hashi icon: a red bridge made of chopsticks"></p>

# Hashi (橋)

**Hashi** ("bridge" in Japanese) is a spaced-repetition flashcard app for learning **Japanese, Polish and
English**. It reads and writes Anki decks, works offline as an installable web app (PWA), syncs between
your devices and has an AI assistant and natural pronunciation on every card. You host it yourself, on
free tiers of Firebase, Netlify, Gemini and Azure.

<p align="center">
  <img src="docs/screenshots/decks.png" width="160" alt="Decks with the streak in the top bar">
  <img src="docs/screenshots/study-answer.png" width="160" alt="Studying a Japanese card: reading, meaning, voices, Ask AI">
  <img src="docs/screenshots/study-answer-dark.png" width="160" alt="The same card in dark mode">
  <img src="docs/screenshots/stats.png" width="160" alt="Statistics with the streak">
  <img src="docs/screenshots/library.png" width="160" alt="Library: notes, cards and their place in the queue">
</p>

## Why I built it

I'm Polish and I live and work in Japan. I studied Japanese with Anki for a long time: its scheduling is
excellent, but I never liked using it. Too many settings and screens, no good way to take a break without a
pile of overdue cards, and every extra (pronunciation, explanations, adding words I heard during the day)
meant another add-on or another app.

So I built my own, keeping what makes Anki work (its data model, `.apkg` decks and the FSRS scheduler) and
making everything around it simpler. The name is a bridge in both directions: Japanese for Polish speakers,
Polish for Japanese speakers, and English for both.

## Features

- **Anki-compatible**: imports `.apkg` (all current formats, with review history and media) and exports
  decks Anki and AnkiDroid open. Notes, note types, templates and cloze work as in Anki.
- **FSRS-6 scheduling** (ts-fsrs) with learning steps, load balancing, Easy Days and an optimizer that fits
  the parameters to your own reviews (fsrs-rs on the server).
- **Freeze time**: going on a trip or getting sick? Freeze the clock and nothing piles up; after it,
  overdue cards come back most-forgotten first. A **backlog recovery** plan spreads a big pile over days.
- **Daily streak** that counts a day only when its reviews are done, and is kept during a freeze;
  reminders by web push, calm or ambitious ("your 56-day streak ends at 4:00").
- **AI assistant** (Gemini) under every answer: usage, examples, kanji breakdown, grammar forms for Polish
  and English, your own questions. **Add with AI**: describe what you heard, review the cards it proposes,
  save.
- **Pronunciation**: natural Azure voices (female and male) on every card, stored once and replayed on
  every device; a **pronunciation check** with the microphone for Polish and Japanese (pitch accent too),
  running on your device.
- Offline-first sync between devices (Firestore), light and dark themes, interface in English, Polish and
  Japanese, keyboard shortcuts, first-run guides.

## Hashi and Anki

Hashi is not a replacement for everything Anki does. It keeps Anki's model and scheduler and adds what a
language learner needs every day.

|                                                                        | Anki                                     | Hashi                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------- |
| Decks, notes, templates, cloze                                         | ✓                                        | ✓ same model, reads and writes `.apkg`                                      |
| FSRS, optimizer, load balancer                                         | ✓                                        | ✓ (FSRS-6, Easy Days too)                                                   |
| Phone                                                                  | AnkiDroid (free), AnkiMobile (paid, iOS) | the same app everywhere, installed from the browser (PWA), also on iOS      |
| Sync                                                                   | AnkiWeb                                  | your own Firebase project, offline-first                                    |
| Taking a break                                                         | cards pile up; "Set due date" by hand    | **freeze time**: the schedule waits, then most-forgotten cards first        |
| Big backlog                                                            | —                                        | **recovery plan** spreads it over the days you choose                       |
| Daily streak, push reminders                                           | add-ons                                  | built in; the streak survives a freeze; reminders on every device           |
| Natural voices                                                         | system voices (`{{tts}}`) or add-ons     | Azure neural voices, recorded once and synced, plus device voices           |
| Pronunciation check                                                    | —                                        | microphone check for Polish and Japanese (incl. pitch accent)               |
| AI explanations                                                        | add-ons                                  | built in under every answer (Gemini), with your own questions               |
| Add cards from a description                                           | —                                        | **Add with AI**: describe what you heard, review, save                      |
| Japanese / Polish / English help                                       | depends on the deck                      | per-language card types, prompts, readings, forms and IPA                   |
| Add-ons, filtered decks, image occlusion, MathJax, detailed statistics | ✓                                        | — (simpler on purpose)                                                      |
| Setup                                                                  | install and go                           | about an hour: your own Firebase, Netlify and keys ([setup](docs/SETUP.md)) |

## Quick start

```bash
npm ci
npm run dev        # http://localhost:5173, local-only mode until Firebase is set up
```

To get sync, the AI assistant, pronunciation and reminders on your own domain, follow
**[docs/SETUP.md](docs/SETUP.md)** (Firebase, Netlify, Gemini, Azure; about an hour).

## Development

```bash
npm test               # Vitest
npm run lint           # ESLint
npm run format         # Prettier
npm run build          # production build into dist/
npm run test:emulator  # Firestore rules and sync against the emulator (Java 21+)
```

Vanilla JavaScript ES modules with JSDoc types, no UI framework. [CLAUDE.md](CLAUDE.md) describes the
architecture and conventions, [SPEC.md](SPEC.md) the behaviour.

## Credits

- Scheduling: [FSRS](https://github.com/open-spaced-repetition) via ts-fsrs and fsrs-rs.
- Pitch accents: [Kanjium](https://github.com/mifunetoshiro/kanjium) accent data, CC BY-SA 4.0.
- Speech models for the pronunciation check are downloaded from Hugging Face at runtime, under their own
  licenses.
- Anki is a trademark of its authors; Hashi is an independent app that reads and writes its file format.

## License

[MIT](LICENSE) © 2026 Adrian Burylo

---

**PL:** Hashi to aplikacja do nauki z fiszkami i powtórkami (FSRS), zgodna z Anki, do nauki japońskiego,
polskiego i angielskiego. Stawiasz ją u siebie na darmowych kontach; instrukcja w
[docs/SETUP.md](docs/SETUP.md).

**日本語:** Hashi（橋）は、日本語・ポーランド語・英語を学ぶための、Anki 互換の間隔反復フラッシュカード
アプリです。無料枠のサービスで自分用に設置できます（[docs/SETUP.md](docs/SETUP.md)）。
