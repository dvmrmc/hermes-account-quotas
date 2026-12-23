# Account Quotas

A Hermes desktop plugin that shows, for every AI account your local agents use, how much quota is left.

![Account Quotas](docs/cover.png)

![Chips under the chat input](docs/screen-1.png)

![Panel with limits and resets](docs/screen-2.png)

![The Accounts page](docs/screen-3.png)

These are illustrations drawn from the plugin's layout with invented data, not captures of the app.

## What it shows

- One chip per account with what is left of the current session and week, as `S 64% · W 40%`, or
  "Limit" when the limit is reached. An account without those two, or with another account-wide limit
  lower than both, shows its lowest percentage alone.
- Or, with "Show limits as: Dots", a traffic light instead of numbers: one dot for the session, one
  for the week (and a third for another limit lower than both). Green from 50% left, yellow from 20%,
  red below. The same colors apply to the numbers. Hover a chip to read the percentages.
- On click, a panel with each limit, its reset time, model-only limits, and which agents run on the
  account or can use it.
- Accounts of the same provider are numbered ("Claude 1", "Claude 2"). Hermes does not report which
  address an account belongs to, and this plugin does not look it up.

Chips appear in the bottom status bar (default) or under the chat input. Choose in the panel under
"Display". The redesigned interface shows the status bar only in Advanced mode; "under the chat input"
does not depend on it.

An **Accounts** page, opened from the sidebar or with "All accounts" in a chip's panel, shows every
account at once, one section per provider.

A value Hermes does not report is left out, never estimated. Connections with nothing to read (often
an agent that is not signed in yet, or Grok) get no chip of their own: one ⚠ chip counts them, its
tooltip and panel name each with its agents, and the Accounts page lists them at the bottom.

## Install

    hermes plugins install dvmrmc/hermes-account-quotas --enable

Then switch the plugin on in Hermes Market (or Capabilities), Plugins: the desktop half stays off until you do.

## Privacy

The plugin has no backend and reads no files, tokens or logins.

### What it reads

It asks the Hermes gateway for:

- `profiles.list`: each agent's `name`, `display_name` and title (`ui_meta`).
- `model.options`, once per agent: for each provider `slug`, `name`, `authenticated`,
  `is_user_defined`, `is_current`, `usage` (windows and last known windows), `plan_usage` (plan and
  gauges) and `limit`. The rest of the response is ignored.

It refreshes about every two minutes (every few seconds, a few times, while first readings load).
Asking `model.options` can make Hermes itself fetch usage from your providers.

It writes no files, has no telemetry and makes no network requests of its own. Its only stored data
is where you want the chips and whether they show numbers or dots. Agent names and plan names appear on screen.

## Known limits

- Only agents on this computer.
- Group chats have their own input, so chips placed under the chat input do not appear there. Keep the
  bottom bar if you work in group chats.
- Grok shows no quota: Hermes provides no reading.
- API-key providers usually have no reading; they are listed under ⚠ while an agent is using them.
- Which readings belong to one account is inferred from matching reset times. Two accounts whose
  longest window resets within two minutes of each other would be merged.
- Tried on macOS only.

## Tests

    node --experimental-vm-modules --test tests/*.test.mjs

Not affiliated with or endorsed by Anthropic, OpenAI, xAI or Nous Research.

## License

MIT
