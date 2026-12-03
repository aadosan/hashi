<p align="center"><img src="public/icons/icon-192.png" width="96" alt="Hashi icon: a red bridge made of chopsticks"></p>

# Hashi (橋)

**Hashi** ("bridge" in Japanese) is a spaced-repetition flashcard app for learning **Japanese, Polish and
English**. It reads and writes Anki decks, works offline as an installable web app (PWA), syncs between
your devices and has an AI assistant and natural pronunciation on every card. You host it yourself, on
free tiers of Firebase, Netlify, Gemini and Azure.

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
