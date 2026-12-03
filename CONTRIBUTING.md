# Contributing

Thanks for your interest. This is a one-person fan project, built by reverse
engineering; SOMA Laboratory doesn't support it.

## What is welcome

- **Test reports from your TERRA.** Most of the editor is confirmed on one
  unit only, so a report of what worked and what didn't on yours is the most
  useful thing you can send. Use the *Hardware test report* issue form.
- **Bug reports** for the web editor or the tools. Use the *Bug report*
  issue form.
- **Questions and ideas** as an issue.

## What is not accepted for now

**Code pull requests.** Pull requests will be closed without review. If you
have a fix or an idea, describe it in an issue instead.

## Never post SOMA's files

Don't attach or paste SOMA's firmware (`.smf`), preset files (`.smp`),
decompiled code or pages from the manual, in issues or anywhere in this
repository. They are copyright SOMA Laboratory. A short hex dump of a single
32-byte preset record, read from your own TERRA, is fine.

## A good report

- Firmware version (V1.6 or V1.7: the README's [Moving the
  presets](README.md#moving-the-presets-to-banks-2-6) section says how to
  tell), browser and OS, MIDI interface.
- What you did, step by step, what you expected and what happened.
- The *Activity* log from the editor (under the board), copied as text.
- Whether TERRA's MIDI output was on (TUNE + L + H).
